import { isDeepStrictEqual } from 'node:util'
import { agentNameFor, type Employee, type AgentReference } from './agentTypes.ts'
import { isBoardRole, isQualityRole } from './headquarters.ts'
import type { Query } from './ledger.ts'
import { Conflict } from './memoryStore.ts'
import type { Assignment, Step } from './schema.ts'

type Post = Pick<Employee, 'id' | 'scope' | 'role' | 'status'> & { name: string | null }
type Definition = Pick<Post, 'scope' | 'role' | 'name'> &
  (
    | { profile: 'liaison' | 'specialist' | 'quality' | 'board' | 'inactive' }
    | { profile: 'worker'; model: string; steps: { position: number; instruction: string }[] }
  )
type Registered = Post & { agent: AgentReference; definition: Definition }

// Both tables are local intent. Neither a name nor a positive revision attests
// to a deployment. Never derive an Entra ID or a Foundry version from them.
export async function initializeRegistry(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_hosted_agents (
    employee_id uuid PRIMARY KEY REFERENCES vivant_ai_employees(id),
    agent_name text NOT NULL UNIQUE CHECK (agent_name = 'va-' || replace(employee_id::text, '-', '')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`)
  await query(`CREATE TABLE IF NOT EXISTS vivant_agent_definitions (
    employee_id uuid REFERENCES vivant_hosted_agents(employee_id),
    revision integer NOT NULL CHECK (revision > 0),
    definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (employee_id, revision)
  )`)
}

function headquartersProfile(role: string) {
  if (role === 'AIハヤト') return 'liaison'
  if (isBoardRole(role)) return 'board'
  if (isQualityRole(role)) return 'quality'
  return 'specialist'
}

// Do not copy conversations, input, documents, endpoints or past outputs into
// employee definitions. The host resolves the logical model at execution time.
function definitionFor(post: Post, job?: Assignment): Definition {
  const { scope, role, name } = post
  if (scope === 'platform') return { scope, role, name, profile: headquartersProfile(role) }
  if (job?.approved && job.id === scope && post.status !== 'retired') {
    const steps = job.steps.flatMap((s, position) =>
      s.role === role && (s.name ?? null) === name ? [{ position, instruction: s.instruction }] : [],
    )
    if (steps.length) return { scope, role, name, profile: 'worker', model: job.model, steps }
  }
  if (post.status !== 'active') return { scope, role, name, profile: 'inactive' }
  throw new Conflict('社員の配属と承認された工程が一致しません。')
}

// All writes share the ledger transaction and its singleton row lock. Startup
// only fills gaps for pre-registry installations. It never approves an edit.
export async function registerAgents(query: Query, jobs: Assignment[], approvedScope?: string) {
  const args = approvedScope ? [approvedScope] : []
  const where = approvedScope ? "WHERE e.scope = $1 AND e.status = 'active'" : ''
  await query(
    `INSERT INTO vivant_hosted_agents (employee_id, agent_name)
    SELECT e.id, 'va-' || replace(e.id::text, '-', '') FROM vivant_ai_employees e ${where}
    ON CONFLICT (employee_id) DO NOTHING`,
    args,
  )
  const { rows } = await query<Post & { revision: number | null; definition: Definition | null }>(
    `SELECT e.id, e.scope, e.role, e.name, e.status, d.revision, d.definition
     FROM vivant_ai_employees e
     LEFT JOIN LATERAL (
       SELECT revision, definition FROM vivant_agent_definitions
       WHERE employee_id = e.id ORDER BY revision DESC LIMIT 1
     ) d ON true
     ${approvedScope ? where : 'WHERE d.revision IS NULL'}`,
    args,
  )
  const byScope = new Map(jobs.map((job) => [job.id, job]))
  const pending = rows.flatMap((row) => {
    const definition = definitionFor(row, byScope.get(row.scope))
    if (isDeepStrictEqual(definition, row.definition)) return []
    return [{ employee_id: row.id, revision: (row.revision ?? 0) + 1, definition }]
  })
  if (pending.length)
    await query(
      `INSERT INTO vivant_agent_definitions (employee_id, revision, definition)
      SELECT employee_id, revision, definition
      FROM jsonb_to_recordset($1::jsonb) AS d(employee_id uuid, revision integer, definition jsonb)`,
      [JSON.stringify(pending)],
    )
}

export const registrationColumns = `CASE WHEN d.revision IS NOT NULL THEN
  jsonb_build_object('name', h.agent_name, 'revision', d.revision) END AS agent`
export const registrationJoins = `LEFT JOIN vivant_hosted_agents h ON h.employee_id = e.id
  LEFT JOIN LATERAL (
    SELECT revision, definition FROM vivant_agent_definitions
    WHERE employee_id = h.employee_id ORDER BY revision DESC LIMIT 1
  ) d ON true`

export async function registeredPost(query: Query, scope: string, role: string, job?: Assignment) {
  const { rows } = await query<Registered>(
    `SELECT e.id, e.scope, e.role, e.name, e.status, ${registrationColumns}, d.definition
     FROM vivant_ai_employees e ${registrationJoins}
     WHERE e.scope = $1 AND e.role = $2 AND e.status = 'active'`,
    [scope, role],
  )
  const post = rows[0]
  if (rows.length !== 1 || !post) throw new Conflict('担当が在籍していません。')
  // Old liaison revisions stored the name only as the role. Keep their
  // immutable revision (and any deployment pinned to it) valid.
  if (scope === 'platform' && role === 'AIハヤト' && post.definition?.name === null)
    post.definition = { ...post.definition, name: role }
  if (
    post.agent?.name !== agentNameFor(post.id) ||
    !post.definition ||
    post.definition.profile === 'inactive' ||
    ((job || scope === 'platform') && !isDeepStrictEqual(definitionFor(post, job), post.definition))
  )
    throw new Conflict('社員の登録と承認した定義を確認してください。')
  return post
}

// Run from the stored, approved employee definitions, with the business plan
// as an independent cross-check before fetching any external source.
export async function registeredSteps(query: Query, job: Assignment): Promise<Step[]> {
  if (!job.approved || !job.steps.length || job.id === 'platform')
    throw new Conflict('設計の承認が必要です。')
  const steps: Step[] = []
  for (const role of new Set(job.steps.map((s) => s.role))) {
    const { definition } = await registeredPost(query, job.id, role, job)
    if (definition.profile !== 'worker') throw new Conflict('実行担当の定義がありません。')
    for (const { position, instruction } of definition.steps)
      steps[position] = { role, ...(definition.name && { name: definition.name }), instruction }
  }
  if (job.steps.some((_, i) => !steps[i])) throw new Conflict('承認された工程に担当がいません。')
  return steps
}

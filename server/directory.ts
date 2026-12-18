import {
  initializeRegistry,
  registerAgents,
  registeredPost,
  registeredSteps,
  registrationColumns,
  registrationJoins,
} from './hostedRegistry.ts'
import type { Employee, EmployeeBinding } from './agentTypes.ts'
import { headquartersNames } from './headquarters.ts'
import { Conflict } from './memoryStore.ts'
import type { Database, Query } from './ledger.ts'
import type { Assignment } from './schema.ts'

// Scope is the current posting. The UUID identifies the employee, never an
// authority to call a provider. An Entra object is a separate, optional binding.
const headquarters = Object.entries(headquartersNames).map(([role, name]) => ({
  scope: 'platform',
  role,
  name,
}))

type Opening = { scope: string; role: string; name?: string; id?: string }
async function enroll(query: Query, openings: Opening[]) {
  if (!openings.length) return
  await query(
    `INSERT INTO vivant_ai_employees (id, scope, role, name)
     SELECT id, scope, role, name FROM jsonb_to_recordset($1::jsonb)
       AS p(id uuid, scope text, role text, name text)
     ON CONFLICT (scope, role) WHERE status <> 'retired' DO NOTHING`,
    [JSON.stringify(openings.map((post) => ({ ...post, id: post.id ?? crypto.randomUUID() })))],
  )
}

function team(job: Assignment) {
  return new Map(job.steps.map((s) => [s.role, s.name]))
}

function assignments(state: unknown): Assignment[] {
  if (!state || typeof state !== 'object' || !('assignments' in state) || !Array.isArray(state.assignments))
    return []
  return state.assignments
}

// An upgrade can supply identities for previously approved roles. Never
// relabel old runs, reactivate a suspended employee, or rewrite an approval.
export async function bootstrap(query: Query, state: unknown) {
  const jobs = assignments(state)
  const openings: Opening[] = []
  for (const job of jobs) {
    if (!job.approved || job.id === 'platform') continue
    for (const [role, name] of team(job)) openings.push({ scope: job.id, role, name })
  }
  await enroll(query, openings)
  const trash =
    state && typeof state === 'object' && 'trash' in state && Array.isArray(state.trash)
      ? state.trash.map((entry) => entry.job as Assignment)
      : []
  await registerAgents(query, [...trash, ...jobs])
}

export async function initializeDirectory(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_ai_employees (
    id uuid PRIMARY KEY,
    scope text NOT NULL CHECK (scope <> ''),
    role text NOT NULL CHECK (length(role) BETWEEN 1 AND 60),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'retired')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    entra_tenant_id uuid, entra_object_id uuid, hr_id text UNIQUE,
    CHECK ((entra_tenant_id IS NULL) = (entra_object_id IS NULL)),
    UNIQUE (entra_tenant_id, entra_object_id)
  )`)
  // Commissioned teams stay anonymous until explicitly named by the designer.
  await query('ALTER TABLE vivant_ai_employees ADD COLUMN IF NOT EXISTS name text')
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS vivant_ai_current_post
    ON vivant_ai_employees (scope, role) WHERE status <> 'retired'`)
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS vivant_ai_current_name
    ON vivant_ai_employees (scope, name) WHERE status <> 'retired' AND name IS NOT NULL`)
  await initializeRegistry(query)
  const { rows } = await query<{ state: unknown }>('SELECT state FROM vivant_platform_snapshot FOR UPDATE')
  await enroll(query, headquarters)
  // Append a revision only for an exact match to an old, unnamed specialist.
  // The liaison already carries its name in the role and can be deployed.
  await query(
    `WITH named AS (
      UPDATE vivant_ai_employees e SET name = p.name, changed_at = clock_timestamp()
      FROM jsonb_to_recordset($1::jsonb) AS p(role text, name text)
      WHERE e.scope = 'platform' AND e.status = 'active' AND e.role = p.role AND e.name IS NULL
      RETURNING e.id, e.role, e.name
    )
    INSERT INTO vivant_agent_definitions (employee_id, revision, definition)
    SELECT n.id, d.revision + 1, d.definition || jsonb_build_object('name', n.name)
      FROM named n
      JOIN LATERAL (
        SELECT revision, definition FROM vivant_agent_definitions
        WHERE employee_id = n.id ORDER BY revision DESC LIMIT 1
      ) d ON true
      WHERE d.definition = jsonb_build_object('scope', 'platform', 'role', n.role,
        'name', null, 'profile', 'specialist')`,
    [JSON.stringify(headquarters)],
  )
  await bootstrap(query, rows[0]?.state)
}

// Removing a role from a draft is reversible until approval. On its return
// restore the suspended employee's name even after multiple intervening edits.
export async function retainNames(query: Query, state: unknown, target: string) {
  const job = assignments(state).find((j) => j.id === target)
  if (!job || job.approved) return
  const { rows } = await query<{ role: string; name: string }>(
    `SELECT role, name FROM vivant_ai_employees
     WHERE scope = $1 AND status = 'suspended' AND name IS NOT NULL`,
    [target],
  )
  if (!rows.length) return
  const current = new Map(rows.map((r) => [r.role, r.name]))
  for (const step of job.steps) {
    const name = current.get(step.role)
    if (name) step.name = name
  }
  const names = [...team(job).values()].filter(Boolean)
  if (new Set(names).size !== names.length) throw new Conflict('既存のAI社員と名前が重複しています。')
}

export type Transfer = {
  employeeId: string
  name: string
  from: { scope: string; role: string }
  to: { scope: string; role: string }
}

// Move the existing row before filling vacant roles. registerAgents appends the
// approved job definition to the same employee's immutable revision history.
export async function transferEmployees(query: Query, jobs: Assignment[], moves: Transfer[]) {
  const seen = new Set<string>()
  for (const { employeeId, name, from, to } of moves) {
    const source = jobs.find((j) => j.id === from.scope)
    const destination = jobs.find((j) => j.id === to.scope)
    if (
      !source ||
      source.approved ||
      !destination?.approved ||
      from.scope === 'platform' ||
      to.scope === 'platform' ||
      !name ||
      team(source).get(from.role) !== name ||
      team(destination).get(to.role) !== name ||
      seen.has(employeeId)
    ) {
      throw new Conflict('異動元と承認済みの異動先を確認してください。')
    }
    seen.add(employeeId)
    const { rows } = await query(
      `UPDATE vivant_ai_employees SET scope=$1, role=$2, changed_at=clock_timestamp()
      WHERE id=$3 AND name=$4 AND scope=$5 AND role=$6 AND status='active' RETURNING id`,
      [to.scope, to.role, employeeId, name, from.scope, from.role],
    )
    if (rows.length !== 1) throw new Conflict('在籍中の社員IDと異動元が一致しません。')
  }
}

// Run inside the existing approval transaction, after its replay check.
// A new proposal never changes the roster until it has been approved.
export async function syncEmployees(
  query: Query,
  job: Assignment,
  preview?: ReadonlyMap<string, EmployeeBinding>,
) {
  const target = job.id
  if (!target || target === 'platform') throw Error('社員の所属先が一致しません。')
  if (!job.approved) {
    await query(
      `UPDATE vivant_ai_employees SET status = 'suspended', changed_at = clock_timestamp()
       WHERE scope = $1 AND status = 'active'`,
      [target],
    )
    return
  }
  const posts = team(job)
  await query(
    `UPDATE vivant_ai_employees
    SET status = CASE WHEN role = ANY($2::text[]) THEN 'active' ELSE 'retired' END,
        changed_at = clock_timestamp()
    WHERE scope = $1 AND status <> 'retired'`,
    [target, [...posts.keys()]],
  )
  await enroll(
    query,
    [...posts].map(([role, name]) => ({ scope: target, role, name, id: preview?.get(role)?.employeeId })),
  )
  await syncNames(query, job)
}

// Backfilling an approved team never activates, hires, retires or renames anyone.
export async function syncNames(query: Query, job: Assignment) {
  const target = job.id
  if (!job.approved || !target || target === 'platform') throw new Conflict('命名対象を確認してください。')
  const posts = team(job)
  for (const [role, name] of posts) {
    if (name)
      await query(
        `UPDATE vivant_ai_employees SET name = $3, changed_at = clock_timestamp()
         WHERE scope = $1 AND role = $2 AND status = 'active' AND name IS NULL`,
        [target, role, name],
      )
  }
  const { rows } = await query<{ role: string; name: string | null }>(
    "SELECT role, name FROM vivant_ai_employees WHERE scope = $1 AND status = 'active'",
    [target],
  )
  if (
    rows.length !== posts.size ||
    rows.some(({ role, name }) => !posts.has(role) || (posts.get(role) ?? null) !== name)
  )
    throw new Conflict('在籍中のAI社員の名前は変更できません。')
  await registerAgents(query, [job], target)
}

export function createDirectory(db: Database) {
  async function binding(scope: string, role: string, job?: Assignment) {
    return db.transaction(async (query) => {
      const { id, agent } = await registeredPost(query, scope, role, job)
      return { employeeId: id, agent }
    })
  }
  return {
    binding,
    steps(job: Assignment) {
      return db.transaction((query) => registeredSteps(query, job))
    },
    list() {
      return db.transaction(async (query) => {
        const { rows } =
          await query<Employee>(`SELECT e.id, e.scope, e.role, e.name, e.status, ${registrationColumns},
          to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
          CASE WHEN entra_object_id IS NOT NULL
            THEN jsonb_build_object('tenantId', entra_tenant_id, 'objectId', entra_object_id) END AS entra,
          hr_id AS "hrId"
          FROM vivant_ai_employees e ${registrationJoins} ORDER BY e.created_at, e.id`)
        return rows.map(({ name, entra, hrId, ...employee }) => ({
          ...employee,
          ...(name && { name }),
          ...(entra && { entra }),
          ...(hrId && { hrId }),
        }))
      })
    },
    async resolve(scope: string, role: string) {
      return (await binding(scope, role)).employeeId
    },
  }
}

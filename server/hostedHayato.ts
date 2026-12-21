import { isDeepStrictEqual } from 'node:util'
import { azureNames } from './azureNames.ts'
import { gatewayOrigin } from './modelGateway.ts'
import { hostedChannel } from './hostedChannel.ts'
import { agentNameFor, sameBinding, type EmployeeBinding } from './agentTypes.ts'
import { hayatoInstructions } from './hayato.ts'
import { prepareTurn, scopeKey, type Order, type Scope } from './hayatoRuntime.ts'
import type { Dashboard } from './schema.ts'
import { registeredPost } from './hostedRegistry.ts'
import { headquartersNames, hostedPosts } from './headquarters.ts'
import type { Database, Query } from './ledger.ts'
import {
  hostedSessions,
  localSessions,
  sessionJournal,
  type SessionManager,
  type SessionTarget,
  type SessionLease,
} from './hostedSessions.ts'

type Deployment = SessionTarget & {
  employeeId: string
  revision: number
  tenantId: string
  objectId: string
  imageDigest: string
}
type Specialist = Deployment & { role: string }
type Target = { kind: 'local' } | { kind: 'azure'; deployment: Deployment; specialists?: Specialist[] }
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const unavailable = () => Error('本部の配備先またはセッションを確認してください。')
function check(ok: unknown): asserts ok {
  if (!ok) throw unavailable()
}

export function hostedTarget(env: NodeJS.ProcessEnv = process.env): Target | undefined {
  const raw = env.VIVANT_HAYATO_BINDING
  const extra = env.VIVANT_SPECIALIST_BINDINGS
  if (env.VIVANT_HOSTED_LOCAL) {
    check(
      !raw &&
        !extra &&
        env.VIVANT_HOSTED_LOCAL === '1' &&
        env.VIVANT_RUNTIME === 'local-container' &&
        !env.CONTAINER_APP_NAME &&
        !env.IDENTITY_ENDPOINT,
    )
    return { kind: 'local' }
  }
  if (!raw) {
    check(!env.VIVANT_MODEL_PROFILE && !extra)
    return
  }
  check(
    env.VIVANT_RUNTIME === 'azure' &&
      (env.VIVANT_MODEL_PROFILE || gatewayOrigin(env)) &&
      raw.length <= 2048,
  )
  const d = deployment(JSON.parse(raw), env)
  if (!extra) return { kind: 'azure', deployment: d }
  check(extra.length <= 8192)
  const list = JSON.parse(extra)
  check(Array.isArray(list) && list.length <= Object.keys(hostedPosts).length)
  const ids = new Set([d.employeeId, d.objectId])
  const roles = new Set<string>()
  const specialists = list.map(({ role, ...record }) => {
    check(typeof role === 'string' && Object.hasOwn(hostedPosts, role) && !roles.has(role))
    const item = deployment(record, env)
    check(!ids.has(item.employeeId) && !ids.has(item.objectId))
    ids.add(item.employeeId)
    ids.add(item.objectId)
    roles.add(role)
    return { ...item, role }
  })
  return { kind: 'azure', deployment: d, specialists }
}

function deployment(d: Deployment, env: NodeJS.ProcessEnv) {
  const names = azureNames(env.VIVANT_HOST?.split('.')[0] ?? '')
  check(names && d.endpoint === names.endpoint)
  check(
    Object.keys(d).sort().join(',') ===
      'employeeId,endpoint,imageDigest,name,objectId,revision,tenantId,version',
  )
  check([d.employeeId, d.objectId, d.tenantId].every((id) => typeof id === 'string' && uuid.test(id)))
  check(
    d.tenantId === env.VIVANT_TENANT_ID?.toLowerCase() &&
      d.objectId !== d.employeeId &&
      d.name === agentNameFor(d.employeeId),
  )
  check(
    Number.isSafeInteger(d.revision) &&
      d.revision > 0 &&
      typeof d.version === 'string' &&
      /^[1-9]\d{0,15}$/.test(d.version),
  )
  check(typeof d.imageDigest === 'string' && /^sha256:[a-f0-9]{64}$/.test(d.imageDigest))
  return d
}

// Input comes from the validated deployment receipt, never a browser request.
// Refuse to reassign an existing employee or replace an existing Entra identity.
export async function bindHosted(q: Query, d: Deployment & { role?: string }) {
  const role = d.role ?? 'AIハヤト'
  check(Object.hasOwn(headquartersNames, role))
  const row = await registeredPost(q, 'platform', role)
  check(row.id === d.employeeId && row.agent.name === d.name && row.agent.revision === d.revision)
  const linked = await q(
    `UPDATE vivant_ai_employees SET entra_tenant_id=$2, entra_object_id=$3
   WHERE id=$1 AND (entra_tenant_id IS NULL OR (entra_tenant_id=$2 AND entra_object_id=$3)) RETURNING id`,
    [d.employeeId, d.tenantId, d.objectId],
  )
  check(linked.rows.length === 1)
  await q(`CREATE TABLE IF NOT EXISTS vivant_hosted_deployments(
    employee_id uuid REFERENCES vivant_ai_employees(id), version text, endpoint text, revision integer,
    digest text NOT NULL, PRIMARY KEY(employee_id,endpoint,version))`)
  const saved = await q(
    `INSERT INTO vivant_hosted_deployments AS d(employee_id,version,endpoint,revision,digest)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(employee_id,endpoint,version) DO UPDATE SET digest=EXCLUDED.digest
    WHERE d.digest=EXCLUDED.digest AND d.revision=EXCLUDED.revision RETURNING employee_id`,
    [d.employeeId, d.version, d.endpoint, d.revision, d.imageDigest],
  )
  check(saved.rows.length === 1)
  await q(`CREATE TABLE IF NOT EXISTS vivant_hosted_sessions (
    endpoint text NOT NULL, agent_name text NOT NULL, id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
}

export async function runtimeFor(target: Target, db: Database) {
  const specialists = new Map<string, SpecialistRuntime>()
  if (target.kind === 'local') {
    for (const role of Object.keys(hostedPosts))
      specialists.set(role, { manager: localSessions, version: 'local' })
    return { manager: localSessions, version: 'local', specialists }
  }
  const d = target.deployment
  const team = target.specialists ?? []
  // Validate all receipts against the same snapshot. A mismatch must not
  // leave the first employees linked and the others silently running locally.
  await db.transaction(async (q) => {
    for (const member of [d, ...team]) await bindHosted(q, member)
    const { rows } = await q<{ role: string }>(`SELECT role FROM vivant_ai_employees
      WHERE scope='platform' AND status='active' AND entra_object_id IS NOT NULL`)
    check(rows.every(({ role }) => role === 'AIハヤト' || team.some((s) => s.role === role)))
  })
  for (const member of team) {
    specialists.set(member.role, {
      manager: hostedSessions(member, sessionJournal(db, member)),
      version: member.version,
      binding: { employeeId: member.employeeId, agent: { name: member.name, revision: member.revision } },
    })
  }
  const manager = hostedSessions(d, sessionJournal(db, d))
  await Promise.all([manager.recover(), ...Array.from(specialists.values(), (s) => s.manager.recover())])
  return { manager, version: d.version, specialists }
}

export type SpecialistRuntime = { manager: SessionManager; version: string; binding?: EmployeeBinding }
type Runtime = { manager: SessionManager; version: string; specialists?: Map<string, SpecialistRuntime> }
type Status = NonNullable<Dashboard['hayato']>
async function exchange(
  lease: SessionLease,
  view: Status,
  version: string,
  order: Order,
  authorized: () => Promise<void>,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { session } = lease
  const channel = hostedChannel<{
    type: string
    step: string
    value: unknown
    employee: string
    agent: unknown
    session: string
    version: string
  }>(lease, signal)
  const lifetime = AbortSignal.any([signal, channel.disconnected])
  const turn = prepareTurn(order, lifetime, authorized)
  async function run() {
    channel.send({ employee: view.employeeId, agent: view.agent, session, version })
    const ready = await channel.receive()
    check(
      ready.type === 'ready' &&
        ready.session === session &&
        ready.employee === view.employeeId &&
        isDeepStrictEqual(ready.agent, view.agent) &&
        /^\d+\.\d+\.\d+$/.test(ready.version),
    )
    await authorized()
    view.version = ready.version
    view.runs++
    channel.send({
      mode: order.mode,
      question: turn.question,
      history: turn.history,
      instructions: hayatoInstructions,
    })
    for (;;) {
      const frame = await channel.receive()
      if (frame.type === 'step') {
        const value = await turn.step(frame.step, frame.value)
        await authorized()
        channel.send({ type: 'reply', value })
        continue
      }
      check(frame.type === 'result' && frame.session === session && typeof frame.value === 'string')
      turn.verify(frame.value)
      return { session, value: frame.value }
    }
  }
  // Allow the session manager to stop an irrecoverable session even if an
  // in-progress callback ignores cancellation. Transient rotations do not
  // abort this signal.
  const ended = new Promise<never>((_, reject) => {
    lifetime.addEventListener('abort', () => reject(unavailable()), { once: true })
  })
  try {
    return await Promise.race([run(), ended])
  } finally {
    channel.stop()
  }
}

export function createHostedHayato(
  { manager, version }: Runtime,
  resolve: () => Promise<EmployeeBinding>,
  valid: (scope: Scope) => Promise<boolean>,
) {
  const pending = new Map<AbortController, { key: string; completed: Promise<void> }>()
  let view: Status | undefined
  let closed = false
  async function start() {
    check(!closed)
    if (!view) {
      const binding = await resolve()
      check(!closed)
      view ??= {
        ...binding,
        hosted: true,
        ...(version !== 'local' && { hostedVersion: version }),
        id: crypto.randomUUID(),
        state: 'ready',
        name: 'Microsoft Agent Framework',
        sessions: 0,
        runs: 0,
      }
    }
  }
  return {
    start,
    status: () => view && structuredClone({ ...view, cleanup: manager.cleanup?.() }),
    async run(ref: Scope | undefined, order: Order, owner: AbortSignal) {
      owner.throwIfAborted()
      await start()
      const current = view!
      const control = new AbortController()
      const signal = AbortSignal.any([owner, control.signal])
      async function authorized() {
        signal.throwIfAborted()
        check(!closed && sameBinding(current, await resolve()) && (!ref || (await valid(ref))))
        signal.throwIfAborted()
      }
      check(!closed && pending.size < 32)
      let complete!: () => void
      const promise = new Promise<void>((done) => {
        complete = done
      })
      pending.set(control, { key: ref ? scopeKey(ref) : '', completed: promise })
      current.state = 'working'
      current.sessions = pending.size
      try {
        await authorized()
        const result = await manager.use(signal, (lease) =>
          exchange(lease, current, version, order, authorized, signal),
        )
        await authorized()
        return result
      } finally {
        control.abort()
        pending.delete(control)
        current.sessions = pending.size
        current.state = pending.size ? 'working' : 'ready'
        complete()
      }
    },
    async forget(ref: Scope) {
      for (const [controller, task] of pending)
        if (task.key === scopeKey(ref)) controller.abort(unavailable())
    },
    async close() {
      closed = true
      const tasks = [...pending.values()]
      for (const controller of pending.keys()) controller.abort(unavailable())
      await Promise.all(tasks.map((task) => task.completed))
      await manager.close()
      if (view) view.state = 'offline'
    },
  }
}

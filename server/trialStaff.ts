import { resolveHostedEmployee } from './agentRuntime.ts'
import {
  agentNameFor,
  sameBinding,
  type AgentView,
  type EmployeeBinding,
  type ResolveEmployee,
} from './agentTypes.ts'
import { Conflict } from './conflict.ts'
import type { Query } from './ledger.ts'
import type { Assignment } from './schema.ts'

export class TrialStaffError extends Conflict {}

function check(ok: unknown): asserts ok {
  if (!ok) throw new TrialStaffError('試行専任の Hosted Agent と Entra Agent ID の登録を確認してください。')
}

type Posting = { role: string; binding: EmployeeBinding; version: string }

// Reserve one registered tester per distinct job/role, including conditional
// branches. A redesign starts new sessions and does not hire or move anyone.
export function trialStaff(resolve: ResolveEmployee, jobs: Pick<Assignment, 'id' | 'steps'>[]) {
  if (process.env.VIVANT_RUNTIME !== 'azure') return
  const workers = resolve.workers
  const pool: Posting[] = []
  const registered = new Set<string>()
  for (const [id, remote] of workers ?? []) {
    if (remote.worker?.kind !== 'trial') continue
    const { role, scope } = remote.worker
    const { binding, version } = remote
    check(
      scope === 'trial' &&
        /^trial-[1-9]\d{0,3}$/.test(role) &&
        !registered.has(role) &&
        binding?.employeeId === id &&
        binding.agent.name === agentNameFor(id) &&
        binding.agent.revision === 1 &&
        version,
    )
    registered.add(role)
    pool.push({ role, binding: structuredClone(binding), version })
  }
  pool.sort((a, b) => Number(a.role.slice(6)) - Number(b.role.slice(6)))
  const teams = new Map<string, Map<string, Posting>>()
  let required = 0
  for (const job of jobs) {
    check(job.id && !teams.has(job.id))
    const roles = new Set(job.steps.map((step) => step.role))
    const slots = new Map<string, Posting>()
    for (const role of roles) {
      const slot = pool[required++]
      if (slot) slots.set(role, slot)
    }
    teams.set(job.id, slots)
  }
  if (required > pool.length)
    throw new TrialStaffError(
      '試行専任の Hosted Agent が不足しています。必要な' +
        required +
        '人のうち Entra Agent ID を照合済みの担当は' +
        pool.length +
        '人です。配備後に再度お試しください。',
    )

  return (scope: string, validate: (role: string) => Promise<EmployeeBinding | void>) => {
    const posting = (role: string) => {
      const slot = teams.get(scope)?.get(role)
      check(slot)
      return slot
    }
    const worker = { scope: 'trial', kind: 'trial' as const, roleFor: (role: string) => posting(role).role }
    const planned = new Map<string, EmployeeBinding>()
    const resolveStep: ResolveEmployee = Object.assign(
      async (role: string) => {
        const slot = posting(role)
        const proposal = await validate(role)
        if (proposal) {
          check(proposal.employeeId !== slot.binding.employeeId)
          const previous = planned.get(role)
          check(!previous || sameBinding(previous, proposal))
          planned.set(role, structuredClone(proposal))
        }
        check(resolveHostedEmployee(resolveStep, role, slot.binding)?.version === slot.version)
        return structuredClone(slot.binding)
      },
      { worker, workers },
    )
    return {
      resolveStep,
      record(views: AgentView[]) {
        for (const view of views) {
          const slot = posting(view.role)
          check(sameBinding(view, slot.binding) && view.runtime?.hostedVersion === slot.version)
          const proposal = planned.get(view.role)
          // Keep the actual Entra-bound tester in the session record and
          // bind the proposed production identity separately to the ballot.
          view.trialPosting = { scope, role: slot.role, ...(proposal && { planned: proposal }) }
        }
      },
    }
  }
}

// Called during the approval preview and again under the ledger lock.
// The original session record keeps the tester's identity. Return a separate
// projection of the proposed hires and transfers for comparison with the
// approved roster. A correction may use a new session on the same tester.
export async function checkedTrialRoster(query: Query, views: AgentView[]) {
  if (process.env.VIVANT_RUNTIME !== 'azure') {
    check(!views.some((view) => view.trialPosting))
    return views
  }
  const { rows } = await query<{
    id: string
    role: string
    name: string
    revision: number
    version: string
  }>(
    `SELECT employee_id AS id, role, agent_name AS name, revision, version FROM vivant_trial_agents
     WHERE active AND entra_tenant_id IS NOT NULL AND entra_object_id IS NOT NULL`,
  )
  const testers = new Map(rows.map((row) => [row.id, row]))
  const slots = new Map<string, string>()
  const owners = new Map<string, string>()
  const projected: AgentView[] = []
  for (const view of views) {
    const posting = view.trialPosting
    if (!posting) continue
    const { scope, role, planned } = posting
    const id = view.employeeId
    const tester = id && testers.get(id)
    const key = JSON.stringify([scope, view.role])
    check(
      id &&
        tester &&
        tester.role === role &&
        tester.name === view.agent?.name &&
        tester.revision === view.agent.revision &&
        tester.revision === 1 &&
        view.runtime?.hostedVersion &&
        view.runtime.hostedVersion === tester.version &&
        view.runtime.sessionId &&
        planned &&
        planned.employeeId !== id &&
        (!slots.has(key) || slots.get(key) === id) &&
        (!owners.has(id) || owners.get(id) === key),
    )
    slots.set(key, id)
    owners.set(id, key)
    projected.push({ ...view, ...planned })
  }
  return projected
}

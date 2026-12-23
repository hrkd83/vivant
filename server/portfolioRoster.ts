import { isDeepStrictEqual } from 'node:util'
import { agentNameFor, sameBinding, type EmployeeBinding, type Employee } from './agentTypes.ts'
import { completeBoard, currentBoard, designDigest, validDecisionReason } from './boardPolicy.ts'
import { proposalFor } from './portfolioPlan.ts'
import { hasFlow } from './flow.ts'
import { checkedTrialRoster } from './trialStaff.ts'
import { Conflict } from './conflict.ts'
import { syncEmployees, transferEmployees, type Transfer, type createDirectory } from './directory.ts'
import { isEmployeeName } from './employeeNames.ts'
import { registeredPost } from './hostedRegistry.ts'
import type { Database, Query } from './ledger.ts'
import type { Assignment, BoardDecision, BoardMinute, Session, PendingPortfolio } from './schema.ts'

export type PortfolioPreview = Pick<ReturnType<typeof createDirectory>, 'binding' | 'steps'>
type Proposal = { teamChanges: Assignment[]; transfers: Transfer[] }
type Projection = {
  meeting: string
  decision: string
  human: NonNullable<BoardDecision['human']>
  approvals: Map<string, { digest: string; decision: string; links: string[]; nextReviewAt?: string }>
  teams: Map<string, Map<string, EmployeeBinding>>
}

// The weekly ballot and the operator's decision are separate records. Neither
// may substitute for the other, even on a retry or a previously held proposal.
async function confirmedPlan(query: Query, previous: Session, plan: Proposal) {
  const { active, pendingPortfolio: pending } = previous
  const human = active?.human
  const final = pending?.rounds.at(-1)
  check(
    active?.action === 'resolvePortfolio' &&
      pending?.portfolio.status === 'pending' &&
      pending.id &&
      pending.id !== active.id &&
      active.decision === pending.id &&
      active.target === pending.target &&
      final?.status === 'approved' &&
      !final.human &&
      completeBoard(final) &&
      final.votes.every((v) => v.approve === true) &&
      human?.accept === true &&
      validDecisionReason(human.reason) &&
      typeof human.at === 'string' &&
      Date.parse(human.at) >= Date.parse(final.at),
  )
  const { rows } = await query(
    `SELECT 1 FROM vivant_board_minutes WHERE meeting=$1 AND target=$2 AND minute->>'kind'='regular'
      AND minute->'rounds'=$3::jsonb AND minute->'portfolio'=$4::jsonb AND minute->'references'=$5::jsonb`,
    [
      pending.id,
      pending.target,
      JSON.stringify(pending.rounds),
      JSON.stringify(pending.portfolio),
      JSON.stringify(pending.references),
    ],
  )
  check(rows.length === 1)
  // Regenerate from the durable proposal, never the caller's definition. The
  // next daily review time is set when the proposal is materialised.
  const approved = structuredClone(pending)
  approved.rounds.at(-1)!.human = human
  const expected = proposalFor(previous, approved, active.id)
  check(isDeepStrictEqual(expected.transfers, plan.transfers))
  for (const job of expected.next) {
    const at = plan.teamChanges.find((j) => j.id === job.id)?.nextReviewAt
    check(at && Number.isFinite(Date.parse(at)))
    job.nextReviewAt = at
  }
  check(isDeepStrictEqual(expected.teamChanges, plan.teamChanges))
  return { meeting: active.id, decision: pending.id, human }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('再編案と承認済みの業務・社員台帳が一致しません。')
}

function participantRoster(jobs: Assignment[]) {
  const people = new Map<string, Map<string, string>>()
  for (const job of jobs) {
    check(job.id && job.id !== 'platform' && job.steps.length && !people.has(job.id))
    const roles = new Map<string, string>()
    for (const step of job.steps) {
      check(
        isEmployeeName(step.name) &&
          step.role &&
          (!roles.has(step.role) || roles.get(step.role) === step.name),
      )
      roles.set(step.role, step.name)
    }
    check(new Set(roles.values()).size === roles.size)
    people.set(job.id, roles)
  }
  return people
}

// The sandbox has no handle to the directory or ledger. Its roster is scoped
// to this pre-approved candidate, and cannot be used as a commit capability.
export function trialRoster(p: PendingPortfolio, next: Assignment[], staff: Employee[]): PortfolioPreview {
  const roles = participantRoster(next)
  const bindings = new Map<string, Map<string, EmployeeBinding>>()
  const used = new Set<string>()
  for (const [scope, team] of roles) {
    const slots = new Map<string, EmployeeBinding>()
    bindings.set(scope, slots)
    for (const [role, name] of team) {
      const transfer = p.transfers.find((t) => t.to.scope === scope && t.to.role === role)
      const source = transfer && staff.find((e) => e.id === transfer.employeeId)
      if (transfer)
        check(
          source?.agent &&
            source.name === name &&
            source.status === 'active' &&
            source.scope === transfer.from.scope &&
            source.role === transfer.from.role,
        )
      const employeeId = source?.id ?? crypto.randomUUID()
      check(!used.has(employeeId))
      used.add(employeeId)
      if (!source) {
        const hire = p.portfolio.moves.find((m) => m.status === '新規' && m.name === name)
        check(hire && !hire.employeeId)
        hire.employeeId = employeeId
      }
      slots.set(role, {
        employeeId,
        agent: source?.agent
          ? { name: source.agent.name, revision: source.agent.revision + 1 }
          : { name: agentNameFor(employeeId), revision: 1 },
      })
    }
  }
  const sealed = structuredClone(next)
  function lookup(scope: string, job?: Assignment) {
    const stored = sealed.find((j) => j.id === scope)
    check(stored && !stored.approved && job && isDeepStrictEqual(stored, job))
    return stored
  }
  return {
    async binding(scope, role, job) {
      lookup(scope, job)
      const binding = bindings.get(scope)?.get(role)
      check(binding)
      return structuredClone(binding)
    },
    async steps(job) {
      return structuredClone(lookup(job.id, job).steps)
    },
  }
}

// Rebuild the tested roster from the approved proposal, once after the human
// decision and again under the transaction lock. Neither step runs a model.
async function project(
  query: Query,
  previous: Session,
  plan: Proposal,
  preview?: Projection,
): Promise<Projection> {
  const { teamChanges, transfers } = plan
  const old = teamChanges.filter((j) => !j.approved)
  const next = teamChanges.filter((j) => j.approved)
  // The board may decide that only one team in its wider agenda needs changing.
  check(previous?.narrative && previous.active && next.length && next.length <= old.length)
  const authorization = await confirmedPlan(query, previous, plan)
  const { meeting } = authorization
  const roster = participantRoster(teamChanges)
  const previousJobs = new Map(previous.assignments.map((j) => [j.id, j]))
  const approvals: Projection['approvals'] = new Map()
  const teams: Projection['teams'] = new Map()
  const current = new Map<string, EmployeeBinding>()
  async function resolve(role: string) {
    const known = current.get(role)
    if (known) return known
    const { id, agent } = await registeredPost(query, 'platform', role)
    const voter = { employeeId: id, agent }
    current.set(role, voter)
    return voter
  }
  const sources = new Map<string, Awaited<ReturnType<typeof registeredPost>>>()
  const names = new Set<string>()
  for (const archived of old) {
    const job = previousJobs.get(archived.id)
    check(
      job &&
        !job.supersededBy &&
        !job.boardQueue &&
        archived.supersededBy?.length === 1 &&
        !archived.boardQueue,
    )
    check(await currentBoard(job, resolve))
    check(job.board!.charter === previous.narrative.version && designDigest(job) === designDigest(archived))
    check(
      isDeepStrictEqual(job.results, archived.results) &&
        isDeepStrictEqual(job.discussion, archived.discussion),
    )
    check(next.some((j) => j.id === archived.supersededBy![0] && j.predecessors?.includes(job.id)))
    approvals.set(job.id, {
      digest: designDigest(job),
      decision: job.board!.id,
      links: [...archived.supersededBy],
    })
    for (const [role, name] of roster.get(job.id)!) {
      const post = await registeredPost(query, job.id, role, job)
      check(post.name === name)
      names.add(name)
      sources.set(post.id, post)
    }
  }
  // No prior, trashed, suspended or retired posting can masquerade as a fresh scope.
  const ids = next.map((j) => j.id)
  const existing = await query('SELECT 1 FROM vivant_ai_employees WHERE scope = ANY($1::text[]) LIMIT 1', [
    ids,
  ])
  check(!existing.rows.length)
  for (const job of next) {
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(job.id))
    check(!previousJobs.has(job.id) && !previous.trash?.some(({ job: prior }) => prior.id === job.id))
    check(
      !job.supersededBy &&
        job.predecessors?.length &&
        new Set(job.predecessors).size === job.predecessors.length,
    )
    check(
      job.predecessors.every((id) =>
        old.some((prior) => prior.id === id && prior.supersededBy![0] === job.id),
      ),
    )
    check(await currentBoard(job, resolve))
    check(job.board!.charter === previous.narrative.version && job.portfolioMeeting === meeting)
    approvals.set(job.id, {
      digest: designDigest(job),
      decision: job.board!.id,
      links: [...job.predecessors],
      nextReviewAt: job.nextReviewAt,
    })
    teams.set(job.id, new Map())
  }
  for (const { employeeId, name, from, to } of transfers) {
    const source = sources.get(employeeId)
    const destination = teams.get(to.scope)
    check(source && source.name === name && source.role === from.role && source.scope === from.scope)
    check(destination && !destination.has(to.role) && roster.get(to.scope)?.get(to.role) === name)
    sources.delete(employeeId)
    destination.set(to.role, {
      employeeId,
      agent: { name: source.agent.name, revision: source.agent.revision + 1 },
    })
  }
  const tested = await checkedTrialRoster(query, previous.pendingPortfolio!.portfolio.trialAgents ?? [])
  for (const [scope, posts] of teams) {
    // The trial digest and the human decision cover the complete roster,
    // including employees whose branch the saved input did not exercise.
    const job = next.find((j) => j.id === scope)!
    const path = job.board?.trial?.portfolioChecks?.find((p) => p.id === scope)?.path
    if (hasFlow(job.executionPlan))
      check(path?.[0] === 1 && path.every((n) => Number.isSafeInteger(n) && job.steps[n - 1]))
    else check(path === undefined)
    const visited = path && new Set(path.map((n) => job.steps[n - 1].role))
    for (const [role, name] of roster.get(scope)!) {
      if (posts.has(role)) continue
      // A same-name hire is not a transfer. The existing UUID must be explicit.
      check(!names.has(name))
      const employeeId = previous.pendingPortfolio!.portfolio.moves.find(
        (m) => m.status === '新規' && m.name === name,
      )?.employeeId
      check(employeeId)
      posts.set(role, { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } })
    }
    for (const [role, binding] of posts) {
      if (visited && !visited.has(role)) {
        check(!tested.some((a) => a.employeeId === binding.employeeId))
        continue
      }
      check(
        tested.some(
          (a) =>
            (!a.trialPosting || a.trialPosting.scope === scope) &&
            a.role === role &&
            a.name === roster.get(scope)!.get(role) &&
            a.state === 'released' &&
            a.outcome === 'completed' &&
            sameBinding(a, binding),
        ),
      )
    }
  }
  const result = { ...authorization, approvals, teams }
  if (preview) check(isDeepStrictEqual(preview, result))
  return result
}

// A preview never grants a deployed identity. It resolves only this proposal's
// approved steps in a new execution session, using planned UUIDs for new hires.
export function portfolioRoster(db: Database) {
  const previews = new WeakMap<PortfolioPreview, Projection>()
  return {
    async previewPortfolio(input: Proposal): Promise<PortfolioPreview> {
      const plan = structuredClone(input)
      const projection = await db.transaction(async (query) => {
        const { rows } = await query<{ state: Session }>(
          'SELECT state FROM vivant_platform_snapshot WHERE seq>0 FOR SHARE',
        )
        return project(query, rows[0]?.state, plan)
      })
      const lookup = (scope: string, job?: Assignment) => {
        const posts = projection.teams.get(scope)
        const stored = plan.teamChanges.find((j) => j.id === scope)
        check(posts && stored)
        if (job)
          check(
            job.approved &&
              job.id === scope &&
              designDigest(job) === projection.approvals.get(scope)?.digest &&
              isDeepStrictEqual(job.board, stored.board),
          )
        return { posts, stored }
      }
      const preview: PortfolioPreview = {
        async binding(scope, role, job) {
          const post = lookup(scope, job).posts.get(role)
          check(post)
          return structuredClone(post)
        },
        async steps(job) {
          return structuredClone(lookup(job.id, job).stored.steps)
        },
      }
      previews.set(preview, projection)
      return preview
    },
    async apply(
      query: Query,
      previous: Session,
      state: Session,
      input: Proposal,
      preview: PortfolioPreview,
      target: string,
      minute: Omit<BoardMinute, 'seq'>,
    ) {
      const saved = previews.get(preview)
      const record = minute.portfolio
      const pending = previous?.pendingPortfolio
      check(
        saved &&
          saved.meeting === minute.id &&
          minute.kind === 'human' &&
          pending &&
          pending.id === saved.decision &&
          pending.target === target &&
          record?.status === 'applied' &&
          record.meetingId === pending.id &&
          minute.target === target &&
          !state.pendingPortfolio &&
          !state.active,
      )
      const rounds = structuredClone(pending.rounds)
      rounds.at(-1)!.human = saved.human
      // The tested proposal already includes the IDs reserved for new hires.
      check(
        isDeepStrictEqual(minute.rounds, rounds) &&
          isDeepStrictEqual(record.check, pending.portfolio.check) &&
          isDeepStrictEqual(record.trialAgents, pending.portfolio.trialAgents) &&
          isDeepStrictEqual(minute.references, pending.references) &&
          isDeepStrictEqual(record.moves, pending.portfolio.moves) &&
          isDeepStrictEqual(record.before, pending.portfolio.before) &&
          isDeepStrictEqual(record.after, pending.portfolio.after),
      )
      const { teamChanges, transfers } = input
      const old = teamChanges.filter((j) => !j.approved)
      const next = teamChanges.filter((j) => j.approved)
      check(old.some((j) => j.id === target))
      const byId = new Map(state.assignments.map((j) => [j.id, j]))
      check(
        byId.size === state.assignments.length && byId.size === previous.assignments.length + next.length,
      )
      const participating = new Set(old.map((j) => j.id))
      for (const original of previous.assignments) {
        if (participating.has(original.id)) continue
        const kept = byId.get(original.id)
        check(
          kept &&
            kept.approved === original.approved &&
            designDigest(kept) === designDigest(original) &&
            isDeepStrictEqual(original.supersededBy, kept.supersededBy) &&
            isDeepStrictEqual(original.board, kept.board) &&
            isDeepStrictEqual(original.results, kept.results),
        )
      }
      check(state.narrative?.version === previous.narrative?.version)
      check(teamChanges.every((j) => isDeepStrictEqual(j, byId.get(j.id))))
      check(record.before.length === old.length && record.after.length === next.length)
      check(
        old.every((j) => record.before.some((b) => b.id === j.id && isDeepStrictEqual(j.steps, b.steps))),
      )
      check(
        next.every((j) => record.after.some((a) => a.id === j.id && isDeepStrictEqual(j.steps, a.steps))),
      )
      const { teams } = await project(query, previous, input, saved)
      await transferEmployees(query, teamChanges, transfers)
      for (const job of teamChanges) {
        const posts = teams.get(job.id)
        await syncEmployees(query, job, posts)
        for (const [role, expected] of posts ?? []) {
          const { id, agent } = await registeredPost(query, job.id, role, job)
          check(expected.employeeId === id && isDeepStrictEqual(expected.agent, agent))
        }
      }
    },
  }
}

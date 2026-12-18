import { limits } from './limits.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  BoardDecision,
  Assignment,
  Session,
  PendingPortfolio,
  PortfolioReport,
  PortfolioJob,
  BoardPolicy,
  TrialReport,
  Step,
  Source,
} from './schema.ts'
import {
  archiveBoard,
  authorized,
  completeBoard,
  designDigest,
  maxRounds,
  qualityPassed,
  reviewInterval,
  seats,
  validDecisionReason,
} from './boardPolicy.ts'
import { assertExecutionPlan } from './executionRouting.ts'
import { trialOutputs } from './trialMeasurement.ts'
import { companyRoster, carry, type CompanyRound } from './generalReview.ts'
import type { Employee, AgentView } from './agentTypes.ts'
import { requiresFactCheck } from './headquarters.ts'
import { Conflict } from './conflict.ts'

export function requirePortfolio(
  ok: unknown,
  message = '業務・社員台帳または審議の前提が変わりました。再度点検してください。',
): asserts ok {
  if (!ok) throw new Conflict(message)
}

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
// A daily renewal of an unchanged approval does not supersede a weekly proposal.
// Bind it to the charter, design, board seats and evidence, not to the daily meeting ID.
// Never accept a proposal, employee ID, ballot or test result from the browser.
export function reviewedVersion(state: Session, job: Assignment) {
  const input = state.portfolioInputs?.[job.id]
  return hash([
    state.narrative?.version,
    job.board?.votes.map((v) => [v.role, v.employeeId, v.revision]).sort(),
    designDigest(job),
    job.results.length,
    job.failedRuns,
    input?.at,
    input?.text,
    ...(input?.audio ? [hash(input.audio)] : []),
    input?.references.map((r) => [r.source, r.text]),
    job.results[0] && trialOutputs(job.results[0].steps),
  ])
}
function describe(job: Assignment): PortfolioJob {
  return {
    id: job.id,
    title: job.title ?? job.brief,
    steps: job.steps,
    ...(job.executionPlan && { executionPlan: job.executionPlan }),
    ...(job.factCheck && { factCheck: job.factCheck }),
  }
}
function strip({ name, role, instruction }: Step): Step {
  return { name, role, instruction }
}
function countJobs(jobs: Assignment[]) {
  return {
    employees: companyRoster(jobs).length,
    runs: jobs.reduce((n, j) => n + j.results.length, 0),
    failed: jobs.reduce((n, j) => n + (j.failedRuns ?? 0), 0),
    turns: jobs.reduce(
      (n, j) =>
        n +
        (j.failedTurns ?? 0) +
        j.results.reduce((s, r) => s + (r.agents ?? []).reduce((a, b) => a + b.turns, 0), 0),
      0,
    ),
  }
}

export function compilePortfolio(
  id: string,
  state: Session,
  jobs: Assignment[],
  employees: Employee[],
  round: CompanyRound,
  agents: AgentView[],
  references: BoardPolicy[],
  previous: BoardDecision[],
): PendingPortfolio {
  const roster = companyRoster(jobs)
  const posts = roster.map((person) => {
    const source = jobs[person.original - 1]
    const employee = employees.find(
      (e) => e.status === 'active' && e.scope === source.id && e.role === person.role,
    )
    requirePortfolio(employee && employee.name === person.name)
    return { ...person, employee, source }
  })
  // Additional model comparisons use fresh sessions of the same designer.
  // Each other participant, including all five seats, is still required once.
  const participants = new Set(['分析担当', '業務デザイナー', '組織デザイナー', '接続設計担当', ...seats])
  for (const agent of agents) {
    const first = participants.delete(agent.role)
    requirePortfolio(first || agent.role === '業務デザイナー')
  }
  requirePortfolio(round.number <= maxRounds && !participants.size)
  const held = round.votes.filter((v) => !v.approve)
  const plans: PortfolioJob[] = round.plans.map((p) => ({
    id: crypto.randomUUID(),
    title: p.title,
    steps: p.steps.map(strip),
    ...(p.executionPlan && { executionPlan: p.executionPlan }),
    ...(p.factCheck && { factCheck: p.factCheck }),
  }))
  const decision: BoardDecision = {
    id: id + '-' + round.number,
    stage: round.strategy === 'keep' ? 'monitor' : 'pre',
    round: round.number,
    charter: state.narrative!.version,
    at: round.at,
    kind: round.strategy === 'keep' ? 'health' : 'improvement',
    status: held.length ? 'held' : 'approved',
    votes: round.votes,
    agents: agents.slice(),
    analysis: round.analysis,
    connection: round.connection,
    portfolio: { design: round.design, staffing: round.staffing, plans },
    fingerprint: hash([jobs.map(designDigest), round.plans]),
    directives: held.map((v) => v.role + '　' + v.directive),
    risks: held.map((v) => ({ role: v.role, risk: v.risk!, mitigation: v.directive })),
    metrics: countJobs(jobs),
  }
  requirePortfolio(completeBoard(decision))
  const kept = new Set<number>()
  for (const [index, plan] of round.plans.entries()) {
    if (plan.originals.length !== 1) continue
    const number = plan.originals[0]
    const source = jobs[number - 1]
    // Don't create a new definition or a new job for an unaffected team.
    if (
      isDeepStrictEqual(source.executionPlan, plans[index].executionPlan) &&
      isDeepStrictEqual(source.factCheck, plans[index].factCheck) &&
      isDeepStrictEqual(source.steps.map(strip), plans[index].steps) &&
      plan.steps.every((s) =>
        posts.some((p) => p.original === number && p.person === s.person && p.role === s.role),
      )
    ) {
      kept.add(number)
      plans[index] = describe(source)
    }
  }
  const changed = plans.flatMap((plan, i) =>
    round.plans[i].originals.length === 1 && kept.has(round.plans[i].originals[0]) ? [] : [i],
  )
  if (!changed.length) decision.stage = 'monitor'
  const originals = changed.length ? jobs.filter((_, i) => !kept.has(i + 1)) : jobs
  const before = originals.map(describe)
  const after = changed.length ? changed.map((i) => plans[i]) : before
  const groups = changed.map((i) => round.plans[i].originals.map((n) => jobs[n - 1].id))
  const moves: PortfolioReport['moves'] = []
  const transfers: PendingPortfolio['transfers'] = []
  for (const p of posts) {
    if (!originals.includes(p.source)) continue
    const from = (p.source.title ?? p.source.brief) + '（' + p.role + '）'
    const staff = { name: p.name, employeeId: p.employee.id, from }
    if (!changed.length) {
      moves.push({ ...staff, status: '続投', to: from })
      continue
    }
    const index = changed.find((i) => round.plans[i].steps.some((s) => s.person === p.person))
    if (index === undefined) {
      moves.push({ ...staff, status: '休止' })
      continue
    }
    const step = round.plans[index].steps.find((s) => s.person === p.person)!
    const to = { scope: plans[index].id, role: step.role }
    transfers.push({
      employeeId: p.employee.id,
      name: p.name,
      from: { scope: p.source.id, role: p.role },
      to,
    })
    moves.push({
      ...staff,
      to: plans[index].title + '（' + step.role + '）',
      status: round.plans[index].originals.includes(p.original) && step.role === p.role ? '続投' : '異動',
    })
  }
  for (const i of changed) {
    const added = new Set<string>()
    for (const s of round.plans[i].steps) {
      if (s.person || added.has(s.role)) continue
      added.add(s.role)
      moves.push({ name: s.name, to: plans[i].title + '（' + s.role + '）', status: '新規' })
    }
  }
  return {
    id,
    target: originals[0].id,
    portfolio: {
      meetingId: id,
      before,
      after,
      moves,
      status: decision.status === 'held' ? 'held' : groups.length ? 'pending' : 'kept',
    },
    rounds: [...previous, decision],
    versions: originals.map((j) => reviewedVersion(state, j)),
    groups,
    transfers,
    references,
  }
}

export function sourceKey(s: Source) {
  return JSON.stringify([s.name, s.scope, s.route, s.operation, s.endpoint])
}
// Stable across JSONB re-ordering. Bind the evidence to the exact reviewed
// inputs, team assignment, roster, preconditions and model sessions.
export function comparisonDigest(p: PendingPortfolio, pre: BoardDecision, report: TrialReport) {
  const { digest: _, ...trial } = report
  const { id, target, versions, groups, transfers, portfolio } = p
  const { before, after, moves } = portfolio
  return createHash('sha256')
    .update(
      JSON.stringify(
        { id, target, pre, versions, groups, transfers, before, after, moves, trial },
        (_key, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((k) => [k, value[k]]),
              )
            : value,
      ),
    )
    .digest('hex')
}

function unanimous(vote?: BoardDecision) {
  return vote?.status === 'approved' && completeBoard(vote) && vote.votes.every((v) => v.approve === true)
}

export function passedComparison(p: PendingPortfolio) {
  const pre = p.rounds.at(-2)
  const post = p.rounds.at(-1)
  const trial = post?.trial
  return !!(
    pre?.stage === 'pre' &&
    !pre.human &&
    unanimous(pre) &&
    post?.stage === 'post' &&
    unanimous(post) &&
    trial?.passed === true &&
    p.groups.length === p.portfolio.after.length &&
    qualityPassed(trial, p.portfolio.after) &&
    /^[a-f0-9]{64}$/.test(trial.outputDigest ?? '') &&
    trial.agents.length &&
    trial.preId === pre.id &&
    post.fingerprint === pre.fingerprint &&
    isDeepStrictEqual(pre.portfolio, post.portfolio) &&
    post.votes.every((v) =>
      pre.votes.some(
        (b) => v.role === b.role && v.employeeId === b.employeeId && v.revision === b.revision,
      ),
    ) &&
    trial.evidence === p.portfolio.check &&
    isDeepStrictEqual(trial.agents, p.portfolio.trialAgents) &&
    trial.digest === comparisonDigest(p, pre, trial)
  )
}

export function proposalFor(state: Session, pending: PendingPortfolio, meetingId: string) {
  return materialize(state, pending, meetingId, false)
}

export function candidatesForTrial(state: Session, pending: PendingPortfolio) {
  return materialize(state, pending, pending.id, true).next
}

function materialize(state: Session, pending: PendingPortfolio, meetingId: string, trial: boolean) {
  const { portfolio, rounds, groups, versions, transfers } = pending
  const last = rounds.at(-1)!
  requirePortfolio(
    unanimous(last) &&
      (trial
        ? last.stage === 'pre' && !last.human
        : passedComparison(pending) &&
          last.human?.accept === true &&
          last.human.reason.trim() &&
          Number.isFinite(Date.parse(last.human.at))) &&
      pending.id === portfolio.meetingId &&
      portfolio.status === 'pending',
  )
  const originals = portfolio.before.map(({ id }, index) => {
    const job = state.assignments.find((j) => j.id === id)
    requirePortfolio(
      job && authorized(job) && !job.boardQueue && reviewedVersion(state, job) === versions[index],
    )
    return job
  })
  requirePortfolio(
    groups.length && groups.length === portfolio.after.length && last.charter === state.narrative?.version,
  )
  const next = portfolio.after.map(({ id, title, steps, factCheck, executionPlan }, i) => {
    const predecessors = groups[i]
    const prior = predecessors.map((key) => {
      const job = originals.find((j) => j.id === key)
      requirePortfolio(job && job.model === originals[0].model)
      return job
    })
    requirePortfolio(requiresFactCheck(factCheck) || prior.every((j) => !requiresFactCheck(j.factCheck)))
    const sources = [
      ...new Map(prior.flatMap((j) => j.sources.map((s) => [sourceKey(s), s] as const))).values(),
    ]
    const intakeQuestions = [...new Set(prior.flatMap((j) => j.intakeQuestions ?? []))]
    const job: Assignment = {
      id,
      title,
      brief: title,
      ...(executionPlan && { executionPlan }),
      ...(factCheck && { factCheck }),
      outcome: carry(prior, 'outcome'),
      rules: carry(prior, 'rules'),
      ...(intakeQuestions.length && { intakeQuestions }),
      sources,
      steps,
      model: prior[0].model,
      approved: !trial,
      discussion: [],
      results: [],
      predecessors,
      portfolioMeeting: meetingId,
    }
    requirePortfolio(
      job.sources.length <= limits.workflow.sources &&
        validDecisionReason(job.outcome) &&
        validDecisionReason(job.rules),
      '情報源の件数または業務条件を確認してください。要件を省略せず現体制を維持します。',
    )
    assertExecutionPlan(job)
    // No job authorization or board credentials in a trial environment.
    if (trial) return job
    const { portfolio: _, ...ballot } = last
    job.board = {
      ...ballot,
      fingerprint: designDigest(job),
      metrics: { employees: new Set(steps.map((s) => s.role)).size, runs: 0, failed: 0, turns: 0 },
      proposal: {
        steps,
        sources,
        ...(executionPlan && { executionPlan }),
        ...(factCheck && { factCheck }),
      },
    }
    job.nextReviewAt = new Date(Date.now() + reviewInterval).toISOString()
    requirePortfolio(authorized(job))
    return job
  })
  const old = originals.map((original) => {
    const job = structuredClone(original)
    const successor = next.find((j) => j.predecessors!.includes(job.id))
    requirePortfolio(successor)
    archiveBoard(job)
    job.approved = false
    job.supersededBy = [successor.id]
    return job
  })
  return { old, next, teamChanges: [...old, ...next], transfers }
}

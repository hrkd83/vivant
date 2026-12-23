import { classifierId } from './decisionModels.ts'
import { connectionDigest } from './pluginBindings.ts'
import { assertExecutionPlan } from './executionRouting.ts'
import { aiTextId, organizationAccess, boardRoute, presetReady } from './ai-config.ts'
import { standardDesign } from './presetDesign.ts'
import type { ExecutionChoice, ExecutionPlan } from './schema.ts'
import { limits } from './limits.ts'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  boardNames,
  requiresFactCheck,
  isQualityRole,
  qualityPosts,
  hostedPosts,
  type BoardRole,
} from './headquarters.ts'
import { bindingIdentity, matchesOperation, matchesWebSource, type Endpoint } from './gateway.ts'
import type { Assignment, FactCheckPlan, BoardDecision, Source, TrialReport } from './schema.ts'
import type { ResolveEmployee } from './agentTypes.ts'

export const seats = Object.keys(boardNames) as BoardRole[]
export const reviewInterval = 24 * 60 * 60 * 1000
export const portfolioInterval = 7 * reviewInterval
export const maxRounds = limits.reviewAttempts

// These checks run outside the variable workflow. Share the same contract
// with intake, initial and revised designs, and the weekly reorganization.
type Plan = { factCheck?: FactCheckPlan; executionPlan?: ExecutionPlan }

export const factCheckSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { required: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['required', 'reason'],
}
export function readFactCheck(value: unknown): FactCheckPlan {
  const v = value as Partial<FactCheckPlan>
  if (
    !v ||
    Object.keys(v).length !== 2 ||
    typeof v.required !== 'boolean' ||
    !validDecisionReason(v.reason)
  )
    throw Error('事実照合の要否とその理由を確認してください。')
  return { required: v.required, reason: v.reason.trim() }
}

export const qualityReviewers = Object.entries(qualityPosts).map(([role, name]) => ({
  職務: role as keyof typeof qualityPosts,
  担当: name,
  応答回数: 1,
}))
export function qualityReviewersFor(job: Plan) {
  return requiresFactCheck(job.factCheck)
    ? qualityReviewers
    : qualityReviewers.filter((p) => p.職務 === '独立レビュー担当')
}

export const qualityBallotRule =
  '全役員共通。試行前は自動配置の固定品質検査と業務固有の工程を合わせて確認する。AIリツの独立レビューは常に必須。事実の裏付けが必要・不明・混在、または省略理由のない場合はAIシオリも必須。必要な担当の省略、免除、代替は必ず保留（approve=false）。創作で事実照合が不要という理由が妥当ならAIリツ単独でよい。試行前に結果は要求しない。試行後は各業務に必要な全検査の実施と合格を確認できなければ必ず保留し、不足と是正条件を書く。'

export async function qualityTeamReady(resolve: ResolveEmployee, job: Plan) {
  const plan = qualityReviewersFor(job)
  const staff = await Promise.all(plan.map((p) => resolve(p.職務)))
  return (
    plan.some((p) => p.職務 === '独立レビュー担当') &&
    (process.env.VIVANT_RUNTIME !== 'azure' ||
      plan.every((p) => resolve.specialists?.get(p.職務)?.binding)) &&
    staff.every((p) => p?.employeeId && p.agent?.name && p.agent.revision > 0) &&
    new Set(staff.map((p) => p.employeeId)).size === staff.length &&
    new Set(staff.map((p) => p.agent.name)).size === staff.length
  )
}
export const qualityRules = [
  '通常実行と新規・日次・週次の試行で、業務固有の生成工程に続き本部の品質確認を自動で行う。本部の品質確認に限り、必要な検査ごとに独立セッションで1応答。これを業務固有の生成担当に適用しない。生成担当は下書きや自己確認で複数応答を使える。品質確認の固定担当は業務固有の工程・配置・採用・異動には含めない。',
  '独立レビュー担当AIリツは常に最後に配置し、事実、依頼条件、法務、レピュテーション、コンプライアンス、権限を確認する。ファクトチェッカーAIシオリは必要時にその直前で根拠調査と事実照合を行う。',
  'factCheckは成果に事実の裏付けが必要ならrequired=true。資料の要約・転記・数値・実在の人物や商品・史実の調査や記述は架空の入力や創作形式でも必須。混在・不明も必須。裏付けが不要な純粋な創作（架空の物語やコント等）に限り理由を明示してfalseにできる。ジャンル名で決めず何を事実として示すかで決める。',
  '必要な確認を全て通過するまで納品不可。試行時はさらに分析担当' +
    hostedPosts.分析担当 +
    'がボード向けに試行を分析する。業務固有の専門検査や人の検収は維持する。',
].join('')

const roleLabel = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/\s/gu, '')
    .replace(/担当者?$/u, '')
const qualityLabels = new Set(Object.entries(qualityPosts).flat().map(roleLabel))
export function reservedQualityLabel(role: string) {
  return isQualityRole(role) || qualityLabels.has(roleLabel(role))
}

// No new approval can override an incomplete or negative quality check.
export function qualityPassed(
  trial: Pick<TrialReport, 'quality' | 'agents' | 'portfolioChecks' | 'executionPlan' | 'factCheck'>,
  jobs: Plan[],
) {
  const checks = trial.quality
  if (trial.portfolioChecks) {
    if (
      jobs.length !== trial.portfolioChecks.length ||
      trial.portfolioChecks.some(
        (p, i) =>
          !isDeepStrictEqual(p.executionPlan, jobs[i].executionPlan) ||
          !isDeepStrictEqual(p.factCheck, jobs[i].factCheck) ||
          ('id' in jobs[i] && p.id !== jobs[i].id),
      )
    )
      return false
  } else if (
    jobs.some(
      (p) =>
        !isDeepStrictEqual(p.executionPlan, trial.executionPlan) ||
        !isDeepStrictEqual(p.factCheck, trial.factCheck),
    )
  )
    return false
  const expected = jobs.flatMap(qualityReviewersFor)
  if (!Array.isArray(checks) || !checks.length || checks.length !== expected.length) return false
  const sessions = new Set<string>()
  const identities = new Map<string, string>()
  for (const [i, check] of checks.entries()) {
    const agent = check?.agent
    const session = agent?.runtime?.sessionId
    if (
      !session ||
      sessions.has(session) ||
      !agent.employeeId ||
      !check ||
      check.role !== expected[i].職務 ||
      check.status !== 'pass' ||
      agent.role !== check.role ||
      agent.state !== 'released' ||
      agent.outcome !== 'completed' ||
      agent.turns !== 1 ||
      !validDecisionReason(check.reason) ||
      !trial.agents.some(
        (a) =>
          a.id === agent.id &&
          a.role === check.role &&
          a.employeeId === agent.employeeId &&
          a.runtime?.sessionId === session,
      )
    )
      return false
    if (identities.has(check.role) && identities.get(check.role) !== agent.employeeId) return false
    sessions.add(session)
    identities.set(check.role, agent.employeeId)
  }
  return new Set(identities.values()).size === identities.size
}

function approvedQuality(job: Assignment, trial: TrialReport) {
  // Previous weekly trials were stored as pairs without per-job plans.
  if (job.portfolioMeeting && trial.portfolioChecks) {
    const plan = trial.portfolioChecks.find((p) => p.id === job.id)
    return (
      !!plan &&
      isDeepStrictEqual(plan.executionPlan, job.executionPlan) &&
      isDeepStrictEqual(plan.factCheck, job.factCheck) &&
      qualityPassed(trial, trial.portfolioChecks)
    )
  }
  const paired = job.portfolioMeeting && !trial.factCheck && trial.quality?.length
  if (!job.executionPlan && paired && paired > 2 && paired % 2 === 0 && !job.factCheck)
    return qualityPassed(
      trial,
      Array.from({ length: paired / 2 }, () => ({})),
    )
  return qualityPassed(trial, [job])
}

export function validDecisionReason(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\u0000\p{Cs}]/u.test(value)
}

export function candidates(source: Source, endpoints: Endpoint[]) {
  if (source.route === 'manual') return []
  return endpoints.filter(
    (e) =>
      e.protocol === source.route &&
      (!source.endpoint || source.endpoint === e.id) &&
      (source.route !== 'WEB' || matchesWebSource(e.id, source.operation)) &&
      (source.route !== 'API' || !source.operation || matchesOperation(e.id, source.operation)),
  )
}

export function canSubmit(job: Assignment, endpoints: Endpoint[]) {
  return !!(
    job.outcome &&
    job.rules &&
    job.steps.length &&
    job.sources.length &&
    endpoints.some((e) => e.id === job.model && e.protocol === 'LLM') &&
    job.sources.every((s) => s.route === 'manual' || candidates(s, endpoints).length > 0)
  )
}

// Explicit arrays stay stable across JSONB key reordering. Bind approvals to
// the concrete registered targets as well as their public identifiers.
const evaluationKey = (e: import('./schema.ts').ModelEvaluation) => [
  e.winner,
  e.cases,
  e.basis,
  e.scores.map((s) => [s.model, s.correct, s.meanMs, s.estimatedYen]),
]
function individualTargets(c: ExecutionChoice, router: string) {
  const ids = new Set([c.model, ...(c.tools ?? []).map((t) => t.model)])
  const classifier = c.decision && classifierId(c, router)
  if (classifier) ids.add(classifier)
  return Array.from(ids).flatMap((id) => {
    const digest = connectionDigest(id)
    return digest ? [['individual', id, digest]] : []
  })
}
const selected = (c: ExecutionChoice, router: string) => [
  ...individualTargets(c, router),
  c.model,
  c.name,
  c.effort,
  c.reason,
  ...(c.evaluation ? [['evaluation', evaluationKey(c.evaluation)]] : []),
  ...(c.comparisons ? [['comparisons', c.comparisons.map(evaluationKey)]] : []),
  ...(c.branches ? [['branches', c.branches.map((b) => [b.label, b.next, b.maxRepeats])]] : []),
  ...(c.tools ? [['tools', c.tools.map((t) => [t.kind, t.model, t.reason])]] : []),
  ...(c.decision ? [[c.decision.question, c.decision.options.map((o) => [o.label, o.criterion])]] : []),
]
function routingSignature(plan: ExecutionPlan) {
  return [
    plan.router,
    plan.steps.map((choice) => selected(choice, plan.router)),
    Object.keys(plan.quality)
      .sort()
      .map((role) => [role, selected(plan.quality[role as keyof typeof plan.quality]!, plan.router)]),
  ]
}
export function designDigest(job: Assignment) {
  const fields = [
    job.id,
    ...(job.presetId ? [['preset', job.presetId]] : []),
    job.brief,
    job.outcome,
    job.rules,
    job.intakeQuestions ?? [],
    job.model,
    bindingIdentity(job.model),
    job.sources.map((s) => [
      s.name,
      s.scope,
      s.route,
      s.operation,
      s.endpoint,
      s.route === 'manual' ? null : bindingIdentity(s.endpoint),
    ]),
    job.steps.map((s) => [s.role, s.name, s.instruction]),
    ...(job.executionPlan ? [['executionPlan', routingSignature(job.executionPlan)]] : []),
    ...(job.factCheck ? [['factCheck', job.factCheck.required, job.factCheck.reason]] : []),
    ...(job.predecessors ? [job.predecessors, job.portfolioMeeting] : []),
  ]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

export function completeBoard(b: BoardDecision) {
  return (
    b.votes.length === seats.length &&
    new Set(b.votes.map((v) => v.employeeId)).size === seats.length &&
    seats.every((role) =>
      b.votes.some(
        (v) =>
          v.role === role &&
          v.name === boardNames[role] &&
          typeof v.approve === 'boolean' &&
          v.reason.trim() &&
          v.employeeId,
      ),
    )
  )
}

export function escalated(b: BoardDecision) {
  const concerns = b.votes.filter((v) => !v.approve)
  return (
    b.status === 'held' &&
    completeBoard(b) &&
    b.round === maxRounds &&
    b.proposal &&
    concerns.length > 0 &&
    b.risks?.length === concerns.length &&
    concerns.every((v) => b.risks?.some((r) => r.role === v.role && r.risk.trim() && r.mitigation.trim()))
  )
}

export function authorized(job: Assignment) {
  if (job.supersededBy?.length || (job.presetId && !presetReady(job))) return false
  try {
    assertExecutionPlan(job)
  } catch {
    return false
  }
  const b = job.board
  if (!b && job.presetApproval) {
    const grant = job.presetApproval
    // No exception for a missing board on ordinary work. Once a regular
    // decision exists, the product approval can never replace that decision.
    return !!(
      job.approved &&
      !job.boardError &&
      !job.boardHistory?.length &&
      grant.version === 1 &&
      grant.charter &&
      Number.isFinite(Date.parse(grant.at)) &&
      standardDesign(job) &&
      grant.fingerprint === designDigest(job) &&
      job.model === aiTextId &&
      organizationAccess().model === job.model &&
      boardRoute() &&
      grant.seats?.length === seats.length &&
      new Set(grant.seats.map((s) => s.employeeId)).size === seats.length &&
      seats.every((role) => grant.seats.some((s) => s.role === role && s.employeeId && s.revision > 0))
    )
  }
  if (!job.approved || job.boardError || !b || b.fingerprint !== designDigest(job) || !completeBoard(b))
    return false
  if (
    b.stage === 'pre' ||
    (b.stage === 'post' &&
      (!b.trial?.passed ||
        // Existing approvals predate the quality posts. Normal execution
        // applies both checks to new outputs of legacy jobs.
        ((!!job.executionPlan || !!job.factCheck || b.trial.quality !== undefined) &&
          !approvedQuality(job, b.trial)) ||
        !b.trial.digest ||
        !b.trial.preId))
  )
    return false
  if (job.executionPlan && !isDeepStrictEqual(job.executionPlan, b.proposal?.executionPlan)) return false
  if (b.status === 'approved') return b.votes.every((v) => v.approve)
  if (b.stage) return false
  return !!(escalated(b) && b.human?.accept === true && validDecisionReason(b.human.reason))
}

export function submissionDigest(job: Assignment, endpoints: Endpoint[]) {
  const choices = job.sources.map((s) => candidates(s, endpoints).map((e) => [e.id, bindingIdentity(e.id)]))
  return createHash('sha256')
    .update(JSON.stringify([designDigest(job), choices]))
    .digest('hex')
}

export async function currentBoard(job: Assignment, resolve: ResolveEmployee) {
  if (!authorized(job) || !(await qualityTeamReady(resolve, job))) return false
  for (const vote of job.board?.votes ?? job.presetApproval!.seats) {
    const post = await resolve(vote.role)
    if (post.employeeId !== vote.employeeId || post.agent.revision !== vote.revision) return false
  }
  return true
}

export function archiveBoard(job: Assignment) {
  delete job.candidate
  delete job.lastReview
  delete job.improvementFollowUp
  delete job.reviewError
  if (job.board) job.boardHistory = [job.board, ...(job.boardHistory ?? [])].slice(0, 24)
  delete job.board
  delete job.nextReviewAt
  delete job.boardError
  delete job.boardQueue
  delete job.queueDigest
}

export function recordDecision(job: Assignment, decision: BoardDecision) {
  archiveBoard(job)
  job.board = decision
  job.approved = decision.stage !== 'pre' && decision.status === 'approved'
  if (job.approved) {
    if (!authorized(job)) throw Error('決議と設計案が一致しません。')
    job.nextReviewAt = new Date(Date.parse(decision.at) + reviewInterval).toISOString()
  }
}

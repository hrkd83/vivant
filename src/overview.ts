import { missing, phase, type Assignment, type Dashboard } from '../server/schema.ts'
import { isQualityRole } from '../server/headquarters.ts'
import { isWebTool } from '../server/webTools.ts'
import { pendingInterruption, scheduleAlert } from './scheduleInfo.ts'

const labels = {
  review: '審議待ち',
  ready: '実行可能',
  running: '実行中',
  blocked: '接続要確認',
}
type Status = keyof typeof labels | 'draft'

type Active = Dashboard['state']['active']

export function boardApproved(job: Assignment) {
  if (job.presetId && job.presetApproval && !job.board) return job.approved && !job.boardError
  const stage = job.board?.stage
  return (
    !job.boardError &&
    job.approved &&
    stage !== 'pre' &&
    (stage !== 'post' || !!job.board?.trial?.passed) &&
    (job.board?.status === 'approved' || (!stage && job.board?.human?.accept === true))
  )
}

export function pendingDecision(job: Assignment) {
  if (job.supersededBy || job.candidate || job.boardQueue) return
  const latest = job.lastReview
  if (latest?.status === 'held' && !latest.human) return latest
}

export function legacyHold(job: Assignment) {
  return (
    !job.approved &&
    !job.candidate &&
    !job.lastReview &&
    !job.boardQueue &&
    job.board?.status === 'held' &&
    !job.board.stage &&
    !job.board.human
  )
}

export function needsHuman(job: Assignment) {
  return !!pendingDecision(job)
}

// An unbound source can go to the connection specialist only if the protocol
// has a registered candidate. This preview never writes a binding to the job.
export function reviewNeeds(job: Assignment, data: Dashboard) {
  const sources = job.sources.map((source) => {
    if (source.endpoint || !['API', 'MCP', 'A2A', 'WEB'].includes(source.route)) return source
    const candidate = data.endpoints.find((e) => e.protocol === source.route && !isWebTool(e.id))
    return candidate ? { ...source, endpoint: candidate.id } : source
  })
  const needs = missing({ ...job, sources }, data.endpoints)
  if (data.organization?.model && job.steps.some((step) => !step.name)) needs.push('AI社員の名前')
  return needs
}

export function reviewing(job: Assignment, active: Active) {
  return (
    active?.target === job.id &&
    ['approve', 'trial', 'reviewBoard', 'reviewPortfolio', 'resolvePortfolio', 'modelRenewal'].includes(
      active.action,
    )
  )
}

// A run also includes the two headquarters quality checks. They do not
// represent another employee assigned to the job.
export function activeAgentCount(active: Active, directory?: Dashboard['directory']) {
  if (active?.action !== 'run') return 0
  if (!active.agents) return active.agent && !isQualityRole(active.role) ? 1 : 0
  const ids = new Set<string>()
  for (const agent of active.agents) {
    if (agent.state === 'waiting' || agent.state === 'released') continue
    const member = agent.employeeId && directory?.find((e) => e.id === agent.employeeId)
    if (member ? member.scope !== active.target : isQualityRole(agent.role)) continue
    ids.add(agent.employeeId || agent.id)
  }
  return ids.size
}

// An assignment has one agent per role, even if that role resumes much later.
function roleAssignments(job: Assignment, active: Active) {
  const assignments = new Map<string, number[]>()
  job.steps.forEach(({ role }, index) => {
    const indices = assignments.get(role) ?? []
    indices.push(index)
    assignments.set(role, indices)
  })
  return Array.from(assignments, ([role, indices]) => {
    const agent = active?.agents?.find((a) => a.role === role)
    const name = agent?.name ?? job.steps[indices[0]].name
    return { role, indices, state: agent?.state, ...(name && { name }) }
  })
}

function currentStep(job: Assignment, { state, events }: Dashboard) {
  const active = state.active
  if (!active?.agent || active.action !== 'run' || active.target !== job.id) return -1
  if (
    active.agents &&
    !active.agents.some((a) => a.id === active.agent && a.state !== 'waiting' && a.state !== 'released')
  )
    return -1
  if (active.step !== undefined && job.steps[active.step]?.role === active.role) return active.step

  // 同じ職務の工程もあるため、今回の実行で生成した担当を新しい順の台帳から数える。
  let index = -1
  for (const event of events) {
    if (event.action !== 'agent' || event.target !== job.id) break
    index++
  }
  if (job.steps[index]?.role === active.role) return index
  return job.steps.findIndex((step) => step.role === active.role)
}

const HOUR = 3_600_000
const JST = 9 * HOUR

export function assignmentView(job: Assignment, data: Dashboard, asOf = Date.now()) {
  const { active } = data.state
  const approved = boardApproved(job)
  const issue = scheduleAlert(job.schedule, asOf)
  const pending = job.supersededBy ? [] : approved ? missing(job, data.endpoints) : reviewNeeds(job, data)
  let status: Status = 'draft'
  if (active?.action === 'run' && active.target === job.id) status = 'running'
  else if (pendingInterruption(job)) status = 'blocked'
  else if (
    reviewing(job, active) ||
    job.candidate ||
    job.boardError ||
    job.reviewError ||
    needsHuman(job) ||
    legacyHold(job)
  )
    status = 'review'
  else if (approved) status = pending.length || issue ? 'blocked' : 'ready'
  else if (!pending.length) status = 'review'
  let label: string = status === 'draft' ? phase(job) : labels[status]
  if (job.supersededBy) label = '再編前・参照のみ'
  else if (pendingInterruption(job)) label = '照合待ち'
  else if (active?.action === 'modelRenewal' && active.target === job.id) label = 'モデル移行審議中'
  else if (reviewing(job, active))
    label =
      active?.action === 'approve'
        ? '試行前審議中'
        : active?.action === 'trial'
          ? '試行・再審議中'
          : active?.action === 'reviewBoard'
            ? '日次点検中'
            : active?.action === 'reviewPortfolio'
              ? '週次会議中'
              : '再編処理中'
  else if (job.boardError || job.reviewError) label = '審議要確認'
  else if (job.candidate) label = approved ? '改善案の試行待ち' : '隔離試行待ち'
  else if (needsHuman(job)) label = approved ? '改善案の判断待ち' : '人間の判断待ち'
  else if (legacyHold(job)) label = '試行前審議が必要'
  else if (job.lastReview?.human?.accept === false && !approved) label = '見送り'
  else if (job.board?.human?.accept === false) label = '見送り'
  else if (!approved && job.board?.status === 'held') label = '保留'
  else if (job.boardQueue === 'start') label = '初回実行待ち'
  else if (job.boardQueue === 'monitor') label = '改善案の再検討待ち'
  else if (job.boardQueue === 'launch' && !data.state.narrative) label = '原則の登録待ち'
  else if (job.presetApproval && approved && status !== 'running' && !data.state.narrative)
    label = '承認済み · 企業情報待ち'
  else if (job.presetApproval && approved && status === 'blocked') label = '承認済み · 接続待ち'
  else if (job.approved && !approved) label = '要審議'
  else if (status === 'blocked' && issue) label = issue
  else if (job.presetId && !approved && !job.boardQueue)
    label = !data.state.narrative
      ? '原則の登録待ち'
      : pending.length
        ? '開始要件を確認'
        : job.boardHistory?.length || (job.presetApproval && !job.interruptedReview && !job.lastReview)
          ? '停止中'
          : job.interruptedReview
            ? '審議中断'
            : '開始審議前'
  const roles = roleAssignments(job, status === 'running' ? active : undefined)
  return { job, status, label, activeStep: currentStep(job, data), pending, roles }
}

export function overview(data: Dashboard, now: Date) {
  const { assignments, active } = data.state
  // Historical results stay in today's output totals, but superseded teams no
  // longer count as work in progress or proposals awaiting review.
  const jobs = assignments
    .filter((job) => !job.supersededBy)
    .map((job) => assignmentView(job, data, now.getTime()))

  const local = new Date(now.getTime() + JST)
  const hour = local.getUTCHours()
  const midnight = local.setUTCHours(0, 0, 0, 0) - JST
  const hourly = Array<number>(24).fill(0)
  // 台帳の直近80件に限らず、保存済みの成果物から集計する。
  const results = assignments.flatMap((job) => job.results.map((result) => ({ job, result })))
  results.sort((a, b) => Date.parse(b.result.at) - Date.parse(a.result.at))
  for (const { result } of results) {
    const slot = Math.floor((Date.parse(result.at) - midnight) / HOUR)
    if (slot >= 0 && slot < 24) hourly[slot]++
  }
  const today = hourly.reduce((sum, count) => sum + count, 0)
  return { jobs, agents: activeAgentCount(active, data.directory), hourly, today, hour, results }
}

export type Work = ReturnType<typeof overview>['jobs'][number]

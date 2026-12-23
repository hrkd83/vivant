import { createHash } from 'node:crypto'
import { authorized, designDigest } from './boardPolicy.ts'
import { nextOccurrence } from './schedule.ts'
import type { AgentView } from './agentTypes.ts'
import type { Assignment, Command, Result, SchedulePlan, Session, WorkSchedule } from './schema.ts'

export type ScheduledWork = {
  target: string
  reference: string
  scheduledFor: string
  digest: string
  phase: 'ready' | 'sending'
  stage?: string
  input?: {
    knowledge?: { source: string; text: string }[]
    references: { source: string; text: string }[]
    webSources: NonNullable<Result['webSources']>
    digest: string
  }
  steps: Result['steps']
  participants: AgentView[]
}

export type Due = { scheduledFor: string; checkedAt: number; resume: boolean }

export function hashFields(...fields: unknown[]) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

// Only immutable, explicitly selected fields enter the digest. JSONB may reorder keys.
function fingerprint(job: Assignment, plan: SchedulePlan) {
  return hashFields(
    designDigest(job),
    job.board?.charter,
    plan.frequency,
    plan.weekday,
    plan.time,
    plan.timeZone,
    plan.budgetYen,
  )
}

export function canSchedule(job: Assignment, state: Session) {
  if (job.interruption && !job.interruption.acknowledgedAt) return false
  return (
    !job.presetId &&
    !job.supersededBy &&
    !job.candidate &&
    (!job.lastReview || !!job.lastReview.human) &&
    !job.boardQueue &&
    (!state.setup || !!state.setup.completedAt) &&
    !!state.narrative &&
    job.board?.charter === state.narrative.version &&
    authorized(job)
  )
}

export function currentSchedule(job: Assignment, state: Session) {
  const plan = job.schedule
  return !!plan?.enabled && canSchedule(job, state) && plan.digest === fingerprint(job, plan)
}

export function pauseSchedule(job: Assignment, reason?: string) {
  if (!job.schedule) return
  job.schedule.enabled = false
  job.schedule.status = reason ? 'held' : 'paused'
  job.schedule.reason = reason
}

export function setSchedule(job: Assignment, cmd: Extract<Command, { action: 'schedule' }>, after: number) {
  if (cmd.mode === 'cancel') {
    delete job.schedule
    return '定期実行の予定を解除'
  }
  if (cmd.mode === 'pause') {
    pauseSchedule(job)
    return '定期実行を停止'
  }
  const source = cmd.mode === 'save' ? cmd.plan : job.schedule
  if (!source || typeof source !== 'object') throw new RangeError()
  const { frequency, weekday, time, timeZone, budgetYen } = source
  const plan = { frequency, weekday, time, timeZone, budgetYen }
  const nextAt = nextOccurrence(plan, after)
  job.schedule = {
    ...plan,
    enabled: true,
    nextAt,
    digest: fingerprint(job, plan),
    status: 'scheduled',
    lastAt: job.schedule?.lastAt,
    lastRun: job.schedule?.lastRun,
  }
  return '定期実行を承認。次回 ' + nextAt + '（' + timeZone + '）'
}

export function nextDue(state: Session, checkedAt: number) {
  const pending = state.scheduledWork
  const job = pending
    ? state.assignments.find((j) => j.id === pending.target)
    : state.assignments
        .filter(
          (j) =>
            j.schedule?.enabled &&
            !j.boardQueue &&
            ['scheduled', 'completed'].includes(j.schedule.status) &&
            Date.parse(j.schedule.nextAt) <= checkedAt,
        )
        .sort((a, b) => a.schedule!.nextAt.localeCompare(b.schedule!.nextAt))[0]
  if (!job?.schedule) return
  const scheduledFor = job.schedule.nextAt
  return {
    job,
    id: pending?.reference ?? 'schedule-' + hashFields(job.id, scheduledFor).slice(0, 48),
    due: { scheduledFor, checkedAt, resume: !!pending },
  }
}

export function reserveOccurrence(state: Session, job: Assignment, reference: string, due: Due) {
  const s = job.schedule!
  if (
    !currentSchedule(job, state) ||
    s.nextAt !== due.scheduledFor ||
    Date.parse(s.nextAt) > due.checkedAt ||
    job.results.some((r) => r.scheduledFor === s.nextAt)
  )
    throw Error('予定または承認内容が変わりました。')
  const prev = state.scheduledWork
  if (due.resume) {
    if (
      !prev ||
      prev.target !== job.id ||
      prev.reference !== reference ||
      prev.phase !== 'ready' ||
      prev.digest !== s.digest ||
      prev.scheduledFor !== s.nextAt ||
      s.status !== 'recovering'
    )
      throw Error('再開する工程を確認してください。')
  } else {
    if (prev || !['scheduled', 'completed', 'waiting'].includes(s.status))
      throw Error('実行予定を確認してください。')
    state.scheduledWork = {
      target: job.id,
      reference,
      scheduledFor: s.nextAt,
      digest: s.digest,
      phase: 'ready',
      steps: [],
      participants: [],
    }
    s.completedSteps = 0
  }
  s.lastRun = reference
  s.lastAt = s.nextAt
  s.status = 'running'
  delete s.reason
}

export function completeOccurrence(s: WorkSchedule, finished: number) {
  s.nextAt = nextOccurrence(s, Math.max(Date.parse(s.nextAt), finished))
  s.status = 'completed'
  delete s.reason
}

export function recoverOccurrence(state: Session) {
  const work = state.scheduledWork
  if (!work || work.reference !== state.active?.id) return
  const job = state.assignments.find((j) => j.id === work.target)
  // Bindings may not yet be loaded on startup. The scheduler and the actual
  // reservation recheck the grant before any access, after installDefaults.
  if (
    job?.schedule?.enabled &&
    job.schedule.digest === work.digest &&
    job.schedule.nextAt === work.scheduledFor &&
    work.phase === 'ready' &&
    !job.sources.some((s) => s.route === 'manual')
  ) {
    job.schedule.status = 'recovering'
    job.schedule.reason = '確定済みの工程を保持し、再開前に承認と接続を確認します。'
    return '定期実行の再開を予約。確定済み工程 ' + work.steps.length + ' 件'
  }
  const reason = '中断した処理の照合が必要です。外部の実行結果を確認してください。自動再送はしません。'
  if (job) {
    job.interruption = {
      reference: work.reference,
      scheduledFor: work.scheduledFor,
      inputDigest: work.input?.digest,
      completedSteps: work.steps.length,
      stage: work.stage ?? state.active?.role ?? '処理中',
    }
    pauseSchedule(job, reason)
  }
  delete state.scheduledWork
  return reason
}

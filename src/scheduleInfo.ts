import type { Assignment, SchedulePlan } from '../server/schema.ts'

export type Schedule = NonNullable<Assignment['schedule']>

export function pendingInterruption(job: Assignment) {
  const item = job.interruption
  return item && !item.acknowledgedAt ? item : undefined
}

export const frequencies = {
  daily: '毎日',
  weekdays: '月曜〜金曜',
  weekly: '毎週',
} as const
export const weekdays = ['日', '月', '火', '水', '木', '金', '土']

export const scheduleStates = {
  scheduled: '実行予定',
  paused: '一時停止中',
  waiting: '入力待ち',
  running: '実行中',
  held: '実行保留',
  completed: '前回完了',
  recovering: '復旧中',
} satisfies Record<Schedule['status'], string>

export function scheduleAlert(schedule?: Schedule, asOf = Date.now()) {
  if (!schedule) return
  const { status, enabled, nextAt } = schedule
  if (status === 'held' || status === 'waiting') return scheduleStates[status]
  // Let the normal one-minute scheduler tick elapse before flagging a delay.
  if (enabled && (status === 'scheduled' || status === 'completed') && asOf - Date.parse(nextAt) >= 60_000)
    return '開始遅延'
}

export function scheduleLabel(plan: SchedulePlan) {
  return (
    frequencies[plan.frequency] +
    (plan.frequency === 'weekly' ? weekdays[plan.weekday!] + '曜' : '') +
    ' ' +
    plan.time +
    '（' +
    plan.timeZone +
    '）'
  )
}

export function scheduleTime(at: string, timeZone: string) {
  return new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone,
  }).format(new Date(at))
}

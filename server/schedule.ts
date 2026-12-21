import type { SchedulePlan } from './schema.ts'

const day = 86_400_000

// Both the browser preview and the ledger use wall time in the selected zone.
// A missing clock minute is skipped. A repeated minute fires only on its first occurrence.
export function nextOccurrence(plan: SchedulePlan, after: number): string {
  const { time, timeZone, frequency, weekday, budgetYen } = plan
  if (
    !Number.isFinite(after) ||
    typeof time !== 'string' ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    typeof timeZone !== 'string' ||
    timeZone.length > 80 ||
    !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone) ||
    !['daily', 'weekly', 'weekdays'].includes(frequency) ||
    (frequency === 'weekly'
      ? !Number.isInteger(weekday) || weekday! < 0 || weekday! > 6
      : weekday !== undefined) ||
    (budgetYen !== undefined && (!Number.isSafeInteger(budgetYen) || budgetYen < 1))
  )
    throw new RangeError('定期実行の曜日・時刻・タイムゾーン・予算を確認してください。')
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const wall = (instant: number) => {
    const parts = Object.fromEntries(
      fmt.formatToParts(instant).map(({ type, value }) => [type, Number(value)]),
    )
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  }
  const [hour, minute] = time.split(':').map(Number)
  const first = Math.floor(wall(after) / day) * day + (hour * 60 + minute) * 60_000
  for (let date = first; date < first + 16 * day; date += day) {
    const dow = new Date(date).getUTCDay()
    if (frequency === 'weekly' && dow !== weekday) continue
    if (frequency === 'weekdays' && (dow === 0 || dow === 6)) continue
    // Probe offsets on either side of a transition, including half-hour DST.
    const offsets = [date - day, date, date + day].map((t) => wall(t) - t)
    const instant = Math.min(...offsets.map((offset) => date - offset).filter((t) => wall(t) === date))
    if (Number.isFinite(instant) && instant > after) return new Date(instant).toISOString()
  }
  throw new RangeError('次の実行日時を計算できません。')
}

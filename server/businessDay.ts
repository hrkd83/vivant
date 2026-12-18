// The reporting day is a Japan calendar date, including weekends and holidays.
// Keep this module independent of the server runtime so the UI uses the same boundary.
const day = 24 * 60 * 60 * 1000
const jst = 9 * 60 * 60 * 1000

export function businessDay(time: number) {
  return Math.floor((time + jst) / day)
}

export function japanDate(time: number) {
  return new Date(time + jst).toISOString().slice(0, 10)
}

export function nextBusinessDay(time: number) {
  return new Date((businessDay(time) + 1) * day - jst).toISOString()
}

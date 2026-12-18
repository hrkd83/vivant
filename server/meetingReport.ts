import { authorized, designDigest, qualityPassed } from './boardPolicy.ts'
import { businessDay } from './businessDay.ts'
import type { Assignment, Session } from './schema.ts'

export function attemptedToday(job: Assignment, now: number) {
  return [job.presetAttemptAt, job.results[0]?.at, job.lastQualityHold?.at].some(
    (at) => at && businessDay(Date.parse(at)) >= businessDay(now),
  )
}

export function meetingReport(
  state: Session,
  kind: 'daily' | 'weekly',
  now = Date.now(),
): string | undefined {
  const job = state.assignments.find((item) => item.presetId === kind)
  const result = job?.results[0]
  if (
    !job ||
    !result ||
    !job.factCheck?.required ||
    !state.narrative ||
    !authorized(job) ||
    (job.board ?? job.presetApproval)?.charter !== state.narrative.version
  )
    return
  const at = Date.parse(result.at)
  const input = state.portfolioInputs?.[job.id]
  if (
    businessDay(at) !== businessDay(now) ||
    (input && (input.at !== result.at || input.digest !== designDigest(job))) ||
    (job.board?.stage === 'post' && Date.parse(job.board.at) > at) ||
    (job.presetAttemptAt && !(Date.parse(job.presetAttemptAt) <= at)) ||
    (job.lastQualityHold && !(Date.parse(job.lastQualityHold.at) < at)) ||
    result.model !== job.model ||
    !result.quality?.length ||
    !result.quality.every((c) => c?.agent)
  )
    return
  // A normal run stores the reviewing agents on their checks, independently
  // of the production workers. Recheck them with the same policy as a trial.
  if (
    !qualityPassed(
      {
        quality: result.quality,
        agents: result.quality.map((c) => c.agent),
        executionPlan: result.executionPlan,
        factCheck: result.factCheck,
      },
      [job],
    )
  )
    return
  return result.steps.at(-1)?.output.trim() || undefined
}

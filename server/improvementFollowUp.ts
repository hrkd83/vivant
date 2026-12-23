import { isDeepStrictEqual } from 'node:util'
import { authorized, completeBoard, currentBoard, designDigest, qualityPassed } from './boardPolicy.ts'
import { comparableResult } from './reviewPolicy.ts'
import type { Assignment, BoardDecision, BoardMinute, Session } from './schema.ts'

// A vote on a trial is not a vote to withdraw the current operating permission.
// Only defer a new design if the same board explicitly approved the current one.
export function evidenceFollowUp(job: Assignment, charter: number | undefined, rounds: BoardDecision[]) {
  const monitor = rounds[0]
  const pre = rounds.at(-2)
  const decision = rounds.at(-1)
  if (
    !job.presetId ||
    !charter ||
    !authorized(job) ||
    (job.board ?? job.presetApproval)?.charter !== charter ||
    monitor?.stage !== 'monitor' ||
    monitor.kind !== 'health' ||
    monitor.fingerprint !== designDigest(job) ||
    pre?.stage !== 'pre' ||
    pre.kind !== 'improvement' ||
    decision?.stage !== 'post' ||
    decision.kind !== 'improvement' ||
    pre.fingerprint !== decision.fingerprint ||
    decision.fingerprint === monitor.fingerprint ||
    !pre.proposal ||
    !isDeepStrictEqual(pre.proposal, decision.proposal) ||
    !decision.trial ||
    decision.trial.preId !== pre.id ||
    decision.trial.passed !== false ||
    (decision.trial.remedy !== 'input' && decision.trial.remedy !== 'measurement') ||
    decision.status !== 'held' ||
    !Number.isFinite(Date.parse(decision.at))
  )
    return
  const seats = job.board?.votes ?? job.presetApproval!.seats
  if (
    ![monitor, pre, decision].every(
      (r) =>
        r.charter === charter &&
        !r.human &&
        completeBoard(r) &&
        r.votes.every((v) =>
          seats.some(
            (s) => s.role === v.role && s.employeeId === v.employeeId && s.revision === v.revision,
          ),
        ),
    )
  )
    return
  if (![monitor, pre].every((r) => r.status === 'approved' && r.votes.every((v) => v.approve))) return
  const objections = decision.votes.filter((v) => !v.approve)
  if (!objections.length || !objections.every((v) => v.remedy === 'input' || v.remedy === 'measurement'))
    return
  return { monitorId: monitor.id, decision }
}

// Do not replay an old snapshot or substitute inputs fetched during a trial.
// The normal run commits the reviewed result and its input together.
export function awaitingEvidence(job: Assignment, state: Session) {
  const followUp = job.improvementFollowUp
  if (!followUp) return false
  const result = comparableResult(job, state.portfolioInputs?.[job.id], designDigest(job))
  return (
    !result ||
    !(Date.parse(result.at) > Date.parse(followUp.decision.at)) ||
    result.model !== job.model ||
    !result.steps.at(-1)?.output.trim() ||
    !!job.lastQualityHold ||
    !result.quality?.every((c) => c?.agent) ||
    !qualityPassed({ ...result, agents: result.quality.map((c) => c.agent) }, [job])
  )
}

// Upgrade pre-existing holds only when the last immutable minute corroborates
// the entire ballot. Never manufacture a human decision or edit a past minute.
export async function restoreFollowUps(
  state: Session,
  db: {
    priorMinutes(target: string): Promise<BoardMinute[]>
    headquarters: Parameters<typeof currentBoard>[1]
  },
) {
  const restored: string[] = []
  if (state.active || state.concurrentChat) return restored
  for (const job of state.assignments) {
    if (
      !job.presetId ||
      !job.lastReview ||
      job.lastReview.human ||
      job.candidate ||
      job.improvementFollowUp ||
      job.boardQueue ||
      job.reviewError ||
      (job.interruptedReview && !(Date.parse(job.interruptedReview.at) < Date.parse(job.lastReview.at)))
    )
      continue
    const [minute] = await db.priorMinutes(job.id)
    if (
      minute?.kind !== 'regular' ||
      minute.target !== job.id ||
      minute.portfolio ||
      !isDeepStrictEqual(minute.rounds.at(-1), job.lastReview)
    )
      continue
    const followUp = evidenceFollowUp(job, state.narrative?.version, minute.rounds)
    if (!followUp || !(await currentBoard(job, db.headquarters))) continue
    job.improvementFollowUp = followUp
    delete job.lastReview
    restored.push(job.id)
  }
  return restored
}

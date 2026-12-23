import { archiveBoard, authorized, submissionDigest, reviewInterval } from './boardPolicy.ts'
import { boardRoute, presetReady } from './ai-config.ts'
import { sourceEndpoints as endpoints } from './gateway.ts'
import { apply } from './platform.ts'
import { attemptedToday, meetingReport } from './meetingReport.ts'
import { feedDueAt } from './presetWork.ts'
import { portfolioTargets, portfolioDueAt, invalidatePortfolio } from './portfolioOperations.ts'
import type { createOperations } from './operations.ts'
import { Conflict, type openLedger } from './ledger.ts'
import type { Session, Command } from './schema.ts'
import { currentSchedule, nextDue, pauseSchedule } from './recurring.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>

// One clock for all seats. The next check and a delegated first run survive
// restarts in the same snapshot as the approval. Reserving consumes that
// intent before doing any I/O. An ambiguous run is never submitted again.
export function boardScheduler(
  db: DB,
  operations: ReturnType<typeof createOperations>,
  execute = apply,
  bootstrap?: (state: Session) => Promise<void>,
) {
  let closed = false
  let work: Promise<void> | undefined
  let timer: NodeJS.Timeout | undefined
  async function drain(asOf?: number) {
    if (bootstrap && !closed) {
      const entry = await db.read()
      if (entry && !closed) await bootstrap(entry.state)
    }
    const checked = new Set<string>()
    const attempted = new Set<string>()
    let weeklyChecked = false
    while (!closed) {
      const record = await db.read()
      if (
        closed ||
        !record ||
        !record.state.narrative ||
        record.state.active ||
        record.state.concurrentChat
      )
        return
      // A long board review may cross midnight. Recheck the Japan date
      // before reusing its agenda for another assignment.
      const now = asOf ?? Date.now()
      const jobs = record.state.assignments
      const managed = jobs.some((j) => j.presetId)
      // Disabling a required model is a pause, not a failed attempt. Retain
      // explicit review requests and leave the prior approval in place.
      // Setup gates the six routines. A user may have explicitly submitted
      // an unrelated assignment with its own valid model and permissions.
      const setupReady =
        !record.state.setup ||
        (!!record.state.setup.completedAt && jobs.some((j) => j.presetId && presetReady(j)))
      const ready = setupReady && (!record.state.modelGrants || !!boardRoute())
      const queued = jobs.find((j) => j.boardQueue && (!j.presetId || (ready && presetReady(j))))
      // nextAt is the durable queue. A new reservation compares the ledger
      // revision and consumes the job/time pair under the same row lock.
      const item = nextDue(record.state, now)
      if (item && (!queued || item.due.resume)) {
        const { job, id, due } = item
        if (attempted.has(id)) return
        attempted.add(id)
        const target = job.id
        const needsInput =
          job.sources.some((source) => source.route === 'manual') ||
          job.executionPlan?.steps.some((step) => step.tools?.some((tool) => tool.kind === 'stt'))
        const permitted =
          currentSchedule(job, record.state) && (!record.state.modelGrants || !!boardRoute())
        let hold = !permitted
        if (permitted && !needsInput) {
          try {
            await operations.start(id, (signal) =>
              execute(
                db,
                { action: 'run', target, text: '' },
                id,
                record.seq,
                true,
                undefined,
                signal,
                due,
              ),
            )
            continue
          } catch (error) {
            if (closed || error instanceof Conflict) return
            // Post-reservation failures are recorded by apply. A changed
            // revision cannot be overwritten by this preflight fallback.
            hold = true
          }
        }
        try {
          await db.change('defer:' + id + ':' + record.seq, record.seq, (prev) => {
            const state = structuredClone(prev!)
            const draft = state.assignments.find((j) => j.id === target)!
            const reason = hold
              ? '予定、承認、接続先または予算を確認してください。自動実行を保留しました。'
              : '今回の手渡し資料を待っています。新しい資料を指定して実行してください。'
            if (hold) pauseSchedule(draft, reason)
            else Object.assign(draft.schedule!, { status: 'waiting', reason })
            if (state.scheduledWork?.target === target) delete state.scheduledWork
            return {
              state,
              event: {
                action: hold ? 'scheduleHeld' : 'inputRequired',
                target,
                label: reason,
                actor: 'VIVANT',
              },
            }
          })
        } catch (error) {
          if (!(error instanceof Conflict)) throw error
        }
        continue
      }
      if (!queued && (!setupReady || (managed && !ready))) return
      const agenda = portfolioTargets(record.state)
      const due = portfolioDueAt(record.state, agenda)
      const weeklyDue = !weeklyChecked && !!due && Date.parse(due) <= now
      const daily = jobs
        .filter(
          (j) =>
            !checked.has(j.id) &&
            j.approved &&
            !j.candidate &&
            (!j.lastReview || j.lastReview.human) &&
            j.nextReviewAt &&
            Date.parse(j.nextReviewAt) <= now &&
            (!j.presetId || presetReady(j)),
        )
        // If a daily meeting redesigns its own agenda job, consume this
        // report for the other due assignments before switching to that design.
        .sort(
          (a, b) =>
            Number(a.presetId === 'daily') - Number(b.presetId === 'daily') ||
            a.nextReviewAt!.localeCompare(b.nextReviewAt!),
        )[0]
      // Explicit board requests have priority over periodic work. Never
      // infer a meeting mandate from a different preset's approval.
      const scheduled =
        !queued &&
        managed &&
        jobs.find((j) => {
          if (
            !j.presetId ||
            attempted.has(j.id) ||
            (j.board ?? j.presetApproval)?.charter !== record.state.narrative?.version
          )
            return false
          if (j.presetId === 'daily' || j.presetId === 'weekly')
            return (
              (j.presetId === 'daily' ? !!daily : weeklyDue) && !attemptedToday(j, now) && authorized(j)
            )
          const at = feedDueAt(j)
          return !!at && Date.parse(at) <= now
        })
      if (scheduled) {
        const target = scheduled.id
        const id = crypto.randomUUID()
        attempted.add(target)
        try {
          await operations.start(id, (signal) =>
            execute(db, { action: 'run', target, text: '' }, id, record.seq, true, undefined, signal),
          )
        } catch (error) {
          if (closed || error instanceof Conflict) return
          // A reserved run has already stamped presetAttemptAt. Persist
          // preflight failures too, without revoking an approved workflow.
          try {
            await db.change('skip:' + id, record.seq, (prev) => {
              const state = structuredClone(prev!)
              const draft = state.assignments.find((j) => j.id === target)!
              draft.presetAttemptAt = new Date(now).toISOString()
              return {
                state,
                event: {
                  action: 'boardHeld',
                  label: '定例業務を開始できませんでした。当日の自動再送を止めました。',
                  target,
                  actor: 'VIVANT',
                },
              }
            })
          } catch (e) {
            if (!(e instanceof Conflict)) throw e
          }
        }
        // The run can alter candidates and the weekly agenda. Reload the
        // committed result and its checks before deciding to convene.
        continue
      }
      if (!queued && weeklyDue && (!managed || meetingReport(record.state, 'weekly', now))) {
        weeklyChecked = true
        const id = crypto.randomUUID()
        try {
          await operations.start(id, (signal) =>
            execute(
              db,
              { action: 'reviewPortfolio', target: agenda[0] },
              id,
              record.seq,
              true,
              undefined,
              signal,
            ),
          )
        } catch {
          // A failed or interrupted comparison never invalidates prior approvals.
        }
        if (!managed) return
        continue
      }
      const job = queued ?? daily
      if (!job) return
      if (!queued && managed && !meetingReport(record.state, 'daily', now)) return
      const target = job.id
      const id = crypto.randomUUID()
      const cmd: Command =
        job.boardQueue === 'launch'
          ? { action: 'approve', target }
          : job.boardQueue === 'start'
            ? { action: 'run', text: '', target }
            : { action: 'reviewBoard', target }
      if (cmd.action === 'reviewBoard') checked.add(target)
      try {
        if (job.boardQueue && job.queueDigest !== submissionDigest(job, endpoints())) throw Error('stale')
        if (cmd.action !== 'approve' && !authorized(job)) throw Error('stale')
        await operations.start(id, (signal) => execute(db, cmd, id, record.seq, true, undefined, signal))
      } catch (error) {
        // A command already reserved in the ledger owns its own cleanup.
        // Only handle preflight failures against the original revision here.
        if (closed || error instanceof Conflict) return
        try {
          await db.change('skip:' + id, record.seq, (prev) => {
            const state = structuredClone(prev!)
            const draft = state.assignments.find((j) => j.id === target)!
            if (draft.approved && cmd.action === 'reviewBoard') {
              delete draft.boardQueue
              delete draft.queueDigest
              draft.nextReviewAt = new Date(now + reviewInterval).toISOString()
              draft.reviewError = '自動点検を保留しました。現在の設定を確認してください。'
              return {
                state,
                event: { action: 'boardHeld', label: draft.reviewError, target, actor: 'VIVANT' },
              }
            }
            invalidatePortfolio(state, target, false)
            archiveBoard(draft)
            draft.approved = false
            draft.boardError =
              '条件や接続先が変わったため自動処理を保留しました。設計と接続先を確認してください。'
            return {
              state,
              teamChange: draft,
              event: { action: 'boardHeld', label: draft.boardError, target, actor: 'VIVANT' },
            }
          })
        } catch (e) {
          if (!(e instanceof Conflict)) throw e
        }
      }
    }
  }
  function check(now?: number) {
    if (!work && !closed)
      work = drain(now).finally(() => {
        work = undefined
      })
    return work
  }
  function wake() {
    void check()?.catch(() => console.error('経営ボードの自動点検を開始できません。'))
  }
  return {
    check,
    wake,
    start() {
      if (!timer && !closed) {
        timer = setInterval(wake, 60_000)
        timer.unref()
        wake()
      }
    },
    async close() {
      closed = true
      clearInterval(timer)
      await work?.catch(() => {})
    },
  }
}

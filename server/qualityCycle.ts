import { createHash } from 'node:crypto'
import { createAgents } from './agentRuntime.ts'
import { sameBinding, type AgentView, type ResolveEmployee } from './agentTypes.ts'
import { reviseBoardDraft } from './blogAuthor.ts'
import { limits } from './limits.ts'
import { checkDeliverable } from './quality.ts'
import type { QualityHistory, QualityRound, Result } from './schema.ts'
import { canReviseStep } from './trialMeasurement.ts'
import { executeWorkflow, type Workflow } from './workflow.ts'

type Review = Parameters<typeof checkDeliverable>[0]
type Cycle = Omit<Review, 'output' | 'outputs' | 'priorChecks'> & {
  outputs: Result['steps']
  sequence: Workflow['sequence']
  resolveStep: ResolveEmployee
  blogAuthor?: Result['blogAuthor']
  track?: Workflow['track']
  beforeRequest?: Workflow['beforeRequest']
  onHistory?: (history: QualityHistory) => void
  beforeRevision?: () => Promise<void>
}

const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex')
const normalize = (text: string) => text.normalize('NFC').trim().replace(/\s+/gu, ' ')

// Describe the range changed without keeping a second copy of confidential drafts.
function change(before: string, after: string, role: string, rewrite: boolean, blog: boolean) {
  const left = before.split(/\r?\n/)
  const right = after.split(/\r?\n/)
  let start = 0
  while (start < left.length && left[start] === right[start]) start++
  let end = 0
  while (end < Math.min(left.length, right.length) - start && left.at(-end - 1) === right.at(-end - 1))
    end++
  const removed = left.length - start - end
  const added = right.length - start - end
  const notes: string[] = []
  if (rewrite) notes.push('同じ当番が原稿を書き直し、再編集')
  if (blog && (added || removed)) {
    const [oldTitle, ...oldBody] = before.trim().split(/\r?\n\s*\r?\n/)
    const [newTitle, ...newBody] = after.trim().split(/\r?\n\s*\r?\n/)
    if (oldTitle !== newTitle) notes.push('題名を変更')
    if (oldBody.length !== newBody.length) {
      notes.push('本文を' + oldBody.length + '段落から' + newBody.length + '段落に変更')
    } else {
      const positions = newBody.flatMap((line, index) => (oldBody[index] !== line ? [index + 1] : []))
      if (positions.length) notes.push('本文の第' + positions.join('、第') + '段落を変更')
    }
  } else if (added || removed) {
    notes.push(start + 1 + '行目から' + (!added ? '削除' : !removed ? '追加' : '書き換え'))
  } else notes.push('変更なし')
  return { role, added, removed, summary: notes.join('。') }
}

export function reviewCount(history: QualityHistory) {
  return history.rounds.reduce((n, round) => n + round.checks.length, 0)
}

export function revisionTurns(history: QualityHistory) {
  return history.revisions.reduce((n, view) => n + view.turns, 0)
}

// A correction belongs to the current run, with its original cancellation and
// spending guard. Never fetch a source, replay a tool or repeat a failed call.
export async function reviewWithCorrections(args: Cycle) {
  const { job, model, resolve, signal, references, sequence, resolveStep, presetChoice } = args
  const history: QualityHistory = { rounds: [], revisions: [], stop: 'interrupted' }
  const previous = new Set<string>()
  const objections = new Set<string>()
  const sessions = new Set(args.authors.map((a) => a.runtime?.sessionId))
  let { text, blogAuthor, outputs } = args
  const last = outputs.at(-1)!
  const index = (last.stepNumber ?? outputs.length) - 1
  const owner = args.authors.find((a) => a.id === last.id)
  const register = (a: AgentView) => {
    const session = a.runtime?.sessionId
    if (!session || sessions.has(session) || a.state !== 'released' || a.outcome !== 'completed')
      throw Error('修正・品質確認の独立した実行記録がありません。')
    sessions.add(session)
  }
  let round: QualityRound = { checks: [], digest: fingerprint(last.output) }
  history.rounds.push(round)
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    const output = outputs.at(-1)!.output
    previous.add(fingerprint(normalize(output)))
    const review = await checkDeliverable({
      ...args,
      text,
      output,
      outputs,
      priorChecks: history.rounds[0].checks,
      authors: [...args.authors, ...history.revisions],
    })
    for (const check of review.checks) register(check.agent)
    round.checks = review.checks
    function done(stop: QualityHistory['stop']) {
      history.stop = stop
      return { ...review, outputs, text, blogAuthor, history }
    }
    if (review.remedy === 'none') return done('passed')
    args.onHistory?.(history)
    const issues = review.checks.filter((c) => c.status !== 'pass')
    if (issues.some((c) => c.status === 'insufficient' && !c.correction)) return done('input')
    const rewrite = issues.some((c) => c.correction === 'draft')
    if (
      !owner ||
      !canReviseStep(job, index) ||
      last.assets?.length ||
      last.transcript ||
      issues.some((c) => c.correction === 'design') ||
      (rewrite && (job.presetId !== 'blog' || !blogAuthor || outputs.length !== 1))
    )
      return done('unavailable')
    if (attempt >= limits.qualityRevisions) return done('limit')
    const key = JSON.stringify(issues.map((c) => [c.role, c.status, c.correction, normalize(c.reason)]))
    if (objections.has(key)) return done('repeated')
    objections.add(key)
    const feedback = issues.map((c) => c.role + '　' + c.reason).join('\n')
    signal.throwIfAborted()
    await args.beforeRevision?.()
    signal.throwIfAborted()
    if (rewrite && blogAuthor) {
      history.initialAuthor ??= blogAuthor.agent
      const draft = await reviseBoardDraft({
        text,
        feedback,
        model: model.id,
        signal,
        resolve,
        original: blogAuthor.agent,
        update: async (views, turn) => args.track?.(-1)(views.at(-1)!, views, turn),
      })
      register(draft.agent)
      history.revisions.push(draft.agent)
      blogAuthor = { ...blogAuthor, agent: draft.agent }
      text = draft.text
    }
    // Pin the employee including the definition revision before any inference.
    const binding = async (role: string) => {
      const current = await resolveStep(role)
      if (role !== last.role || !sameBinding(owner, current))
        throw Error('修正担当の登録が変更されました。')
      return current
    }
    // A correction starts a fresh session on the original worker or trial
    // deployment. Keep the role restriction above as an independent check.
    const runtime = createAgents(
      signal,
      Object.assign(binding, { worker: resolveStep.worker, workers: resolveStep.workers }),
    )
    try {
      const revised = await executeWorkflow({
        runtime,
        job,
        model,
        sequence,
        presetChoice,
        text,
        references,
        resumeSteps: outputs.slice(0, -1),
        beforeRequest: args.beforeRequest,
        beforeStep: async (step) => {
          if (step !== index) throw Error('修正対象の工程が変わりました。')
        },
        track: args.track,
        correction: { attempt: attempt + 1, feedback, previous: output },
      })
      signal.throwIfAborted()
      const [view] = runtime.snapshots()
      if (
        !view ||
        revised.length !== outputs.length ||
        revised.at(-1)?.id !== view.id ||
        !sameBinding(view, await binding(last.role))
      )
        throw Error('修正担当の実行を確認できません。')
      register(view)
      history.revisions.push(view)
      const updated = revised.at(-1)!.output
      round = {
        checks: [],
        digest: fingerprint(updated),
        change: change(
          output,
          updated,
          rewrite && blogAuthor ? blogAuthor.name + '・' + last.role : last.role,
          rewrite,
          job.presetId === 'blog',
        ),
      }
      history.rounds.push(round)
      if (previous.has(fingerprint(normalize(updated)))) return done('unchanged')
      outputs = revised
    } catch (error) {
      // A correction has its own runtime. Preserve the failed session and
      // its sanitized issue for the interrupted run, never the rejected draft.
      const failed = runtime.snapshots().find((view) => view.outcome === 'failed')
      if (failed) history.revisions.push(failed)
      throw error
    } finally {
      await runtime.close()
    }
  }
}

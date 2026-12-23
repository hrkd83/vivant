import { costScope } from './usage.ts'
import { limits } from './limits.ts'
import { resolveThread } from './threads.ts'
import { organizationAccess } from './ai-config.ts'
import type { planAdvice } from './advisorRoute.ts'
import type { seekAdvice } from './advisors.ts'
import { askLiaison } from './consultation.ts'
import { voiceAdviceIssue, type AdviceIssue } from './voiceDiagnostics.ts'
import { failureMessage, type VoiceFeedback } from './voiceFeedback.ts'
import { prepareVoiceJudge } from './gateway.ts'
import { textKnowledge } from './knowledge.ts'
import { ReadIssue } from './webTransport.ts'
import type { openLedger } from './ledger.ts'
import { legacyContext, liaisonScope, recallMemory } from './memory.ts'
import type { MemoryRef } from './memoryTypes.ts'
import type { Session } from './schema.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
type Prepared = {
  turn: number
  judge: ReturnType<typeof prepareVoiceJudge>
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
}
type Call = {
  ref: MemoryRef
  seen: Set<string>
  current?: AbortController
  last?: { turn: number; at: number; failed: boolean; issue?: AdviceIssue }
  pending?: { turn: number; roles: string[]; running?: AbortController }
  turn: number
  until: number
  prepared?: Prepared
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function cancelPending(call: Call) {
  call.pending?.running?.abort()
  call.pending = undefined
}

// Allow one round trip on this call only. The browser can report acceptance
// but cannot supply a reason, an answer or a transcript of what Live said.
function takeFeedback(call: Call, receipt: unknown): VoiceFeedback | undefined {
  const last = call.last
  if (!last || Date.now() - last.at > 60_000 || !receipt || typeof receipt !== 'object') return
  const { turn, delivery } = receipt as Record<string, unknown>
  if (last.turn !== turn || (delivery !== 'sent' && delivery !== 'accepted' && delivery !== 'rejected'))
    return
  call.last = undefined
  return {
    結果: last.failed ? '確認失敗' : '回答',
    ...(last.failed && { 終了理由: failureMessage(last.issue) }),
    音声側への通知:
      delivery === 'accepted' ? '受付済み' : delivery === 'rejected' ? '受付失敗' : '送信済み・受付未確認',
  }
}

// The timer only reclaims an unclaimed credential prefetch. Once a matching
// transcript arrives, its request owns the lookup even during a cold start.
function claimPrepared(call: Call, turn?: number) {
  const prepared = call.prepared
  if (!prepared) return
  call.prepared = undefined
  clearTimeout(prepared.timer)
  if (turn === prepared.turn) return prepared
  prepared.controller.abort()
}

// No voice material is stored here. Only a scoped microphone handshake can issue
// a grant. Refreshing/clearing the conversation invalidates its previous epoch.
export function createLiveAdvice(db: DB, consult?: typeof seekAdvice, decide?: typeof planAdvice) {
  const calls = new Map<string, Call>()
  let closed = false
  const idleWindow = 2 * 60 * 60 * 1000
  function discard(token: string, call: Call) {
    claimPrepared(call)
    call.current?.abort()
    cancelPending(call)
    calls.delete(token)
  }
  function revoke(target: string | undefined) {
    for (const [token, call] of calls) if (call.ref.target === target) discard(token, call)
  }
  function close() {
    closed = true
    for (const [token, call] of calls) discard(token, call)
  }
  function issue(ref: MemoryRef) {
    if (closed) return
    const grant = organizationAccess()
    if (!grant.voice || ref.model !== grant.model) return
    const now = Date.now()
    // Expiring credentials must prevent new work, not interrupt a request
    // already accepted when a second browser or microphone connects.
    const idle = (call: Call) => !call.current && !call.pending?.running
    for (const [token, call] of calls) if (call.until < now && idle(call)) discard(token, call)
    if (calls.size >= 32) {
      const oldest = Array.from(calls).find(([, call]) => idle(call))
      if (!oldest) return
      discard(...oldest)
    }
    const token = crypto.randomUUID()
    calls.set(token, { ref: { ...ref }, turn: 0, seen: new Set(), until: now + idleWindow })
    return token
  }
  async function prepare(token: unknown, input: unknown) {
    if (typeof token !== 'string') return false
    const call = calls.get(token)
    if (!call || call.until < Date.now() || !input || typeof input !== 'object' || Array.isArray(input))
      return false
    const { model, epoch, target, turn } = input as Record<string, unknown>
    if (
      !organizationAccess().voice ||
      model !== call.ref.model ||
      target !== call.ref.target ||
      epoch !== call.ref.epoch ||
      typeof turn !== 'number' ||
      !Number.isSafeInteger(turn) ||
      turn <= call.turn ||
      call.prepared
    )
      return false
    if (
      (await db.memory.read(liaisonScope(call.ref), 1)).epoch !== epoch ||
      !calls.has(token) ||
      call.prepared ||
      turn <= call.turn
    )
      return false
    const controller = new AbortController()
    const judge = prepareVoiceJudge(controller.signal)
    const timer = setTimeout(() => {
      if (call.prepared?.controller === controller) claimPrepared(call)
    }, 15000)
    timer.unref()
    call.prepared = { turn, judge, controller, timer }
    return true
  }
  async function lookup(
    token: unknown,
    input: unknown,
    owner: AbortSignal,
    progress?: (text: string) => void,
    onChecking?: () => void,
  ) {
    const call = typeof token === 'string' ? calls.get(token) : undefined
    if (!call || call.until < Date.now() || !input || typeof input !== 'object' || Array.isArray(input))
      return
    const { requestId, query, model, target, epoch, turn, pendingTurn, previous } = input as Record<
      string,
      unknown
    >
    const { ref } = call
    if (
      !organizationAccess().voice ||
      model !== ref.model ||
      epoch !== ref.epoch ||
      target !== ref.target ||
      typeof requestId !== 'string' ||
      !uuid.test(requestId) ||
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > limits.voice.liveQuery ||
      query.includes('\0') ||
      owner.aborted ||
      (turn === undefined
        ? !!call.current || call.turn !== 0
        : typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn <= call.turn) ||
      (pendingTurn !== undefined &&
        (typeof pendingTurn !== 'number' ||
          !Number.isSafeInteger(pendingTurn) ||
          pendingTurn <= 0 ||
          pendingTurn > call.turn)) ||
      call.seen.has(requestId)
    )
      return
    const feedback = takeFeedback(call, previous)
    if (typeof turn === 'number') call.turn = turn
    const prepared = claimPrepared(call, typeof turn === 'number' ? turn : undefined)
    // Only a published consultation can outlive another utterance. If its
    // result arrived while the caller was talking, the browser holds it until
    // Hayato rules on the interruption. Retain only its number and role names.
    if (call.pending && !call.pending.running && call.pending.turn !== pendingTurn) call.pending = undefined
    const pending = call.pending?.turn === pendingTurn ? call.pending : undefined
    call.current?.abort()
    const current = new AbortController()
    const signal = AbortSignal.any([owner, current.signal])
    const release = () => prepared?.controller.abort()
    if (prepared) signal.addEventListener('abort', release, { once: true })
    call.current = current
    call.seen.add(requestId)
    if (call.seen.size > 512) call.seen.delete(call.seen.values().next().value!)
    call.until = Date.now() + idleWindow
    try {
      const state = await db.read()
      if (!state || signal.aborted) return
      const thread = resolveThread(state.state, ref.target)
      if (!thread || thread.meta?.archived || thread.job?.supersededBy) return
      const { job } = thread
      const scope = liaisonScope(ref)
      const knowledge = await textKnowledge(db, state, { ...ref, query, channel: 'voice', signal }).catch(
        (error) => {
          // A newer utterance can supersede this one during retrieval.
          if (signal.aborted) return
          if (error instanceof ReadIssue) return error
          throw error
        },
      )
      if (!knowledge || signal.aborted) return
      if (knowledge instanceof ReadIssue) {
        if ((await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
        cancelPending(call)
        return { answer: knowledge.message, label: undefined }
      }
      const memory = await recallMemory(db.memory, scope, ref.epoch)
      if (job?.approved) delete memory.整理中の要件
      if (signal.aborted) return
      onChecking?.()
      signal.throwIfAborted()
      const payload = {
        相談: query,
        記憶: memory,
        組織情報: knowledge,
        会話: legacyContext(thread.turns, ref.model),
      }
      const advice = await costScope({ target: job?.id ?? 'platform', phase: '連絡官' }, () =>
        askLiaison({
          db,
          model: ref.model,
          ref: { scope, epoch: ref.epoch },
          input: payload,
          channel: 'voice',
          signal,
          pendingRoles: pending?.roles,
          feedback,
          // Speak only a confirmed plan. Neither user text nor model free-form
          // output is permitted in this early response header.
          async planned({ specialists }, action) {
            if (signal.aborted || action === 'wait') return
            cancelPending(call)
            if (!progress || (!specialists.length && action !== 'consult')) return
            if ((await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
            const team = specialists.length === 1 ? specialists[0].role : '専門担当'
            progress(specialists.length ? team + 'にも聞いてみますね。' : 'ハヤトが確認中')
            if (typeof turn === 'number' && call.current === current && !signal.aborted) {
              call.pending = { turn, roles: specialists.map((s) => s.role), running: current }
              call.current = undefined
            }
          },
          decide,
          judge: prepared?.judge,
          consult,
        }),
      ).catch(async (err) => {
        if (signal.aborted || (await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
        // A follow-up can be waiting for its own decision while the browser
        // holds the failure. Keep the turn number just like a completed answer
        // so a wait releases it, but a cancellation or correction discards it.
        if (call.pending?.running === current) delete call.pending.running
        if (typeof turn === 'number')
          call.last = { turn, at: Date.now(), failed: true, issue: voiceAdviceIssue(err) }
        throw err
      })
      if (!advice || (await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
      if (!advice.answer)
        return {
          speak: false as const,
          ...(pending && call.pending === pending && { keepPending: true as const }),
        }
      if (call.pending?.running === current) delete call.pending.running
      if (typeof turn === 'number') call.last = { turn, at: Date.now(), failed: false }
      return { answer: advice.answer.slice(0, 300).replace(/[\uD800-\uDBFF]$/, ''), label: advice.label }
    } finally {
      signal.removeEventListener('abort', release)
      release()
      if (call.current === current) call.current = undefined
      if (call.pending?.running === current) call.pending = undefined
    }
  }
  return { issue, lookup, prepare, revoke, close }
}

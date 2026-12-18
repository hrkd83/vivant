import { costScope } from './usage.ts'
import { limits } from './limits.ts'
import { resolveThread } from './threads.ts'
import { organizationAccess } from './ai-config.ts'
import type { planAdvice } from './advisorRoute.ts'
import type { seekAdvice } from './advisors.ts'
import { askLiaison } from './consultation.ts'
import { prepareVoiceJudge } from './gateway.ts'
import { textKnowledge } from './knowledge.ts'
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
  ) {
    const call = typeof token === 'string' ? calls.get(token) : undefined
    if (!call || call.until < Date.now() || !input || typeof input !== 'object' || Array.isArray(input))
      return
    const { requestId, query, model, target, epoch, turn, pendingTurn } = input as Record<string, unknown>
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
    if (typeof turn === 'number') call.turn = turn
    const prepared = claimPrepared(call, typeof turn === 'number' ? turn : undefined)
    // Only a published specialist turn can outlive another utterance. If its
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
      if (!state) return
      const thread = resolveThread(state.state, ref.target)
      if (!thread || thread.meta?.archived || thread.job?.supersededBy) return
      const { job } = thread
      const scope = liaisonScope(ref)
      const knowledge = await textKnowledge(db, state, { ...ref, query })
      if (!knowledge) return
      const memory = await recallMemory(db.memory, scope, ref.epoch)
      if (job?.approved) delete memory.整理中の要件
      if (signal.aborted) return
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
          // Speak only a confirmed plan. Neither user text nor model free-form
          // output is permitted in this early response header.
          async planned({ specialists }, action) {
            if (signal.aborted || action === 'wait') return
            cancelPending(call)
            if (!progress || !specialists.length) return
            if ((await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
            const team = specialists.length === 1 ? specialists[0].role : '専門担当'
            progress(team + 'にも聞いてみますね。')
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
        if (signal.aborted || (await db.memory.read(scope, 1)).epoch !== ref.epoch) return
        throw err
      })
      if (!advice || (await db.memory.read(scope, 1)).epoch !== ref.epoch || signal.aborted) return
      if (!advice.answer)
        return {
          speak: false as const,
          ...(pending && call.pending === pending && { keepPending: true as const }),
        }
      if (call.pending?.running === current) delete call.pending.running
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

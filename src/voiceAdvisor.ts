import { limits } from '../server/limits.ts'
import { failureMessage } from '../server/voiceFeedback.ts'
import type { createVoiceMemory } from './voiceMemory.ts'
import { appCredentials } from './appRequest.ts'

const encoder = new TextEncoder()

// Byte length conservatively bounds the number of tokens (500 per append).
// Keep sentence boundaries where possible, even with Japanese captions.
function* parts(text: string) {
  let part = ''
  for (const sentence of text.split(/(?<=[。！？.!?\n])/u)) {
    if (part && encoder.encode(part + sentence).length > 450) {
      yield part
      part = ''
    }
    for (const character of sentence) {
      if (encoder.encode(part + character).length > 450) {
        yield part
        part = ''
      }
      part += character
    }
  }
  if (part) yield part
}

const meaningful = (delta: string) => /[^\p{P}\s]/u.test(delta)
// Match only a complete, standalone check-in while a lookup is outstanding.
const checkIns = [
  '今って本当に調べてる',
  'いまって本当に調べてる',
  'まだ確認してる',
  'まだ確認中',
  'まだ調査中',
  '時間かかってない',
  '確認に時間かかってない',
  'なんか確認にめっちゃ時間かかってない',
  'まだ',
  'まだかな',
  'まだなの',
  'まだですか',
  'まだかかる',
  'どうなった',
  '調べてる',
  '調べてるの',
  'まだ調べてる',
  'ちゃんと調べてる',
  '本当に調べてる',
  '本当に調べてるの',
  '本当に調べている',
  '本当に調べていますか',
  'ほんとに調べてる',
  'ほんとうに調べてる',
  '本当に確認してる',
]
const checkInText = (text: string) => text.replace(/[\s、。！？?!.,]/gu, '')
// Tiny reactions are audible to Live already. They must not commission a
// second answer, consume a delivery receipt, or cancel the first question.
const reaction = (text: string) =>
  /^(?:え[っえー]*|ん[ーん]*|うん(?:うん)?|あ[っあー]*|へえ+|へー+|おっ|えっと|えーと|なんか)$/u.test(text)
// Hold possible first syllables until the caption settles. Only a complete
// reaction can release the original result without sending another query.
const startsReaction = (text: string) => reaction(text) || /^(?:う|うんう|へ|お|な|なん)$/u.test(text)
function unfinished(text: string) {
  return (
    !/[?？!！]\s*$/u.test(text) &&
    /(?:^なん|の中(?:に|で)?|についての|に定義されて|業務(?:の?一覧)?を|えっと|えーと|なんか|プラットフォーム上に)$/u.test(
      checkInText(text),
    )
  )
}
type Request = {
  controller: AbortController
  turn: number
  requestId: string
  delegation: string | null
  checking?: boolean
  notified?: boolean
}
type Result = {
  answer?: string
  label?: string
  speak?: boolean
  keepPending?: boolean
  error?: boolean
  issue?: string
}
type Pending = { request: Request; note: string; hold: boolean; result?: Result }
const quietBeforeNotice = 2500
const failureReasons = new Map([
  ['request', '接続先がリクエストを受け付けませんでした'],
  ['model', 'AIモデルの処理エラー'],
  ['response', '回答の形式エラー'],
  ['runtime', 'ハヤトの実行エラー'],
  ['connection', '通信エラー'],
])

// A long-running decision can outlive the first HTTP keepalive. Read the
// confirmed delegation as soon as it arrives, without waiting for the answer.
async function readAdvice(
  response: Response,
  signal: AbortSignal,
  request: Request,
  checking: () => void,
  progress: (text: string) => void,
): Promise<Result> {
  const format = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (!response.ok) {
    // Error bodies can contain private details. Accept only a known issue code.
    const issue = format === 'application/json' ? (await response.json())?.issue : undefined
    return { error: true, issue: failureReasons.has(issue) ? issue : undefined }
  }
  const version = response.headers.get('X-Vivant-Voice-Flow')
  const tagged = version === 'turn-v1'
  if (version && (!tagged || format !== 'application/x-ndjson')) throw Error()
  if (format !== 'application/x-ndjson') {
    const note = response.headers.get('X-Vivant-Voice-Progress')
    if (note) {
      try {
        progress(decodeURIComponent(note))
      } catch {
        // The old optional progress header must never swallow a final answer.
      }
    }
    return (await response.json()) as Result
  }
  if (!response.body) throw Error()
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  let buffer = ''
  let result: Result | undefined
  let started = false,
    delegated = false
  let watchdog: number | undefined
  let stalled = false
  try {
    for (;;) {
      signal.throwIfAborted()
      // The server sends an empty line every 20 s even during long work.
      // Only detect a lost stream, never impose a deadline on the research.
      if (tagged)
        watchdog = window.setTimeout(() => {
          stalled = true
          cancel()
        }, 75_000)
      const { done, value } = await reader.read()
      window.clearTimeout(watchdog)
      signal.throwIfAborted()
      if (stalled) return { error: true, issue: 'connection' }
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop()!
      if (buffer.length > 16384) throw Error()
      for (const line of lines) {
        if (!line.trim()) continue
        if (line.length > 16384 || result) throw Error()
        const frame = JSON.parse(line)
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error()
        if (tagged || 'turn' in frame || 'requestId' in frame) {
          if (!tagged || frame.turn !== request.turn || frame.requestId !== request.requestId) throw Error()
          const only = (...keys: string[]) =>
            Object.keys(frame).every((key) => key === 'turn' || key === 'requestId' || keys.includes(key))
          if (frame.checking === true && only('checking') && !started) {
            started = true
            checking()
          } else if (frame.error === true && only('error', 'issue')) {
            result = { error: true, issue: failureReasons.has(frame.issue) ? frame.issue : undefined }
          } else if (!started) throw Error()
          else if (
            typeof frame.progress === 'string' &&
            frame.progress.trim() &&
            frame.progress.length <= 60 &&
            only('progress') &&
            !delegated
          ) {
            delegated = true
            progress(frame.progress)
          } else if (
            typeof frame.answer === 'string' &&
            frame.answer.trim() &&
            only('answer', 'label') &&
            (frame.label === undefined || typeof frame.label === 'string')
          )
            result = frame
          else if (
            !delegated &&
            frame.speak === false &&
            only('speak', 'keepPending') &&
            (frame.keepPending === undefined || frame.keepPending === true)
          )
            result = frame
          else throw Error()
        } else if (!frame.error && typeof frame.progress === 'string') progress(frame.progress)
        else result = frame
      }
      if (done) {
        if (!result) throw Error()
        return result
      }
    }
  } catch (error) {
    cancel()
    throw error
  } finally {
    window.clearTimeout(watchdog)
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

// Live owns the entire audio path. In parallel, Hayato receives captioned
// turns, consults staff and returns findings to the same call. Captions never
// authorize, mute, or truncate the audio.
export function createVoiceAdvisor(
  memory: ReturnType<typeof createVoiceMemory>,
  advisorId: string,
  signal: AbortSignal,
  send: (event: string) => boolean,
  status: (value: string | undefined) => void,
  duck: (lower: boolean) => void,
) {
  const active = () => !signal.aborted && memory.active()
  const headers = {
    'Content-Type': 'application/json',
    'X-Vivant': 'local',
    'X-Vivant-External': 'confirmed',
    'X-Vivant-Voice-Advisor': advisorId,
  }
  let transcript = ''
  let fragment = false
  let inputAt = -Infinity,
    lastSpeech = -Infinity,
    lastOutput = -Infinity,
    lastPlayback = -Infinity
  let turn = 0,
    prepared = 0
  let silence: number | undefined, restore: number | undefined
  let loud = false
  let running: Request | undefined
  let pending: Pending | undefined
  let checkIn: { text: string; at: number; start?: number; result?: Result } | undefined
  let notice: number | undefined
  let delivery = 0
  let latest = ''
  const sent = new Map<string, number>()
  let previous: { turn: number; generation: number; rejected: boolean; at: number } | undefined
  let delegation: string | null = null
  let startMs: number | undefined
  let lastDelegation: number | undefined

  function retire() {
    delivery++
    latest = ''
  }
  // Snapshot receipt when the next question is submitted. An ACK can arrive
  // while its captions are still coming in, and never proves audio playback.
  function takePrevious() {
    if (!previous) return
    const { turn, generation, rejected } = previous
    previous = undefined
    const unconfirmed = [...sent.values()].includes(generation)
    return { turn, delivery: rejected ? 'rejected' : unconfirmed ? 'sent' : 'accepted' }
  }
  function cancelPending() {
    window.clearTimeout(notice)
    if (pending) endQuietly(pending.request)
    pending?.request.controller.abort()
    pending = undefined
  }
  signal.addEventListener(
    'abort',
    () => {
      window.clearTimeout(silence)
      window.clearTimeout(restore)
      retire()
      running?.controller.abort()
      cancelPending()
      checkIn = undefined
      previous = undefined
      sent.clear()
      transcript = ''
    },
    { once: true },
  )

  // A service delegation is an optional correlation ID, never a trigger or
  // a decision about who to consult. Only associate it with the current turn.
  function delegate(id: unknown, offset: unknown) {
    if (
      !active() ||
      (!transcript && !pending) ||
      checkIn ||
      typeof id !== 'string' ||
      !id ||
      id.length > 256 ||
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      startMs === undefined ||
      offset < startMs ||
      (lastDelegation !== undefined && offset < lastDelegation)
    )
      return
    lastDelegation = offset
    delegation = id
    if (running) running.delegation = id
    else if (pending && !pending.hold && pending.request.turn === turn) pending.request.delegation = id
  }

  // Quiet context has its own acknowledgements. Neither it nor a progress
  // message proves that Live received the final answer.
  function quiet(request: Request, content: string) {
    if (!active()) return
    const event_id = crypto.randomUUID()
    if (
      send(
        JSON.stringify({
          type: 'session.thinking.append',
          event_id,
          delegation_id: request.delegation,
          content,
        }),
      )
    ) {
      sent.set(event_id, -1)
      if (sent.size > 48) sent.delete(sent.keys().next().value!)
    }
  }
  function endQuietly(request: Request) {
    if (request.checking) quiet(request, 'この発言の確認は終了。追加の回答なし。待つように案内しない。')
    request.checking = false
  }

  function inform(request: Request, text: string, kind: 'notice' | 'answer' | 'failure') {
    retire()
    if (kind !== 'notice')
      previous = { turn: request.turn, generation: delivery, rejected: false, at: performance.now() }
    if (kind === 'answer') latest = text
    for (const content of parts(text)) {
      const event_id = crypto.randomUUID()
      const event = {
        type: 'session.commentary.append',
        event_id,
        delegation_id: request.delegation,
        content,
      }
      if (!send(JSON.stringify(event))) {
        if (previous?.generation === delivery) previous.rejected = true
        if (kind === 'answer') status('音声に反映できませんでした。ハヤトの回答　' + text)
        return
      }
      sent.set(event_id, delivery)
      if (sent.size > 48) sent.delete(sent.keys().next().value!)
    }
  }
  function acknowledge(id: string, failed: boolean) {
    const generation = sent.get(id)
    if (generation === undefined) return false
    sent.delete(id)
    if (failed && previous?.generation === generation) previous.rejected = true
    if (failed && generation === delivery && latest && active()) {
      status('音声に反映できませんでした。ハヤトの回答　' + latest)
    }
    return true
  }
  function output(delta: string) {
    if (!meaningful(delta)) return
    lastOutput = performance.now()
  }
  function reportFailure(request: Request, issue?: string) {
    // Only a local, fixed message crosses into Live, never a provider error or a partial answer.
    const reason = issue && failureReasons.get(issue)
    status('検討を完了できませんでした' + (reason ? '（' + reason + '）' : ''))
    inform(request, failureMessage(issue), 'failure')
  }
  function deliver(request: Request, result: Result) {
    const { answer, label, speak, error } = result
    if (error) return reportFailure(request, result.issue)
    const message = typeof label === 'string' && label.trim() ? label : undefined
    if (speak === false || !answer) {
      endQuietly(request)
      return status(message)
    }
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 300 || answer.includes('\0'))
      return reportFailure(request, 'response')
    // A caption may be a backchannel or an earlier utterance. Show the actual
    // answer immediately without inserting it into captions or shared memory.
    const text = answer.trim()
    status((message ? message + '　' : '') + 'ハヤトの回答　' + text)
    inform(request, text, 'answer')
  }
  // Only a confirmed consultation warrants a spoken update. Either side's
  // audio can precede its captions, so recheck both when the timer fires.
  function scheduleNotice(request: Request) {
    window.clearTimeout(notice)
    if (request.notified || checkIn) return
    const remaining = () =>
      quietBeforeNotice - (performance.now() - Math.max(inputAt, lastSpeech, lastOutput, lastPlayback))
    notice = window.setTimeout(
      () => {
        if (checkIn || !active()) return
        if (running === request) {
          if (!request.checking || pending) return
        } else if (pending?.request !== request || pending.hold || pending.result) return
        if (remaining() > 0) return scheduleNotice(request)
        request.notified = true
        inform(request, '今調べてるから、ちょっと待ってね。', 'notice')
      },
      Math.max(0, remaining()),
    )
  }
  function releasePending() {
    window.clearTimeout(notice)
    if (running?.checking && !pending) return scheduleNotice(running)
    if (!pending || pending.hold || checkIn || !active()) return
    if (!pending.result) {
      status(pending.note)
      scheduleNotice(pending.request)
      return
    }
    const { request, result } = pending
    pending = undefined
    deliver(request, result)
  }
  function complete(request: Request, result: Result) {
    if (pending?.request === request) {
      pending.result = result
      releasePending()
      return
    }
    // A partial check-in can still turn into a correction. Hold a direct
    // answer until that utterance is settled, just like a consultation.
    if (checkIn) {
      checkIn.result = result
      return
    }
    running = undefined
    if (pending && result.keepPending === true && result.speak === false) {
      transcript = ''
      pending.hold = false
      releasePending()
      return
    }
    cancelPending()
    if (result.answer || result.error) transcript = ''
    deliver(request, result)
  }
  async function ask(query: string) {
    const request: Request = {
      controller: new AbortController(),
      turn: ++turn,
      requestId: crypto.randomUUID(),
      delegation,
    }
    running = request
    const own = () =>
      active() &&
      !request.controller.signal.aborted &&
      (running === request || pending?.request === request)
    status('ハヤトが検討中')
    try {
      const operation = AbortSignal.any([signal, request.controller.signal])
      const response = await fetch('/api/voice/advice', {
        method: 'POST',
        credentials: appCredentials(),
        redirect: 'error',
        cache: 'no-store',
        headers: { ...headers, Accept: 'application/x-ndjson', 'X-Vivant-Voice-Flow': 'turn-v1' },
        signal: operation,
        body: JSON.stringify({
          ...memory.scope,
          query,
          requestId: request.requestId,
          turn,
          pendingTurn: pending?.request.turn,
          previous: takePrevious(),
        }),
      })
      if (!own()) return
      const result = await readAdvice(
        response,
        operation,
        request,
        () => {
          if (!own() || pending) return
          request.checking = true
          quiet(request, 'この発言の確認を開始。結論はまだ届いていない。')
          scheduleNotice(request)
        },
        (note) => {
          if (!own() || running !== request || note.length > 60 || !note.trim()) return
          cancelPending()
          pending = { request, note, hold: false }
          running = undefined
          transcript = ''
          releasePending()
        },
      )
      if (own()) complete(request, result)
    } catch {
      if (own()) complete(request, { error: true })
    }
  }
  function submit() {
    if (!active()) return
    // Allow late syllables but never let a persistently loud room block work.
    const remaining = 990 - (performance.now() - lastSpeech)
    if (remaining > 0 && performance.now() - (checkIn?.at ?? inputAt) < 1600) {
      silence = window.setTimeout(submit, Math.min(remaining, 120))
      return
    }
    if (checkIn) {
      const probe = checkIn
      checkIn = undefined
      if (reaction(checkInText(probe.text)) || checkIns.includes(checkInText(probe.text))) {
        inputAt = probe.at
        if (probe.result && running) complete(running, probe.result)
        else releasePending()
        return
      }
      appendInput(probe.text, probe.start, probe.at)
    }
    const query = transcript.trim()
    fragment = !pending && unfinished(query)
    if (query && !fragment) void ask(query)
  }
  function input(delta: string, start?: number) {
    if (!active() || !delta) return
    if (!meaningful(delta)) {
      if (checkIn) checkIn.text = (checkIn.text + delta).slice(0, limits.voice.liveQuery)
      else if (transcript && !running) transcript = (transcript + delta).slice(-limits.voice.liveQuery)
      return
    }
    const now = performance.now()
    const text = (checkIn?.text ?? '') + delta
    const part = checkInText(text)
    // Captions for a spoken check-in can arrive just after the result.
    // Leave the reply and its receipt intact while Live starts speaking it.
    const justDelivered = previous && now - previous.at <= quietBeforeNotice
    if (
      prepared === turn &&
      part &&
      (((checkIn || running || pending || justDelivered) &&
        checkIns.some((phrase) => phrase.startsWith(part))) ||
        ((checkIn || running || pending || (previous && now - previous.at <= 60_000)) &&
          startsReaction(part)))
    ) {
      checkIn ??= { text: '', at: now, start }
      checkIn.text = text
      checkIn.at = now
      // A delegation created for the check-in does not own the original reply.
      startMs = undefined
      window.clearTimeout(notice)
    } else {
      appendInput(text, checkIn?.start ?? start, now)
      checkIn = undefined
    }
    window.clearTimeout(silence)
    silence = window.setTimeout(submit, 600)
  }
  function appendInput(delta: string, start: number | undefined, now: number) {
    // A completed social turn belongs in shared history, not at the front
    // of the next question. Keep fragments when the speaker merely paused.
    if (
      now - inputAt > 15000 ||
      (!fragment &&
        !running &&
        now - inputAt > 2200 &&
        (lastOutput >= inputAt - 1000 || now - inputAt > 4000))
    )
      transcript = ''
    if (prepared !== turn + 1 || (!transcript && fragment)) {
      lastDelegation = undefined
      prepared = turn + 1
      startMs = Number.isSafeInteger(start) ? start : undefined
      delegation = null
      retire()
      void fetch('/api/voice/prepare', {
        method: 'POST',
        headers,
        credentials: appCredentials(),
        redirect: 'error',
        cache: 'no-store',
        body: JSON.stringify({ ...memory.scope, turn: prepared }),
        signal,
      }).catch(() => {})
    }
    inputAt = now
    fragment = false
    if (pending) {
      pending.hold = true
      window.clearTimeout(notice)
    }
    if (running) {
      window.clearTimeout(notice)
      endQuietly(running)
      running.controller.abort()
      running = undefined
      status(undefined)
    }
    transcript = (transcript + delta).slice(-limits.voice.liveQuery).replace(/^[\uDC00-\uDFFF]/, '')
  }
  function mic(level: number, playing = false) {
    if (!active()) return
    if (playing) lastPlayback = performance.now()
    if (level < 0.055) {
      loud = false
      return
    }
    lastSpeech = performance.now()
    if (!loud && level >= 0.1 && lastSpeech - lastOutput < 1300) {
      duck(true)
      window.clearTimeout(restore)
      restore = window.setTimeout(() => duck(false), 450)
    }
    loud = true
  }
  return { input, output, mic, acknowledge, delegate }
}

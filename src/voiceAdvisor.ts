import { limits } from '../server/limits.ts'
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
type Request = { controller: AbortController; turn: number; delegation: string | null }
type Result = { answer?: string; label?: string; speak?: boolean; keepPending?: boolean; error?: boolean }
type Pending = { request: Request; hold: boolean; result?: Result }

// A long-running decision can outlive the first HTTP keepalive. Read the
// confirmed delegation as soon as it arrives, without waiting for the answer.
async function readAdvice(response: Response, signal: AbortSignal, progress: (text: string) => void) {
  if (response.headers.get('content-type')?.split(';')[0].trim() !== 'application/x-ndjson') {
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
  const decoder = new TextDecoder()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  let buffer = ''
  let result: Result | undefined
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop()!
      if (buffer.length > 16384) throw Error()
      for (const line of lines) {
        if (!line.trim()) continue
        if (line.length > 16384 || result) throw Error()
        const frame = JSON.parse(line)
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error()
        if (typeof frame.progress === 'string') progress(frame.progress)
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
  let inputAt = -Infinity,
    lastSpeech = -Infinity,
    lastOutput = -Infinity
  let turn = 0,
    prepared = 0
  let silence: number | undefined, restore: number | undefined, fallback: number | undefined
  let loud = false
  let running: Request | undefined
  let pending: Pending | undefined
  let delivery = 0
  let latest = ''
  const sent = new Map<string, number>()
  let delegation: string | null = null
  let startMs: number | undefined

  function retire() {
    window.clearTimeout(fallback)
    delivery++
    latest = ''
  }
  function cancelPending() {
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
      !transcript ||
      typeof id !== 'string' ||
      !id ||
      id.length > 256 ||
      typeof offset !== 'number' ||
      startMs === undefined ||
      offset < startMs
    )
      return
    delegation = id
    if (running) running.delegation = id
  }

  function inform(request: Request, text: string, progress = false) {
    retire()
    if (!progress) latest = text
    for (const content of parts(text)) {
      const event_id = crypto.randomUUID()
      const event = {
        type: 'session.commentary.append',
        event_id,
        delegation_id: request.delegation,
        content,
      }
      if (!send(JSON.stringify(event))) {
        if (!progress) status('音声に反映できませんでした。ハヤトの回答　' + text)
        return
      }
      sent.set(event_id, delivery)
      if (sent.size > 48) sent.delete(sent.keys().next().value!)
    }
    // Acknowledgement confirms receipt only. Surface the finding locally if
    // Live remains silent, without sending it again or forcing a second reply.
    if (!progress)
      fallback = window.setTimeout(() => {
        if (active() && latest) status('ハヤトの回答　' + latest)
      }, 5500)
  }
  function acknowledge(id: string, failed: boolean) {
    const generation = sent.get(id)
    if (generation === undefined) return false
    sent.delete(id)
    if (failed && generation === delivery && latest && active()) {
      window.clearTimeout(fallback)
      status('音声に反映できませんでした。ハヤトの回答　' + latest)
    }
    return true
  }
  function output(delta: string) {
    if (!meaningful(delta)) return
    lastOutput = performance.now()
    window.clearTimeout(fallback)
  }
  function deliver(request: Request, result: Result) {
    const { answer, label, speak, error } = result
    const message = typeof label === 'string' && label.trim() ? label : undefined
    if (error) return status('検討を完了できませんでした')
    if (speak === false || !answer) return status(message)
    if (typeof answer !== 'string' || !answer.trim() || answer.length > 300 || answer.includes('\0'))
      return status('ハヤトの回答を確認できませんでした')
    status(message ?? 'ハヤトが確認しました')
    inform(request, answer.trim())
  }
  function releasePending() {
    if (!pending || pending.hold || !pending.result || !active()) return
    const { request, result } = pending
    pending = undefined
    deliver(request, result)
  }
  async function ask(query: string) {
    const request: Request = { controller: new AbortController(), turn: ++turn, delegation }
    running = request
    const own = () => active() && !request.controller.signal.aborted
    status('ハヤトが検討中')
    try {
      const operation = AbortSignal.any([signal, request.controller.signal])
      const response = await fetch('/api/voice/advice', {
        method: 'POST',
        credentials: appCredentials(),
        redirect: 'error',
        cache: 'no-store',
        headers: { ...headers, Accept: 'application/x-ndjson' },
        signal: operation,
        body: JSON.stringify({
          ...memory.scope,
          query,
          requestId: crypto.randomUUID(),
          turn,
          pendingTurn: pending?.request.turn,
        }),
      })
      if (!own()) return
      if (!response.ok) throw Error()
      const result = await readAdvice(response, operation, (note) => {
        if (!own() || running !== request || note.length > 60 || !note.trim()) return
        cancelPending()
        pending = { request, hold: false }
        running = undefined
        transcript = ''
        status(note)
        inform(request, note, true)
      })
      if (!own()) return
      if (pending?.request === request) {
        pending.result = result
        releasePending()
        return
      }
      // While Hayato decides whether an interjection changes the task, hold
      // a completed result. A correction must never revive the previous one.
      if (pending && result.keepPending === true && result.speak === false) {
        transcript = ''
        pending.hold = false
        status('専門担当に確認中')
        releasePending()
        return
      }
      cancelPending()
      if (result.answer) transcript = ''
      deliver(request, result)
    } catch {
      if (!own()) return
      if (pending?.request === request) {
        pending.result = { error: true }
        releasePending()
      } else {
        cancelPending()
        transcript = ''
        status('検討を完了できませんでした')
      }
    } finally {
      if (running === request) running = undefined
    }
  }
  function submit() {
    if (!active() || !transcript.trim()) return
    // Allow late syllables but never let a persistently loud room block work.
    const remaining = 990 - (performance.now() - lastSpeech)
    if (remaining > 0 && performance.now() - inputAt < 1600) {
      silence = window.setTimeout(submit, Math.min(remaining, 120))
      return
    }
    void ask(transcript.trim())
  }
  function input(delta: string, start?: number) {
    if (!active() || !delta) return
    if (!meaningful(delta)) {
      if (transcript && !running) transcript = (transcript + delta).slice(-limits.voice.liveQuery)
      return
    }
    const now = performance.now()
    // A completed social turn belongs in shared history, not at the front
    // of the next question. Keep fragments when the speaker merely paused.
    if (
      now - inputAt > 15000 ||
      (!running && now - inputAt > 2200 && (lastOutput >= inputAt - 1000 || now - inputAt > 4000))
    )
      transcript = ''
    if (prepared !== turn + 1) {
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
    if (pending) pending.hold = true
    if (running) {
      running.controller.abort()
      running = undefined
      status(undefined)
    }
    transcript = (transcript + delta).slice(-limits.voice.liveQuery).replace(/^[\uDC00-\uDFFF]/, '')
    window.clearTimeout(silence)
    silence = window.setTimeout(submit, 600)
  }
  function mic(level: number) {
    if (!active()) return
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

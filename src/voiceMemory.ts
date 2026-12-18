import { limits } from '../server/limits.ts'
import type { MemoryEntry, MemoryRef } from '../server/memoryTypes.ts'
import { appCredentials, isContainerApp } from './appRequest.ts'

export type VoiceMemoryState = { pending: number; error: string; version: number }
export type VoiceMemoryOptions = MemoryRef & { onChange: (state: VoiceMemoryState) => void }

type Entry = Pick<MemoryEntry, 'index' | 'role' | 'text'>
const batchSize = 8
const retryDelays = [1000, 3000]

// This queue is scoped to one microphone call. No audio, credentials, or browser storage.
export function createVoiceMemory({ model, target, epoch, onChange }: VoiceMemoryOptions) {
  const scope = { model, target, epoch }
  const session = crypto.randomUUID()
  const queue: Entry[] = []
  let nextIndex = 0
  let sealedThrough = -1
  let version = 0
  let error = ''
  let ending = false
  let done = false
  let retries = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let sending = false

  function report() {
    // An empty final request is still work until the server acknowledges it.
    const pending = queue.length || (ending && !done ? 1 : 0)
    onChange({ pending, error, version })
  }

  function schedule(delay: number) {
    timer = setTimeout(() => void flush(), delay)
  }

  async function flush() {
    clearTimeout(timer)
    timer = undefined
    const request = ++generation
    sending = true
    const entries = queue.slice(0, batchSize)
    const final = ending && entries.length === queue.length
    // Never extend a previously submitted entry, even if its acknowledgement was lost.
    sealedThrough = entries.at(-1)?.index ?? sealedThrough
    const body = JSON.stringify({ action: 'append', ...scope, session, entries, final })
    let status = 0
    let acknowledged = false
    try {
      const response = await fetch('/api/memory', {
        method: 'POST',
        credentials: appCredentials(),
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Vivant': 'local',
          'X-Vivant-External': 'confirmed',
        },
        keepalive: ending,
        signal: AbortSignal.timeout(isContainerApp() ? 30_000 : 10_000),
        body,
      })
      status = response.status
      acknowledged = response.ok && (await response.json()).ok === true
    } catch {
      // An interrupted write can still have committed. Retry using the same session and indexes.
    }
    if (request !== generation) return
    sending = false
    if (acknowledged) {
      queue.splice(0, entries.length)
      version++
      retries = 0
      error = ''
      done = final
      report()
      if (queue.length) void flush()
      return
    }
    if (status === 409) {
      // The conversation was cleared. Old text must never cross the new epoch.
      queue.length = 0
      done = true
      error = '会話の記憶がリセットされたため、この通話の保存を終了しました。'
    } else {
      const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429
      if (!permanent && retries < retryDelays.length) {
        error = '会話の保存を再試行しています。'
        schedule(retryDelays[retries++])
      } else {
        error = '会話を保存できませんでした。この画面で再試行してください。'
      }
    }
    report()
  }

  function append(role: Entry['role'], delta: string) {
    if (done || ending || !delta) return
    const before = queue.length
    let tail = queue.at(-1)
    for (const character of delta) {
      if (
        !tail ||
        tail.index <= sealedThrough ||
        tail.role !== role ||
        tail.text.length + character.length > limits.voice.chunk
      ) {
        tail = { index: nextIndex++, role, text: '' }
        queue.push(tail)
      }
      tail.text += character
    }
    if (before !== queue.length) report()
    if (!sending && !error && timer === undefined) schedule(1500)
  }

  function finish() {
    if (ending || done) return
    ending = true
    if (!nextIndex) return
    // Do not wait for an in-flight request during pagehide. The server deduplicates by session/index.
    if (!queue.length) report()
    void flush()
  }

  function retry() {
    if (done || sending || !error) return
    retries = 0
    error = ''
    report()
    void flush()
  }

  return { scope, append, finish, retry, active: () => !ending && !done }
}

const encoder = new TextEncoder()

export function thinkingEvent(content: string) {
  // Discard oversized snapshots as a whole. Clipping could change a label or a count.
  if (typeof content !== 'string' || content.length > 450 || !content.trim() || content.includes('\0'))
    return null
  const event = JSON.stringify({ type: 'session.thinking.append', delegation_id: null, content })
  return encoder.encode(event).length <= 450 ? event : null
}

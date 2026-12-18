import { limits } from './limits.ts'
import { isDeepStrictEqual } from 'node:util'
import WebSocket from 'ws'
import type { SessionLease } from './hostedSessions.ts'

const failure = () => Error('本部のセッションを再開できません。')
function check(value: unknown): asserts value {
  if (!value) throw failure()
}

function encode(value: unknown) {
  const data = JSON.stringify(value)
  check(Buffer.byteLength(data) < limits.messageBytes)
  return data
}

// A single alternating conversation with a single SDK task. Keep only the
// latest unacknowledged pair in memory. Reconnecting must never invoke an API
// callback a second time, even if a reply was lost in transit.
// https://learn.microsoft.com/azure/foundry/agents/how-to/build-voice-agent#maximum-connection-duration
export function hostedChannel<T extends { type: string }>(lease: SessionLease, owner: AbortSignal) {
  const shutdown = new AbortController()
  const lifetime = lease.lifetime ? AbortSignal.any([owner, lease.lifetime]) : owner
  lifetime.throwIfAborted()
  const resume = crypto.randomUUID()
  let generation = 0,
    attempts = 0,
    seq = 0
  let init: object | undefined
  let latest: T | undefined, reply: string | undefined
  let socket: WebSocket | undefined
  let retry: NodeJS.Timeout | undefined,
    attached = false
  let waiter: { resolve: (value: T) => void; reject: (e: Error) => void } | undefined
  let buffered: T | undefined
  const signal = shutdown.signal

  function stop() {
    if (signal.aborted) return
    lifetime.removeEventListener('abort', stop)
    clearTimeout(retry)
    shutdown.abort()
    waiter?.reject(failure())
    waiter = undefined
    if (socket?.readyState === WebSocket.OPEN) {
      // Intermediaries can translate a rotation into a normal close. Only
      // this message positively acknowledges release of the worker.
      socket.send(encode({ type: 'release', resume }))
      socket.close(1000)
    } else if (socket?.readyState === WebSocket.CONNECTING) socket.terminate()
    socket = undefined
    latest = buffered = reply = undefined
  }
  lifetime.addEventListener('abort', stop, { once: true })

  function reconnect() {
    if (signal.aborted || latest?.type === 'result') return
    // Only connection establishment is retried. New sequence numbers reset
    // the budget, so sustained progress has no wall-clock limit.
    const delay = [200, 800, 2000][attempts++]
    if (delay === undefined) return stop()
    retry = setTimeout(() => void connect(), delay)
  }
  async function connect() {
    try {
      const bearer = generation && lease.refresh ? await lease.refresh(signal) : lease.bearer
      if (signal.aborted) return
      const hello = encode({ ...init, resume, generation: ++generation, seen: seq })
      const ws = new WebSocket(lease.url, {
        ...(bearer && { headers: { Authorization: 'Bearer ' + bearer } }),
        maxPayload: limits.messageBytes,
        handshakeTimeout: 30_000,
        followRedirects: false,
        perMessageDeflate: false,
      })
      socket = ws
      attached = false
      let heartbeat: NodeJS.Timeout | undefined
      let awaitingPong = false
      ws.on('pong', () => {
        // A long consultation can outlive several complete sockets while
        // waiting on the very same callback. Count consecutive failures only.
        if (attached && awaitingPong) attempts = 0
        awaitingPong = false
      })
      ws.once('open', () => {
        if (signal.aborted) return
        ws.send(hello)
        // Some versions of the Python host do not emit pings by default.
        // Probe the transport only. Model latency is unrelated to pong.
        heartbeat = setInterval(() => {
          if (ws.readyState !== WebSocket.OPEN) return
          if (awaitingPong) return ws.terminate()
          awaitingPong = true
          ws.ping()
        }, 30_000)
        heartbeat.unref()
      })
      // 'close' follows an error. Do not schedule two reconnects or forward
      // provider exception text. Identity and version errors fail closed.
      ws.on('error', () => {})
      ws.once('unexpected-response', (_request, response) => {
        response.destroy()
        if (![502, 503, 504].includes(response.statusCode ?? 0)) stop()
        else ws.terminate()
      })
      ws.once('close', (code) => {
        clearInterval(heartbeat)
        if (ws !== socket || signal.aborted) return
        attached = false
        socket = undefined
        if (latest?.type === 'result') return
        if (![1000, 1001, 1005, 1006, 1012, 1013, 1014].includes(code)) return stop()
        reconnect()
      })
      ws.on('message', (raw, binary) => {
        if (signal.aborted || ws !== socket) return
        try {
          check(!binary && Buffer.isBuffer(raw))
          const { seq: number, ...frame } = JSON.parse(raw.toString())
          check(typeof frame.type === 'string' && latest?.type !== 'result')
          if (!attached && latest && number === seq) {
            // The worker never got the reply, or it is still being computed.
            check(isDeepStrictEqual(frame, latest))
            attached = true
            if (reply) ws.send(reply)
            return
          }
          check(number === seq + 1 && (!latest || reply) && !buffered)
          attached = true
          attempts = 0
          seq = number
          latest = frame
          reply = undefined
          if (waiter) {
            waiter.resolve(frame)
            waiter = undefined
          } else buffered = frame
        } catch {
          stop()
        }
      })
    } catch {
      stop()
    }
  }
  function send(frame: object) {
    signal.throwIfAborted()
    if (!init) {
      init = frame
      void connect()
      return
    }
    check(latest && latest.type !== 'result' && !reply && !buffered)
    reply = encode({ ...frame, seq })
    if (attached && socket?.readyState === WebSocket.OPEN) socket.send(reply)
  }
  async function receive(): Promise<T> {
    signal.throwIfAborted()
    check(!waiter)
    if (buffered) {
      const frame = buffered
      buffered = undefined
      return frame
    }
    return new Promise<T>((resolve, reject) => {
      waiter = { resolve, reject }
    })
  }
  return { send, receive, stop, disconnected: signal }
}

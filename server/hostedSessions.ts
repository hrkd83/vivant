import { setTimeout as wait } from 'node:timers/promises'
import { foundryResource, managedToken } from './azure.ts'
import type { Database } from './ledger.ts'

// One lease is one unit of work, never a chat thread or an employee. A cancelled
// owner cannot cancel cleanup, and simultaneous runs cannot stop each other.
export type SessionTarget = { endpoint: string; name: string; version: string }
export type SessionJournal = {
  pending(): Promise<string[]>
  reserve(id: string): Promise<void>
  release(id: string): Promise<void>
}
export function sessionJournal(db: Database, target: SessionTarget): SessionJournal {
  const params = [target.endpoint, target.name]
  return {
    async pending() {
      return db.transaction(async (q) => {
        const { rows } = await q<{ id: string }>(
          'SELECT id FROM vivant_hosted_sessions WHERE endpoint=$1 AND agent_name=$2',
          params,
        )
        return rows.map((row) => row.id)
      })
    },
    async reserve(id) {
      await db.transaction((q) =>
        q('INSERT INTO vivant_hosted_sessions (endpoint, agent_name, id) VALUES ($1,$2,$3)', [
          ...params,
          id,
        ]),
      )
    },
    async release(id) {
      await db.transaction((q) =>
        q('DELETE FROM vivant_hosted_sessions WHERE endpoint=$1 AND agent_name=$2 AND id=$3', [
          ...params,
          id,
        ]),
      )
    },
  }
}

export type SessionLease = {
  session: string
  url: string
  bearer?: string
  lifetime?: AbortSignal
  // Reauthorize a new socket against the same session, not a new allocation.
  refresh?: (signal: AbortSignal) => Promise<string>
}
export type SessionManager = {
  cleanup?(): { pending: number; confirmed: number }
  recover(): Promise<void>
  use<T>(signal: AbortSignal, invoke: (lease: SessionLease) => Promise<T>): Promise<T>
  close(): Promise<void>
}
export const localSessions: SessionManager = {
  async recover() {},
  async close() {},
  async use(signal, invoke) {
    signal.throwIfAborted()
    const session = crypto.randomUUID()
    return invoke({ session, url: 'ws://hayato:8088/invocations_ws?agent_session_id=' + session })
  },
}

// GET session metadata does not wake a stopped sandbox. Never use the files or
// invocation endpoints to check cleanup, and never replay an uncertain invocation.
export function hostedSessions(
  target: SessionTarget,
  journal: SessionJournal,
  authorize: (signal: AbortSignal) => Promise<void>,
  request: typeof fetch = fetch,
  credential = (signal: AbortSignal) => managedToken(foundryResource, signal),
  pause: (ms: number) => Promise<void> = wait,
): SessionManager {
  const base = target.endpoint + '/agents/' + target.name + '/endpoint'
  const query = '?api-version=v1'
  const sessions = base + '/sessions'
  const stopping = new Set<Promise<void>>()
  const shutdown = new AbortController()
  const running = new Set<Promise<void>>()
  const unconfirmed = new Set<string>()
  let confirmed = 0
  const error = () => Error('Hosted Agentのセッションを開始できません。')
  const statusOf = (data: { status?: string }) => data.status?.toLowerCase()
  const terminal = ['stopped', 'suspended', 'deleted', 'terminated']
  async function call(path: string, signal: AbortSignal, method: 'GET' | 'POST', body?: object) {
    const token = await credential(signal)
    const response = await request(sessions + path + query, {
      method,
      signal,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    const data = response.ok && text.trim() ? JSON.parse(text) : {}
    return { response, data }
  }
  async function stop(session: string, recovery = false) {
    // Keep the row until a successful stop. A crash between reserve and receive
    // is recoverable even if Foundry never returned the create response.
    const path = '/' + session
    const signal = AbortSignal.timeout(12500)
    let accepted = false
    for (let attempt = 0; attempt < 4 && !signal.aborted; attempt++) {
      try {
        if (attempt) await pause([0, 350, 1000, 2200][attempt])
        const { response, data } = await call(
          accepted ? path : path + ':stop',
          AbortSignal.any([signal, AbortSignal.timeout(3000)]),
          accepted ? 'GET' : 'POST',
        )
        if (response.status === 404 && (recovery || attempt >= 2)) {
          await journal.release(session)
          unconfirmed.delete(session)
          return
        }
        if (response.ok) {
          if (data.agent_session_id && data.agent_session_id !== session) break
          const status = statusOf(data)
          if (terminal.includes(status ?? '') || (!accepted && response.status !== 202 && !status)) {
            await journal.release(session)
            unconfirmed.delete(session)
            confirmed++
            return
          }
          accepted = response.status === 202 || status === 'stopping' || status === 'suspending'
        } else if ([401, 403, 400].includes(response.status)) break
      } catch {
        /* independent, bounded retries for the idempotent stop only */
      }
    }
    console.warn('Hosted Agentの停止を確認できません。台帳から再照合します。', target.name, session)
  }
  function queueStop(session: string, recovery = false) {
    unconfirmed.add(session)
    const task = stop(session, recovery).finally(() => stopping.delete(task))
    stopping.add(task)
    return task
  }
  return {
    cleanup: () => ({ pending: unconfirmed.size, confirmed }),
    async recover() {
      // The ledger has acquired the single-instance lock before recovery runs.
      const pending = await journal.pending()
      for (const id of pending) unconfirmed.add(id)
      // The snapshot predates all new runs. Don't hold startup probes behind a
      // slow Foundry response, or sweep live sessions on a later timer.
      async function drain() {
        for (let i = 0; i < pending.length; i += 4)
          await Promise.all(pending.slice(i, i + 4).map((s) => queueStop(s, true)))
      }
      if (pending.length) {
        const task = drain().finally(() => stopping.delete(task))
        stopping.add(task)
      }
    },
    async use(owner, invoke) {
      const signal = AbortSignal.any([owner, shutdown.signal])
      signal.throwIfAborted()
      const session = crypto.randomUUID()
      let drained!: () => void
      const completed = new Promise<void>((resolve) => {
        drained = resolve
      })
      running.add(completed)
      let mustStop = false
      let cancel: (() => void) | undefined
      try {
        await authorize(signal)
        signal.throwIfAborted()
        await journal.reserve(session)
        if (signal.aborted) {
          await journal.release(session)
          signal.throwIfAborted()
        }
        mustStop = true
        const start = AbortSignal.any([signal, AbortSignal.timeout(65000)])
        const { response, data } = await call('', start, 'POST', {
          agent_session_id: session,
          version_indicator: { type: 'version_ref', agent_version: target.version },
        })
        if ([400, 401, 403, 404, 409, 429].includes(response.status)) {
          // A creation conflict might belong to another caller. Never issue
          // stop for a session that the service explicitly did not allocate.
          mustStop = false
          await journal.release(session)
          throw error()
        }
        if (!response.ok || data.agent_session_id !== session) throw error()
        let status = statusOf(data)
        for (let i = 0; status !== 'active'; i++) {
          if (i >= 60 || terminal.includes(status ?? '') || status === 'failed') throw error()
          start.throwIfAborted()
          await pause(Math.min(250 + i * 150, 1200))
          const next = await call('/' + session, start, 'GET')
          if (!next.response.ok || next.data.agent_session_id !== session) throw error()
          status = statusOf(next.data)
        }
        signal.throwIfAborted()
        const bearer = await credential(signal)
        signal.throwIfAborted()
        // A stalled handler may never resolve after a lost socket. An explicit
        // abort or API shutdown must still reach :stop, even in that case.
        const cancelled = new Promise<never>((_, reject) => {
          cancel = () => reject(signal.reason)
          signal.addEventListener('abort', cancel, { once: true })
        })
        const result = invoke({
          session,
          url:
            base.replace('https://', 'wss://') +
            '/protocols/invocations_ws' +
            query +
            '&agent_session_id=' +
            session,
          bearer,
          lifetime: signal,
          async refresh(next) {
            await authorize(next)
            return credential(next)
          },
        })
        return await Promise.race([result, cancelled])
      } finally {
        // Dispatch immediately. Do not delay playback while awaiting an async
        // stop, but drain the acknowledgements before closing the database.
        if (cancel) signal.removeEventListener('abort', cancel)
        if (mustStop) void queueStop(session)
        running.delete(completed)
        drained()
      }
    },
    async close() {
      shutdown.abort()
      await Promise.allSettled([...running])
      await Promise.allSettled([...stopping])
    },
  }
}

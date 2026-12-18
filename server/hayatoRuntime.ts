import { limits } from './limits.ts'
import { createHash } from 'node:crypto'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import { sameBinding, type EmployeeBinding } from './agentTypes.ts'
import { spawnAgent } from './agentProcess.ts'
import { hayatoInstructions } from './hayato.ts'
import type { Context } from './advisorRoute.ts'
import type { Dashboard } from './schema.ts'

type Status = NonNullable<Dashboard['hayato']>
type History = NonNullable<Context['記憶']>['直近の発言']
export type Scope = { scope: string; epoch: number }
export type Order =
  | {
      mode: 'text' | 'voice'
      question: string
      history: History
      decide(question: string, history: History, signal: AbortSignal): Promise<string[]>
      consult(signal: AbortSignal): Promise<unknown>
      answer(signal: AbortSignal): Promise<string>
    }
  | { mode: 'connect'; recall(signal: AbortSignal): Promise<{ context: string; facts?: string }> }
  | { mode: 'handoff'; question: string; extract(input: string, signal: AbortSignal): Promise<string> }

type Pending = {
  scope: string
  session?: string
  busy: boolean
  step(name: string, value: unknown): Promise<unknown>
  finish(session: string, value: string): void
  fail(error: unknown): void
}

export const scopeKey = ({ scope, epoch }: Scope) =>
  createHash('sha256')
    .update(JSON.stringify([scope, epoch]))
    .digest('hex')
const unavailable = () => Error('ハヤトの実行環境を確認してください。')
function latch<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
function check(ok: unknown): asserts ok {
  if (!ok) throw unavailable()
}

// Identical authorization and exact callback order for local pipes and Foundry.
export function prepareTurn(order: Order, signal: AbortSignal, authorized: () => Promise<void>) {
  const question = order.mode === 'connect' ? '通話を準備' : order.question
  const history = 'history' in order ? order.history : []
  let next = order.mode === 'connect' ? 'recall' : order.mode === 'handoff' ? 'handoff' : 'decide'
  let toolResult: unknown = null
  let answer: string | undefined
  async function step(name: string, value: unknown) {
    check(name === next)
    next = 'done'
    await authorized()
    if (order.mode === 'connect') {
      const data = await order.recall(signal)
      answer = JSON.stringify(data)
      return data
    }
    if (order.mode === 'handoff') {
      check(value === question)
      return (answer = await order.extract(question, signal))
    }
    if (name === 'decide') {
      check(isDeepStrictEqual(value, { question, history }))
      const roles = await order.decide(question, history, signal)
      next = roles.length ? 'consult' : 'answer'
      return roles
    }
    if (name === 'consult') {
      next = 'answer'
      return (toolResult = await order.consult(signal))
    }
    check(name === 'answer' && isDeepStrictEqual(value, toolResult))
    return (answer = await order.answer(signal))
  }
  function verify(value: string) {
    check(next === 'done' && answer !== undefined)
    if (order.mode === 'connect') check(isDeepStrictEqual(JSON.parse(value), JSON.parse(answer)))
    else check(value === answer)
  }
  return { question, history, step, verify }
}

// A single resident per local installation. Never share IPC or model callbacks across ledgers.
export function createHayato(
  resolve: () => Promise<EmployeeBinding>,
  valid: (ref: Scope) => Promise<boolean>,
) {
  let status: Status | undefined
  let current: ReturnType<typeof launch> | undefined
  let starting: Promise<void> | undefined
  let closed = false

  function launch({ employeeId, agent }: EmployeeBinding) {
    const child = spawnAgent('liaison.py')
    const jobs = new Map<string, Pending>()
    const forgotten = new Map<string, () => void>()
    const exited = new Promise<void>((done) => child.once('close', () => done()))
    const ready = latch<void>()
    const view: Status = {
      id: crypto.randomUUID(),
      employeeId,
      agent: { ...agent },
      name: 'Microsoft Agent Framework',
      state: 'offline',
      sessions: 0,
      runs: 0,
    }
    status = view
    let stopped = false
    const timer = setTimeout(stop, 15000)
    function stop() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      ready.reject(unavailable())
      for (const job of jobs.values()) job.fail(unavailable())
      for (const done of forgotten.values()) done()
      forgotten.clear()
      view.state = 'offline'
      view.sessions = 0
      delete view.pid
      if (child.pid && child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    }
    function send(frame: object) {
      const line = JSON.stringify(frame) + '\n'
      check(!stopped && child.stdin.writable && Buffer.byteLength(line) <= limits.messageBytes)
      child.stdin.write(line)
    }
    child.once('error', stop)
    child.once('close', stop)
    child.stdin.on('error', stop)
    child.stdout.on('error', stop)
    const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
    stream.on('error', stop)
    stream.on('line', (line) => {
      if (stopped) return
      try {
        check(Buffer.byteLength(line) < limits.messageBytes)
        const event = JSON.parse(line)
        if (event.type === 'ready') {
          check(
            !view.pid &&
              child.pid &&
              event.pid === child.pid &&
              event.employee === employeeId &&
              isDeepStrictEqual(event.agent, agent),
          )
          check(/^\d+\.\d+\.\d+$/.test(event.version))
          clearTimeout(timer)
          Object.assign(view, { pid: event.pid, version: event.version, state: 'ready' })
          return ready.resolve()
        }
        const id = event.id
        check(view.pid && typeof id === 'string')
        if (event.type === 'started' || event.type === 'forgotten') {
          check(Number.isSafeInteger(event.count) && event.count >= 0)
          view.sessions = event.count
          if (event.type === 'forgotten') {
            forgotten.get(id)?.()
            forgotten.delete(id)
            return
          }
        }
        const job = jobs.get(id)
        if (!job) return // cancelled while a callback was in flight
        if (event.type === 'started') {
          check(!job.session && /^[a-f\d-]{36}$/.test(event.session))
          job.session = event.session
          view.runs++
          return
        }
        check(job.session && !job.busy)
        if (event.type === 'failed') return job.fail(unavailable())
        if (event.type === 'result') {
          check(event.session === job.session && typeof event.value === 'string')
          return job.finish(job.session, event.value)
        }
        check(event.type === 'step')
        job.busy = true
        void job
          .step(event.step, event.value)
          .then((value) => {
            if (!jobs.has(id)) return
            job.busy = false
            send({ type: 'reply', id, value })
          })
          .catch(job.fail)
      } catch {
        stop()
      }
    })
    send({ type: 'init', employee: employeeId, agent, instructions: hayatoInstructions })

    async function run(ref: Scope | undefined, order: Order, owner: AbortSignal) {
      const id = crypto.randomUUID()
      const scope = ref ? scopeKey(ref) : id
      const control = new AbortController()
      const signal = AbortSignal.any([owner, control.signal])
      const deferred = latch<{ session: string; value: string }>()
      async function authorized() {
        signal.throwIfAborted()
        check(!stopped && sameBinding(view, await resolve()) && (!ref || (await valid(ref))))
        signal.throwIfAborted()
      }
      const { question, history, step, verify } = prepareTurn(order, signal, authorized)
      const cancel = () => fail(signal.reason)
      function remove() {
        jobs.delete(id)
        signal.removeEventListener('abort', cancel)
        view.state = jobs.size ? 'working' : 'ready'
      }
      function fail(error: unknown) {
        if (!jobs.has(id)) return
        remove()
        control.abort()
        deferred.reject(error)
        if (!stopped) send({ type: 'cancel', id })
      }
      function finish(session: string, value: string) {
        verify(value)
        remove()
        deferred.resolve({ session, value })
      }
      await authorized()
      check(jobs.size < 32)
      jobs.set(id, { scope, busy: false, step, finish, fail })
      signal.addEventListener('abort', cancel, { once: true })
      view.state = 'working'
      try {
        send({ type: 'run', id, scope, mode: order.mode, question, history, keep: !!ref })
      } catch (error) {
        fail(error)
      }
      const result = await deferred.promise
      await authorized()
      return result
    }

    async function forget(ref: Scope) {
      const id = scopeKey(ref)
      if (stopped || !view.pid) return
      for (const job of jobs.values()) if (job.scope === id) job.fail(unavailable())
      const timer = setTimeout(stop, 3000)
      try {
        await new Promise<void>((done) => {
          const previous = forgotten.get(id)
          forgotten.set(id, () => {
            previous?.()
            done()
          })
          send({ type: 'forget', id })
        })
      } finally {
        clearTimeout(timer)
      }
    }
    return {
      ready: ready.promise,
      run,
      forget,
      stopped: () => stopped,
      close: async () => {
        stop()
        await exited
      },
    }
  }

  async function start() {
    check(!closed)
    if (current && !current.stopped()) return current.ready
    if (!starting)
      starting = resolve()
        .then(async (binding) => {
          check(!closed)
          current = launch(binding)
          await current.ready
        })
        .finally(() => {
          starting = undefined
        })
    await starting
  }
  return {
    start,
    status: () => status && structuredClone(status),
    async run(ref: Scope | undefined, order: Order, signal: AbortSignal) {
      signal.throwIfAborted()
      await start()
      return current!.run(ref, order, signal)
    },
    async forget(ref: Scope) {
      await current?.forget(ref)
    },
    async close() {
      closed = true
      await current?.close()
    },
  }
}

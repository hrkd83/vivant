import { limits } from './limits.ts'
import { isDeepStrictEqual } from 'node:util'
import { hostedChannel } from './hostedChannel.ts'
import type { SpecialistRuntime } from './hostedHayato.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { AgentView, TurnAction, TurnInput } from './agentTypes.ts'

const environment = new URL('../.tools/maf/', import.meta.url)
const python = fileURLToPath(
  new URL(process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python', environment),
)

type Frame =
  | {
      type: 'ready'
      agent?: AgentView['agent']
      agentId: string
      version: string
      sessionId: string
      pid: number
    }
  | { type: 'turn'; ticket: number; input: Omit<TurnInput, 'task'>; tools: string[] }
  | { type: 'result'; value: unknown; tools: string[] }
type HostedFrame = Frame | { type: 'step_result'; value: unknown; tools: string[] }

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('実行プロセスとの通信を確認してください。')
}

// No network listener or shared session store. Each process gets exactly
// one pair of private pipes. Do not inherit credentials or Python settings.
export function spawnAgent(script: 'runtime.py' | 'liaison.py') {
  if (process.env.VIVANT_RUNTIME === 'azure')
    throw Error('Azure では登録・照合済みの Hosted Agent が必要です。')
  const entry = fileURLToPath(new URL('../agents/' + script, import.meta.url))
  return spawn(python, ['-I', '-B', '-X', 'utf8', '-u', entry, String(limits.messageBytes)], {
    cwd: environment,
    env: {},
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
}

function pipeChannel() {
  const child = spawnAgent('runtime.py')
  const died = new AbortController()
  const disconnect = () => died.abort()
  child.on('error', disconnect)
  child.stdin.on('error', disconnect)
  child.stdout.on('error', disconnect)
  const exit = new Promise<void>((resolve) =>
    child.once('close', () => {
      disconnect()
      resolve()
    }),
  )
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity })
  stream.on('error', disconnect)
  const messages = stream[Symbol.asyncIterator]()
  function send(frame: object) {
    check(!died.signal.aborted && child.stdin.writable)
    const body = JSON.stringify(frame) + '\n'
    check(Buffer.byteLength(body) <= limits.messageBytes)
    child.stdin.write(body)
  }
  async function receive(): Promise<Frame> {
    const { value, done } = await messages.next()
    check(!done && value && Buffer.byteLength(value) < limits.messageBytes)
    const event = JSON.parse(value)
    check(event && ['ready', 'turn', 'result'].includes(event.type))
    return event
  }
  async function stop() {
    child.stdin.end()
    // A process may be in the middle of a tool call or its startup imports.
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    const timer = setTimeout(() => {
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, 1500)
    timer.unref()
    await exit
    clearTimeout(timer)
  }
  return {
    send,
    receive,
    stop,
    disconnected: died.signal,
    connected: Promise.resolve(),
    valid: (info: Extract<Frame, { type: 'ready' }>) => info.pid === child.pid,
  }
}

// One Foundry session per employee invocation, independent of the number of
// sockets. Only terminal failure or an explicit release ends the session.
function specialistChannel(remote: SpecialistRuntime) {
  const died = new AbortController()
  const { signal } = died
  let notify!: () => void
  const connected = new Promise<void>((resolve) => {
    notify = resolve
  })
  let channel: ReturnType<typeof hostedChannel<HostedFrame>> | undefined
  let more = false
  let session: string | undefined
  const disconnect = () => died.abort()
  const run = remote.manager
    .use(signal, async (lease) => {
      session = lease.session
      const connection = hostedChannel<HostedFrame>(lease, signal)
      channel = connection
      const closed = new Promise<void>((resolve) => {
        connection.disconnected.addEventListener(
          'abort',
          () => {
            disconnect()
            resolve()
          },
          { once: true },
        )
      })
      notify()
      await closed
    })
    .catch(() => {
      disconnect()
      notify()
    })
  function send(frame: Record<string, unknown>) {
    check(channel && !signal.aborted)
    if (frame.type === 'task') more = frame.more === true
    if (frame.type !== 'init') return channel.send(frame)
    const posting = remote.worker
    const worker = posting && { kind: posting.kind, scope: posting.scope, role: posting.role }
    channel.send({ ...frame, session, version: remote.version, worker })
  }
  async function receive(): Promise<Frame> {
    check(channel && !signal.aborted)
    const frame = await channel.receive()
    // Only the final result ends the channel. Intermediate results can be
    // replayed safely if a socket rotates while the employee is waiting.
    if (frame.type === 'step_result') {
      check(more)
      return { ...frame, type: 'result' }
    }
    check(frame.type === 'ready' || frame.type === 'turn' || (frame.type === 'result' && !more))
    return frame
  }
  return {
    send,
    receive,
    disconnected: signal,
    connected,
    valid: (info: Extract<Frame, { type: 'ready' }>) =>
      info.sessionId === session && Number.isSafeInteger(info.pid) && info.pid > 0,
    async stop() {
      disconnect()
      await run
    },
  }
}

export function startProcess(
  view: AgentView,
  maximum: number,
  requireDraft: boolean,
  remote?: SpecialistRuntime,
) {
  let ticket = 0
  const channel = remote ? specialistChannel(remote) : pipeChannel()
  const { send, receive, stop, disconnected } = channel
  async function start(task: TurnInput['task'], more: boolean, authorize: () => Promise<void>) {
    if (!view.runtime) {
      await channel.connected
      const id = view.employeeId ?? view.id
      send({
        type: 'init',
        id,
        agent: view.agent,
        name: view.name,
        role: remote?.worker?.role ?? view.role,
        maximum,
        requireDraft,
      })
      const info = await receive()
      check(
        info.type === 'ready' &&
          channel.valid(info) &&
          info.agentId === id &&
          isDeepStrictEqual(info.agent, view.agent) &&
          /^\d+\.\d+\.\d+$/.test(info.version) &&
          /^[a-f\d-]{36}$/.test(info.sessionId),
      )
      // A cold start can outlive the assignment that requested it.
      if (remote) await authorize()
      view.runtime = {
        name: 'Microsoft Agent Framework',
        version: info.version,
        sessionId: info.sessionId,
        pid: info.pid,
        ...(remote && { hostedVersion: remote.version }),
      }
    }
    send({ type: 'task', task, ...(remote && more && { more: true }) })
  }
  async function next(turn: number) {
    const frame = await receive()
    check(
      frame.type !== 'ready' &&
        Array.isArray(frame.tools) &&
        frame.tools.length <= maximum &&
        frame.tools.every((t) => ['search', 'inspect', 'validate'].includes(t)),
    )
    if (frame.type === 'turn') {
      check(
        frame.ticket === ++ticket &&
          turn <= maximum &&
          frame.input.turn === turn &&
          frame.input.remaining === maximum - turn,
      )
    } else check(turn > 1 && frame.value !== undefined)
    return frame
  }
  function reply(result: TurnAction) {
    send({ type: 'action', ticket, result })
  }
  return { start, next, reply, stop, disconnected }
}

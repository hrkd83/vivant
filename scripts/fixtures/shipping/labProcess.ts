import { fork } from 'node:child_process'
import {
  LabError,
  type LabProblem,
  type LabInfer,
  type LabMode,
  type LabResult,
  type LabRound,
} from './labTypes.ts'

export type WorkerMessage =
  | { type: 'progress'; label: string }
  | {
      type: 'infer'
      channel: 'board' | 'work'
      seq: number
      instructions: string
      input: string
      schema: Record<string, unknown>
    }
  | { type: 'round'; round: LabRound }
  | { type: 'finish'; result: LabResult }
  | { type: 'failed'; code: LabProblem }
export type Reply = { type: 'cancel' } | { type: 'answer'; seq: number; answer: string }

export type RunLab = (
  mode: LabMode,
  signal: AbortSignal,
  infer: LabInfer,
  progress: (label: string) => void,
  onRound: (round: LabRound) => void,
  boardModel: string,
) => Promise<LabResult>

// The worker never inherits the app's model credentials, Postgres settings,
// Hosted Agent bindings or node startup hooks. Only the parent can call the approved deployments.
export const runLab: RunLab = async (mode, signal, infer, progress, onRound, boardModel) => {
  signal.throwIfAborted()
  if (mode !== 'live') throw new LabError('task')
  const child = fork(new URL('./labWorker.ts', import.meta.url), [mode, boardModel], {
    env: {},
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  })
  return new Promise<LabResult>((resolve, reject) => {
    let stopping = false
    let problem: LabProblem = 'worker'
    let timer: NodeJS.Timeout | undefined
    let completed: LabResult | undefined
    function stop() {
      if (stopping) return
      stopping = true
      if (child.connected) child.send({ type: 'cancel' } satisfies Reply, () => {})
      timer = setTimeout(() => child.kill('SIGKILL'), 3000).unref()
    }
    function send(message: Reply) {
      if (!stopping && child.connected)
        child.send(message, (error) => {
          if (error) stop()
        })
    }
    child.on('error', stop)
    child.on('message', (msg: WorkerMessage) => {
      if (stopping || completed) return
      try {
        switch (msg.type) {
          case 'progress':
            return progress(msg.label)
          case 'round':
            return onRound(msg.round)
          case 'failed':
            problem = msg.code
            return stop()
          case 'finish':
            completed = msg.result
            return
          case 'infer':
            if (mode !== 'live' || (msg.channel !== 'board' && msg.channel !== 'work')) return stop()
            void infer(msg.instructions, msg.input, msg.schema, msg.channel)
              .then((answer) => send({ type: 'answer', seq: msg.seq, answer }))
              .catch(stop)
            return
          default:
            stop()
        }
      } catch {
        stop()
      }
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      clearTimeout(timer)
      if (!stopping && !signal.aborted && code === 0 && completed) resolve(completed)
      else reject(new LabError(problem))
    })
    signal.addEventListener('abort', stop, { once: true })
  })
}

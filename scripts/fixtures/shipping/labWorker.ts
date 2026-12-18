import { labScenario } from './labScenario.ts'
import { createLabReview } from './labReview.ts'
import { executeLab } from './labExecution.ts'
import { LabError, type LabInfer } from './labTypes.ts'
import type { Reply, WorkerMessage } from './labProcess.ts'

const mode = process.argv[2]
if (!process.send || mode !== 'live') throw Error('Invalid worker mode')
const lifetime = new AbortController()
const { signal } = lifetime
let seq = 0
const pending = new Map<number, { resolve: (s: string) => void; reject: (reason: unknown) => void }>()
function cancel() {
  lifetime.abort()
  for (const item of pending.values()) item.reject(signal.reason)
  pending.clear()
}
function send(message: WorkerMessage, flushed?: () => void) {
  if (!process.connected || signal.aborted) return flushed?.()
  process.send!(message, (err: Error | null) => {
    if (err) cancel()
    flushed?.()
  })
}
// Large results can exceed the IPC socket's write buffer. Disconnecting
// immediately after send() can drop the final message even on a clean exit.
function finish(message: Extract<WorkerMessage, { type: 'finish' | 'failed' }>) {
  return new Promise<void>((resolve) => send(message, resolve))
}
process.on('disconnect', cancel)
process.on('message', (reply: Reply) => {
  if (reply.type === 'cancel') return cancel()
  pending.get(reply.seq)?.resolve(reply.answer)
  pending.delete(reply.seq)
})
const infer: LabInfer = async (instructions, input, schema, channel = 'work') => {
  signal.throwIfAborted()
  if (mode !== 'live' || !process.connected) throw Error('No model')
  return new Promise<string>((resolve, reject) => {
    pending.set(++seq, { resolve, reject })
    send({ type: 'infer', channel, seq, instructions, input, schema })
  })
}
const progress = (label: string) => send({ type: 'progress', label })
try {
  const review = createLabReview(
    labScenario,
    (system, input, schema) => infer(system, input, schema, 'board'),
    signal,
    progress,
    (round) => send({ type: 'round', round }),
    process.argv[3],
  )
  const result = await executeLab(labScenario, review, signal, progress, infer)
  await finish({ type: 'finish', result })
} catch (error) {
  await finish({
    type: 'failed',
    code: error instanceof LabError ? error.code : error instanceof SyntaxError ? 'json' : 'task',
  })
  process.exitCode = 1
} finally {
  if (process.connected) process.disconnect()
}

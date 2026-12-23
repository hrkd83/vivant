import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import { limits } from './limits.ts'

type Turn = { connectionUrl: string; token: string; text: string }

const failed = () => new Error('Copilot Studio の呼び出しに失敗しました。')

// SDK 1.10.2 uses fetch directly and may reconnect an SSE stream. Install this
// transport only in the dedicated thread, never in the HTTP server.
export function studioTransport(turn: Turn, request: typeof fetch, onFailure: () => void) {
  let expected = turn.connectionUrl
  const send: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    const allowed = expected
    expected = ''
    try {
      if (
        !allowed ||
        url !== allowed ||
        init?.method !== 'POST' ||
        new Headers(init.headers).get('Authorization') !== 'Bearer ' + turn.token
      )
        throw failed()
      const response = await request(url, { ...init, redirect: 'error', credentials: 'omit' })
      if (
        response.status !== 200 ||
        !response.body ||
        !/^text\/event-stream(?:;|$)/i.test(response.headers.get('content-type') ?? '')
      ) {
        await response.body?.cancel().catch(() => {})
        throw failed()
      }
      let bytes = 0
      const stream = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength
            if (bytes > limits.messageBytes) {
              onFailure()
              throw failed()
            }
            controller.enqueue(chunk)
          },
        }),
      )
      return new Response(stream, { headers: response.headers })
    } catch {
      onFailure()
      throw failed()
    }
  }
  function allowQuestion(id: string) {
    if (expected || !id || id.length > 512 || id === '.' || id === '..' || /[\p{Cc}\p{Cs}]/u.test(id))
      throw failed()
    const url = new URL(turn.connectionUrl)
    url.pathname += '/' + encodeURIComponent(id)
    expected = url.href
  }
  return { send, allowQuestion }
}

// One fresh conversation per invocation. The SDK assembles activities from SSE.
// A login card, follow-up action or partial streamed answer is not a completed turn.
export async function studioTurn(turn: Turn, allowQuestion: (id: string) => void) {
  const { CopilotStudioClient, ConnectionSettings } = await import('@microsoft/agents-copilotstudio-client')
  const settings = new ConnectionSettings({
    directConnectUrl: turn.connectionUrl,
    enableDiagnostics: false,
    useExperimentalEndpoint: false,
  })
  const sdk = new CopilotStudioClient(settings, turn.token)
  const start = await sdk.startConversationWithResponse({
    emitStartConversationEvent: false,
    locale: 'ja-JP',
  })
  const { conversationId } = start
  function answer(activities: typeof start.activities) {
    const lines: string[] = []
    for (const item of activities) {
      if (item.conversation?.id && item.conversation.id !== conversationId) throw failed()
      if (item.type === 'typing' || (item.type === 'event' && item.name === 'turn.complete')) continue
      if (
        item.type !== 'message' ||
        item.attachments?.length ||
        item.suggestedActions?.actions?.length ||
        typeof item.text !== 'string' ||
        !item.text.trim()
      )
        throw failed()
      lines.push(item.text.trim())
    }
    return lines.join('\n\n')
  }
  answer(start.activities)
  allowQuestion(conversationId)
  const result = answer(await sdk.askQuestionAsync(turn.text, conversationId))
  if (!result || result.length > 40000 || /[\0\p{Cs}]/u.test(result)) throw failed()
  return result
}

if (!isMainThread && workerData?.kind === 'copilot-studio' && parentPort) {
  const port = parentPort
  const turn: Turn = workerData
  const transport = studioTransport(turn, fetch, () => port.postMessage(null))
  globalThis.fetch = transport.send
  void studioTurn(turn, transport.allowQuestion).then(
    (answer) => port.postMessage(answer),
    () => port.postMessage(null),
  )
}

export async function invokeStudioSdk(
  connectionUrl: string,
  token: string,
  text: string,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const thread = new Worker(new URL(import.meta.url), {
    workerData: { kind: 'copilot-studio', connectionUrl, token, text },
    env: {},
    execArgv: [],
    stdout: true,
    stderr: true,
  })
  const abort = () => {
    void thread.terminate()
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await new Promise<string>((resolve, reject) => {
      thread.once('message', (result) =>
        typeof result === 'string' && result ? resolve(result) : reject(failed()),
      )
      thread.once('error', () => reject(failed()))
      thread.once('exit', () => reject(signal.aborted ? signal.reason : failed()))
    })
  } finally {
    signal.removeEventListener('abort', abort)
    await thread.terminate()
  }
}

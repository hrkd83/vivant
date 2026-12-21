import timers from 'node:timers/promises'
import { gatewayBase } from './modelGateway.ts'
import { boundedJson } from './voice.ts'

type Receipt = { url: string; ticket: string }
type Operation = { id: string; model: string; expires: number; delay: number }

// Keep the first wait and the original model server-side. Only a receipt
// validated here can be used to send credentials to a polling endpoint.
const operations = new WeakMap<Receipt, Operation>()
const startPath = '/tools/documents/v1/analyze'
const operationPath = '/tools/documents/v1/operations/'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const resultLimit = 12 * 1024 * 1024

function invalid(): never {
  throw Error('文書解析ゲートウェイの応答を確認できません。')
}

async function payload(response: Response, accepted: number[]) {
  const max = response.status === 202 ? 16 * 1024 : resultLimit
  if (
    !accepted.includes(response.status) ||
    response.redirected ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
    Number(response.headers.get('content-length')) > max
  ) {
    await response.body?.cancel().catch(() => {})
    invalid()
  }
  // JSON.parse and transport errors can contain fragments of the response.
  return boundedJson(response.body, max).catch(invalid)
}

function retryDelay(response: Response) {
  const seconds = Number(response.headers.get('retry-after'))
  return Number.isInteger(seconds) && seconds > 0 && seconds <= 86_400 ? seconds * 1000 : 2000
}

export async function documentReceipt(endpoint: URL, response: Response): Promise<Receipt> {
  const base = gatewayBase(endpoint.origin + endpoint.pathname.slice(0, -startPath.length))
  const models = endpoint.searchParams.getAll('model')
  const data = await payload(response, [202])
  const id = data?.operationId
  const ticket = data?.ticket
  const expires = typeof data?.expiresAt === 'string' ? Date.parse(data.expiresAt) : NaN
  if (
    !base ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    !endpoint.pathname.endsWith(startPath) ||
    models.length !== 1 ||
    !models[0] ||
    data?.model !== models[0] ||
    data.status !== 'running' ||
    typeof id !== 'string' ||
    !uuid.test(id) ||
    data.statusPath !== operationPath + id ||
    typeof ticket !== 'string' ||
    ticket.length > 4096 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(ticket) ||
    !Number.isFinite(expires) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(data.expiresAt) ||
    expires <= Date.now()
  )
    invalid()
  // The optional prefix from the local configuration is absent from statusPath.
  // Rebuild the URL from the approved POST, without inheriting its query.
  const receipt = { url: base + operationPath + id, ticket }
  Object.defineProperty(receipt, 'ticket', { enumerable: false })
  Object.freeze(receipt)
  operations.set(receipt, { id, model: models[0], expires, delay: retryDelay(response) })
  return receipt
}

export async function gatewayDocumentResult(
  receipt: Receipt,
  headers: Record<string, string>,
  signal: AbortSignal,
  send: typeof fetch,
  authorize: () => void,
): Promise<unknown> {
  const job = operations.get(receipt)
  if (!job) invalid()
  let delay = job.delay
  for (;;) {
    signal.throwIfAborted()
    if (Date.now() + delay >= job.expires) invalid()
    await timers.setTimeout(delay, undefined, { signal })
    signal.throwIfAborted()
    if (Date.now() >= job.expires) invalid()
    authorize()
    const response = await send(receipt.url, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { ...headers, 'X-Core-Document-Ticket': receipt.ticket },
      signal,
    }).catch(() => {
      signal.throwIfAborted()
      invalid()
    })
    const data = await payload(response, [200, 202])
    signal.throwIfAborted()
    authorize()
    if (response.status === 202) {
      if (data?.operationId !== job.id || data.model !== job.model || data.status !== 'running') invalid()
      delay = retryDelay(response)
      continue
    }
    const result = data?.analyzeResult
    if (
      result?.apiVersion !== '2024-11-30' ||
      result.modelId !== job.model ||
      typeof result.content !== 'string' ||
      !Array.isArray(result.pages) ||
      JSON.stringify(result).includes(receipt.ticket)
    )
      invalid()
    return result
  }
}

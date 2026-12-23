import timers from 'node:timers/promises'
import { contentAnalyzer, paths, serviceURL } from './pluginRoute.ts'
import { fileLimit } from './azureServices.ts'
import { boundedJson } from './voice.ts'
import { checkOpus, checkPng } from './workTools.ts'

type Operation = 'contentUnderstanding' | 'vision' | 'customVision'
type Auth = { url: string; headers: Record<string, string> }
type Media = { base64: string; mime: string }
const options = { redirect: 'error', credentials: 'omit', cache: 'no-store' } as const

function invalid(): never {
  throw Error('Azure の解析結果を確認できません。')
}

export function checkFile(operation: Operation | 'contentSafety', input: Media) {
  const limit = fileLimit(operation)
  const badFile = () =>
    Error(
      operation === 'contentSafety'
        ? '4 MB 以内の PNG または JPEG 画像を指定してください。'
        : 'ファイル形式とサイズ（4 MiB 以下）を確認してください。',
    )
  if (!input || Object.keys(input).some((field) => field !== 'mime' && field !== 'base64')) throw badFile()
  const { base64, mime } = input
  if (typeof base64 !== 'string' || base64.length > 4 * Math.ceil(limit / 3)) throw badFile()
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length || bytes.length > limit || bytes.toString('base64') !== base64) throw badFile()
  if (mime === 'image/png') {
    try {
      checkPng(bytes)
    } catch {
      throw badFile()
    }
  } else if (mime === 'image/jpeg') {
    if (bytes.toString('hex', 0, 3) !== 'ffd8ff' || bytes.toString('hex', bytes.length - 2) !== 'ffd9')
      throw badFile()
  } else if (operation !== 'contentUnderstanding') {
    throw badFile()
  } else if (mime === 'application/pdf') {
    if (bytes.toString('latin1', 0, 5) !== '%PDF-') throw badFile()
  } else if (mime === 'audio/wav' || mime === 'audio/x-wav') {
    if (
      bytes.length < 44 ||
      bytes.toString('latin1', 0, 4) !== 'RIFF' ||
      bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.toString('latin1', 8, 12) !== 'WAVE'
    )
      throw badFile()
  } else if (mime === 'audio/ogg') {
    checkOpus(bytes)
  } else if (mime === 'audio/mpeg') {
    if (
      bytes.length < 10 ||
      (bytes.toString('latin1', 0, 3) !== 'ID3' && !(bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2))
    )
      throw badFile()
  } else if (mime === 'video/mp4') {
    if (
      bytes.length < 16 ||
      bytes.toString('latin1', 4, 8) !== 'ftyp' ||
      bytes.readUInt32BE() < 16 ||
      bytes.readUInt32BE() > bytes.length
    )
      throw badFile()
  } else throw badFile()
  return new Uint8Array(bytes)
}

async function readJson(response: Response, limit: number) {
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
    Number(response.headers.get('content-length')) > limit
  ) {
    await response.body?.cancel().catch(() => {})
    invalid()
  }
  const data = await boundedJson(response.body, limit).catch(invalid)
  if (!data || data.error) invalid()
  return data
}

function percent(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) invalid()
  return Math.round(value * 1000) / 10 + '%'
}

function label(name: unknown, score: unknown) {
  if (typeof name !== 'string' || !name.trim()) invalid()
  return name.trim() + '（' + percent(score) + '）'
}

async function visionText(operation: 'vision' | 'customVision', response: Response) {
  const data = await readJson(response, 2 * 1024 * 1024)
  const lines: string[] = []
  if (operation === 'customVision') {
    if (!Array.isArray(data.predictions)) invalid()
    for (const prediction of data.predictions) {
      const tag = label(prediction?.tagName, prediction?.probability)
      const box = prediction.boundingBox
      if (box == null) lines.push(tag)
      else {
        const position = [box.left, box.top, box.width, box.height].map(percent)
        lines.push(tag + '　左・上・幅・高さ ' + position.join(' / '))
      }
    }
  } else {
    const tags = data.tagsResult?.values
    const blocks = data.readResult?.blocks
    if (!Array.isArray(tags) && !Array.isArray(blocks)) invalid()
    if (data.tagsResult && !Array.isArray(tags)) invalid()
    if (data.readResult && !Array.isArray(blocks)) invalid()
    for (const tag of tags ?? []) lines.push(label(tag?.name, tag?.confidence))
    for (const block of blocks ?? []) {
      if (!Array.isArray(block?.lines)) invalid()
      for (const line of block.lines) {
        if (typeof line?.text !== 'string') invalid()
        lines.push(line.text)
      }
    }
  }
  return lines.join('\n').trim() || '画像から該当する項目を検出できませんでした。'
}

// Only the operation ID can come from Azure. The approved origin, result path
// and API version are fixed independently of the Operation-Location header.
async function receipt(endpoint: URL, response: Response) {
  await response.body?.cancel().catch(() => {})
  const url = URL.parse(response.headers.get('operation-location') ?? '', endpoint)
  const prefix = '/contentunderstanding/analyzerResults/'
  const id = url?.pathname.slice(prefix.length)
  if (
    response.status !== 202 ||
    response.redirected ||
    !url ||
    url.origin !== endpoint.origin ||
    url.username ||
    url.password ||
    url.hash ||
    (url.search && url.search !== endpoint.search) ||
    !url.pathname.startsWith(prefix) ||
    !id ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
  )
    invalid()
  return { id, url: endpoint.origin + prefix + id + endpoint.search }
}

async function contentText(
  endpoint: URL,
  analyzer: string,
  response: Response,
  headers: Auth['headers'],
  signal: AbortSignal,
  send: typeof fetch,
  probe: boolean,
) {
  const ticket = await receipt(endpoint, response)
  if (probe) return ''
  for (let attempt = 0; attempt < 60; attempt++) {
    const retry = Number(response.headers.get('retry-after'))
    const delay = Number.isSafeInteger(retry) && retry > 0 ? Math.min(retry, 120) * 1000 : 2000
    await timers.setTimeout(delay, undefined, { signal })
    signal.throwIfAborted()
    response = await send(ticket.url, { ...options, method: 'GET', signal, headers })
    const data = await readJson(response, 12 * 1024 * 1024)
    if (data.id !== ticket.id) invalid()
    if (data.status === 'Running' || data.status === 'NotStarted') continue
    const result = data.result
    if (
      data.status !== 'Succeeded' ||
      result?.analyzerId !== analyzer ||
      result.apiVersion !== endpoint.searchParams.get('api-version') ||
      !Array.isArray(result.contents)
    )
      invalid()
    const parts: string[] = []
    for (const item of result.contents) {
      const summary = item?.fields?.Summary?.valueString
      if (typeof summary === 'string' && summary.trim()) parts.push(summary.trim())
      if (typeof item?.markdown === 'string' && item.markdown.trim()) parts.push(item.markdown.trim())
    }
    if (!parts.length) throw Error('解析できる内容がありませんでした。')
    return parts.join('\n\n')
  }
  throw Error('解析が制限時間内に完了しませんでした。')
}

async function run(
  operation: Operation,
  { url, headers }: Auth,
  input: Media,
  owner: AbortSignal,
  send: typeof fetch,
  probe: boolean,
) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(120_000)])
  signal.throwIfAborted()
  const body = checkFile(operation, input)
  const endpoint = URL.parse(url)
  if (!endpoint || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) invalid()
  let mime = 'application/octet-stream'
  if (operation === 'contentUnderstanding') {
    if (url !== endpoint.origin + paths.contentUnderstanding) invalid()
    endpoint.href = serviceURL(url, operation, input.mime)
    mime = input.mime === 'audio/x-wav' ? 'audio/wav' : input.mime
  }
  const response = await send(endpoint.href, {
    ...options,
    method: 'POST',
    signal,
    headers: { ...headers, 'Content-Type': mime },
    body,
  })
  const text =
    operation === 'contentUnderstanding'
      ? await contentText(endpoint, contentAnalyzer(input.mime), response, headers, signal, send, probe)
      : await visionText(operation, response)
  signal.throwIfAborted()
  return text
}

export async function analyzeMedia(
  operation: Operation,
  auth: Auth,
  input: Media,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<string> {
  // Network exceptions can contain signed URLs and headers.
  const request: typeof fetch = async (url, init) => {
    let response
    try {
      response = await send(url, init)
    } catch {
      signal.throwIfAborted()
      throw Error('Azure の解析サービスに接続できません。')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw Error('Azure の解析サービスが HTTP ' + response.status + ' を返しました。')
    }
    return response
  }
  const text = await run(operation, auth, input, signal, request, false)
  for (const [name, value] of Object.entries(auth.headers)) {
    if (
      /^(authorization|prediction-key|ocp-apim-subscription-key)$/i.test(name) &&
      text.includes(value.replace(/^Bearer /i, ''))
    )
      invalid()
  }
  return text
}

export async function probeMedia(
  operation: Operation,
  auth: Auth,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<void> {
  // A black square on a white 256 x 256 canvas. No user data or remote URL.
  const sample = {
    mime: 'image/png',
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQAAAAB0CZXLAAAAOUlEQVR4nO3KoQ0AAAgDsP3/NHgSgkG2uqlDBEEQBEEQlpBBEARBEARBEARBEAThO2wEQRAEQRCGBj8l6Vr1UVwdAAAAAElFTkSuQmCC',
  }
  await run(operation, auth, sample, signal, send, true)
}

import { checkFile } from './azureMedia.ts'
import { textLimits, translationCode } from './azureServices.ts'
import { serviceURL } from './pluginRoute.ts'
import { boundedJson } from './voice.ts'

type Operation = Exclude<keyof typeof textLimits, 'immersiveReader'>
type Auth = { url: string; headers: Record<string, string> }
type Input = { text?: string; to?: string; base64?: string; mime?: string }

const categories = {
  Hate: 'ヘイト・差別',
  SelfHarm: '自傷',
  Sexual: '性的な内容',
  Violence: '暴力',
}
const levels = new Map([
  [0, '安全'],
  [2, '低'],
  [4, '中'],
  [6, '高'],
])
const invalidResponse = () => Error('Azure サービスの応答形式を確認できません。')

function request(operation: Operation, url: string, input: Input) {
  if (
    !['translator', 'contentSafety', 'foundryIQ'].includes(operation) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    throw Error('入力を確認してください。')
  const { text, to, base64, mime } = input
  const image = base64 !== undefined || mime !== undefined
  if (
    Object.keys(input).some((key) => !['text', 'to', 'base64', 'mime'].includes(key)) ||
    (operation !== 'translator' && to !== undefined) ||
    (image && (operation !== 'contentSafety' || text !== undefined))
  )
    throw Error('サービスに対応する入力を指定してください。')
  if (image) {
    if (typeof base64 !== 'string' || typeof mime !== 'string') throw Error('画像を指定してください。')
    checkFile('contentSafety', { base64, mime })
    const path = '/contentsafety/text:analyze?'
    if (!url.includes(path)) throw Error('画像解析の接続先を確認してください。')
    return {
      url: serviceURL(url, operation, mime),
      body: { image: { content: base64 }, outputType: 'FourSeverityLevels' },
    }
  }
  const limit = textLimits[operation]
  if (typeof text !== 'string' || !text.trim() || text.length > limit * 2 || [...text].length > limit)
    throw Error(limit + '文字以内のテキストを入力してください。')
  if (operation === 'translator') {
    if (typeof to !== 'string' || !translationCode.test(to))
      throw Error('翻訳先の言語コードを確認してください。')
    return { url: serviceURL(url, operation, undefined, to), body: [{ Text: text }] }
  }
  if (operation === 'contentSafety') return { url, body: { text, outputType: 'FourSeverityLevels' } }
  // Minimal retrieval takes semantic intents. It does not require a planning model.
  return {
    url,
    body: {
      intents: [{ type: 'semantic', search: text }],
      retrievalReasoningEffort: { kind: 'minimal' },
      outputMode: 'extractiveData',
      maxOutputDocuments: 3,
      maxOutputSizeInTokens: 5000,
    },
  }
}

function safetyResult(rows: unknown) {
  if (!Array.isArray(rows) || rows.length !== Object.keys(categories).length) throw invalidResponse()
  return Object.entries(categories)
    .map(([category, title]) => {
      const score = rows.find((row) => row?.category === category)?.severity
      if (!levels.has(score)) throw invalidResponse()
      return title + '　' + levels.get(score) + '（' + score + '）'
    })
    .join('\n')
}

// Extractive results serialize the index's selected document fields as JSON in
// the message. Keep the reference IDs and omit the service's activity metadata.
function knowledgeResult(messages: unknown) {
  if (!Array.isArray(messages)) throw invalidResponse()
  const excerpts: string[] = []
  for (const message of messages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content) || !message.content.length)
      throw invalidResponse()
    for (const part of message.content) {
      if (part?.type !== 'text' || typeof part.text !== 'string') throw invalidResponse()
      const documents = JSON.parse(part.text)
      if (!Array.isArray(documents)) throw invalidResponse()
      for (const document of documents) {
        if (!document || typeof document !== 'object' || Array.isArray(document)) throw invalidResponse()
        const fields = Object.entries(document)
          .filter(([key, value]) => key !== 'ref_id' && typeof value === 'string' && value.trim())
          .map(([key, value]) => (['title', 'content', 'chunk'].includes(key) ? value : key + '　' + value))
        if (!fields.length) throw invalidResponse()
        if (document.ref_id !== undefined) fields.unshift('［参照 ' + document.ref_id + '］')
        excerpts.push(fields.join('\n'))
      }
    }
  }
  return excerpts.join('\n\n') || '該当する資料はありません。'
}

async function invoke(
  operation: Operation,
  auth: Auth,
  input: Input,
  signal: AbortSignal,
  send: typeof fetch,
) {
  signal.throwIfAborted()
  const { url, body } = request(operation, auth.url, input)
  const response = await send(url, {
    method: 'POST',
    headers: { ...auth.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  })
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  ) {
    await response.body?.cancel().catch(() => {})
    signal.throwIfAborted()
    if (response.status !== 200) throw Error('Azure サービスが HTTP ' + response.status + ' を返しました。')
    throw invalidResponse()
  }
  try {
    const data = await boundedJson(response.body, 1024 * 1024)
    signal.throwIfAborted()
    if (!data || data.error) throw invalidResponse()
    if (operation === 'contentSafety') return safetyResult(data.categoriesAnalysis)
    if (operation === 'foundryIQ') return knowledgeResult(data.response)
    const translations = data[0]?.translations
    const item = translations?.[0]
    if (
      !Array.isArray(data) ||
      data.length !== 1 ||
      !Array.isArray(translations) ||
      translations.length !== 1 ||
      item?.to?.toLowerCase() !== input.to?.toLowerCase() ||
      typeof item.text !== 'string' ||
      !item.text.trim()
    )
      throw invalidResponse()
    return item.text as string
  } catch {
    signal.throwIfAborted()
    throw invalidResponse()
  }
}

export async function analyzeTextService(
  operation: Operation,
  auth: Auth,
  input: Input,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<string> {
  const result = await invoke(operation, auth, input, signal, async (url, init) => {
    try {
      return await send(url, init)
    } catch {
      signal.throwIfAborted()
      throw Error('Azure サービスに接続できませんでした。')
    }
  })
  for (const [name, value] of Object.entries(auth.headers)) {
    if (
      /^(?:authorization|api-key|ocp-apim-subscription-key)$/i.test(name) &&
      result.includes(value.replace(/^Bearer /i, ''))
    )
      throw invalidResponse()
  }
  return result
}

export async function probeTextService(
  operation: Operation,
  auth: Auth,
  signal: AbortSignal,
  send: typeof fetch = fetch,
): Promise<void> {
  const input =
    operation === 'translator' ? { text: '青い空です。', to: 'en' } : { text: 'Vivant connection test' }
  await invoke(operation, auth, input, signal, send)
}

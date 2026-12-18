import { setTimeout as sleep } from 'node:timers/promises'
import { customCredential, connectionDigest } from './pluginBindings.ts'
import { serviceOperations } from './azureServices.ts'
import { captureUsage } from './usage.ts'
import { limits } from './limits.ts'

async function json(response: Response) {
  if (
    !response.ok ||
    !response.body ||
    !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
  ) {
    await response.body?.cancel()
    throw Error('Azure AI サービスの応答を確認できません。')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    if ((size += chunk.length) > 12 * 1024 * 1024) throw Error('解析結果が大きすぎます。')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

// Bind each optional reader to the actual consented route for this import.
// A changed or revoked grant must not turn into a new destination mid-crawl.
function authorize(id: string) {
  const digest = connectionDigest(id)
  return (signal?: AbortSignal) => {
    signal?.throwIfAborted()
    if (!digest || digest !== connectionDigest(id))
      throw Error('Azure AI サービスの接続を確認してください。')
  }
}

const options = { redirect: 'error', credentials: 'omit' } as const

export function documentReader() {
  const id = serviceOperations.read.id
  const permitted = authorize(id)
  permitted()
  return async (bytes: Buffer, owner: AbortSignal) => {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(90_000)])
    permitted(signal)
    if (bytes.length > limits.company.pdfMiB * 1024 * 1024 || bytes.toString('ascii', 0, 5) !== '%PDF-')
      throw Error()
    const { url, headers } = await customCredential(id, signal)
    permitted(signal)
    const endpoint = new URL(url)
    endpoint.searchParams.set('pages', '1-' + limits.company.ocrPages)
    // Never give the service a URL to resolve or fetch on our behalf.
    let response = await fetch(endpoint.href, {
      ...options,
      signal,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64Source: bytes.toString('base64') }),
    })
    await response.body?.cancel()
    if (response.status !== 202) throw Error('OCRの処理を開始できませんでした。')
    captureUsage(id, undefined)
    const location = URL.parse(response.headers.get('operation-location') ?? '', endpoint)
    const prefix = endpoint.pathname.replace(/:analyze$/, '/analyzeResults/')
    const key = location?.pathname.slice(prefix.length)
    if (
      !location ||
      location.origin !== endpoint.origin ||
      location.username ||
      location.password ||
      !location.pathname.startsWith(prefix) ||
      !key ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key)
    )
      throw Error()
    // Reconstruct the URI with the original host, API version and no extra query.
    endpoint.pathname = prefix + key
    endpoint.searchParams.delete('pages')
    while (true) {
      const retry = response.headers.get('retry-after')
      const wait = retry && !/^\d+$/.test(retry) ? Date.parse(retry) - Date.now() : Number(retry) * 1000
      await sleep(Math.max(2000, Number.isFinite(wait) ? Math.min(wait, 90000) : 0), undefined, { signal })
      permitted(signal)
      response = await fetch(endpoint.href, { ...options, signal, headers })
      const data = await json(response)
      if (data?.status === 'running' || data?.status === 'notStarted') continue
      const text = data?.analyzeResult?.content
      if (
        data?.status !== 'succeeded' ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > limits.company.pdfCharacters
      )
        throw Error('OCRで本文が見つかりませんでした。')
      permitted(signal)
      return text.trim()
    }
  }
}

export function languageReader() {
  const id = serviceOperations.language.id
  const permitted = authorize(id)
  permitted()
  return async (samples: string[], owner: AbortSignal) => {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(30_000)])
    permitted(signal)
    const { url, headers } = await customCredential(id, signal)
    permitted(signal)
    const documents = samples.slice(0, 5).map((sample, index) => {
      const text = sample.slice(0, 3000).replace(/[\uD800-\uDBFF]$/, '')
      return { id: String(index), text, language: /[ぁ-んァ-ヶ一-龥]/.test(text) ? 'ja' : 'en' }
    })
    const response = await fetch(url, {
      ...options,
      signal,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'KeyPhraseExtraction',
        analysisInput: { documents },
        parameters: { loggingOptOut: true },
      }),
    })
    if (response.ok) captureUsage(id, undefined)
    const reply = await json(response)
    permitted(signal)
    const results = reply?.results?.documents
    if (!Array.isArray(results) || !results.length) throw Error('重要語を抽出できませんでした。')
    const phrases = new Set<string>()
    for (const result of results.slice(0, documents.length)) {
      const sample = documents.find((d) => d.id === result.id)
      if (!sample || !Array.isArray(result.keyPhrases)) continue
      for (const phrase of result.keyPhrases.slice(0, 12)) {
        if (
          typeof phrase === 'string' &&
          phrase.length >= 2 &&
          phrase.length <= 60 &&
          sample.text.includes(phrase)
        )
          phrases.add(phrase)
      }
    }
    return [...phrases]
  }
}

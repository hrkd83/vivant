import { setTimeout as sleep } from 'node:timers/promises'
import { customCredential, connectionDigest } from './pluginBindings.ts'
import { serviceOperations } from './azureServices.ts'
import { captureDocument, captureLanguage } from './usage.ts'
import { languageLimits, languageRecords } from './languageCharge.ts'
import { analyzedPages, firstPages, type DocumentPlan } from './documentCharge.ts'
import { limits } from './limits.ts'
import { documentURL } from './pluginRoute.ts'
import { gatewayTransport } from './gatewayTransport.ts'
import { documentReceipt, gatewayDocumentResult } from './documentGateway.ts'
import { layoutText } from './documentAnalysis.ts'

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

export function ocrText(content: string, pages: unknown) {
  const fallback = content.replaceAll('\f', ' ').trim()
  if (!Array.isArray(pages) || !pages.length || pages.length > limits.company.ocrPages) return fallback
  const result: string[] = []
  for (const page of pages) {
    const index = page?.pageNumber
    if (
      !Number.isSafeInteger(index) ||
      index <= result.length ||
      index > limits.company.ocrPages ||
      !Array.isArray(page?.lines)
    )
      return fallback
    const lines: string[] = []
    for (const line of page.lines) {
      if (typeof line?.content !== 'string') return fallback
      lines.push(line.content.replaceAll('\f', ' '))
    }
    result[index - 1] = lines.join('\n').trim()
  }
  const body = result.join('\f')
  return body.trim() && body.length <= limits.company.pdfCharacters ? body : fallback
}

function documentText(result: unknown, plan: DocumentPlan) {
  const data = result as { modelId?: unknown; pages?: unknown; content?: unknown } | undefined
  if (!data || (data.modelId !== undefined && data.modelId !== 'prebuilt-' + plan.model))
    throw Error('文書解析のモデルを確認できません。')
  const text = data.content
  if (typeof text !== 'string' || !text.trim() || text.length > limits.company.pdfCharacters)
    throw Error('文書解析で本文が見つかりませんでした。')
  // Never attribute an excerpt from a selected page to page one on a malformed reply.
  if (plan.pages !== firstPages) {
    const selected = new Set(plan.pages.split(',').map(Number))
    if (
      !Array.isArray(data.pages) ||
      !data.pages.length ||
      data.pages.length > selected.size ||
      data.pages.some(
        (p, i, all) =>
          !selected.has(p?.pageNumber) ||
          (i > 0 && p.pageNumber <= all[i - 1].pageNumber) ||
          !Array.isArray(p.lines) ||
          p.lines.some((line: { content?: unknown }) => typeof line?.content !== 'string'),
      )
    )
      throw Error('文書のページを確認できません。')
  }
  const body = ocrText(plan.pages === firstPages ? text : '', data.pages)
  const content = plan.model === 'layout' ? layoutText(result, body) : body
  if (!content.trim()) throw Error('文書のページを確認できません。')
  return content
}

// One entry per accepted analysis, even if polling fails or OCR returns no
// readable text. Never charge for the individual polling requests.
async function readAccepted(plan: DocumentPlan, poll: () => Promise<unknown>) {
  let result: unknown
  try {
    result = await poll()
  } finally {
    captureDocument(plan.model, analyzedPages(result, plan))
  }
  return documentText(result, plan)
}

export function documentReader() {
  const id = serviceOperations.read.id
  const permitted = authorize(id)
  permitted()
  return async (
    bytes: Buffer,
    owner: AbortSignal,
    plan: DocumentPlan = { model: 'read', pages: firstPages },
  ) => {
    const signal = AbortSignal.any([owner, AbortSignal.timeout(90_000)])
    permitted(signal)
    if (bytes.length > limits.company.pdfMiB * 1024 * 1024 || bytes.toString('ascii', 0, 5) !== '%PDF-')
      throw Error()
    if (plan.model !== 'read' && plan.model !== 'layout') throw Error()
    if (
      plan.pages !== firstPages &&
      (plan.pages.split(',').length > limits.company.ocrPages ||
        plan.pages.split(',').some((n) => !/^[1-9]\d?$/.test(n) || Number(n) > limits.company.ocrPages))
    )
      throw Error()
    const { url, headers, gateway } = await customCredential(id, signal)
    permitted(signal)
    const endpoint = new URL(documentURL(url, plan.model))
    endpoint.searchParams.set('pages', plan.pages)
    // The configured route determines the transport for both the start and the poll.
    const transport = gatewayTransport(url)
    const send: typeof fetch = (input, init) => fetch(input, { ...init, ...transport })
    // Never give the service a URL to resolve or fetch on our behalf.
    let response = await send(endpoint.href, {
      ...options,
      signal,
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64Source: bytes.toString('base64') }),
    })
    if (gateway) {
      const receipt = await documentReceipt(endpoint, response)
      return readAccepted(plan, () =>
        gatewayDocumentResult(receipt, headers, signal, send, () => permitted(signal)),
      )
    }
    await response.body?.cancel()
    if (response.status !== 202) throw Error('OCRの処理を開始できませんでした。')
    return readAccepted(plan, async () => {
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
        await sleep(Math.max(2000, Number.isFinite(wait) ? Math.min(wait, 90000) : 0), undefined, {
          signal,
        })
        permitted(signal)
        response = await fetch(endpoint.href, { ...options, signal, headers })
        const data = await json(response)
        if (data?.status === 'running' || data?.status === 'notStarted') continue
        if (data?.status !== 'succeeded') throw Error('文書解析を完了できませんでした。')
        permitted(signal)
        return data.analyzeResult
      }
    })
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
    const documents = samples.slice(0, languageLimits.documents).map((sample, index) => {
      const text = sample.slice(0, languageLimits.characters).replace(/[\uD800-\uDBFF]$/, '')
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
    let reply
    try {
      reply = await json(response)
    } finally {
      if (response.ok) captureLanguage(languageRecords(documents, reply))
    }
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

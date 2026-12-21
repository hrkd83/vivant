import { gatewayTransport } from './gatewayTransport.ts'
import { serviceOperations, savedService } from './azureServices.ts'
import { crc32 } from 'node:zlib'
import { assetCredential, modelCatalog, speechConfigured } from './ai-config.ts'
import type { WorkAsset, WorkTool } from './schema.ts'
import { synthesizeJapanese, transcribeJapanese, wavDuration } from './speech.ts'
import { captureUsage } from './usage.ts'

type Reference = { source: string; text: string }
type WorkInput = {
  text: string
  references: Reference[]
  previous: string
  instruction: string
  audio?: string
}
type ToolInfo = Pick<WorkTool, 'kind' | 'model'> & { name: string; purpose: string }

export function availableTools(): ToolInfo[] {
  const tools: ToolInfo[] = []
  for (const { id, kind, status, name, purpose } of modelCatalog()) {
    if (status === 'ready' && (kind === 'embedding' || kind === 'image'))
      tools.push({ kind, model: id, name, purpose })
  }
  for (const kind of ['tts', 'stt'] as const) {
    if (!speechConfigured(kind)) continue
    const model = serviceOperations[kind].id
    const name = savedService(model)!.name
    tools.push({
      kind,
      model,
      name,
      purpose: kind === 'tts' ? '日本語の読み上げ音声を作成する' : '入力音声を日本語で文字起こしする',
    })
  }
  return tools
}

// A plan may outlive a connection. Recheck the entire plan before sending any work to a service.
function checkTools(tools: WorkTool[], signal: AbortSignal) {
  signal.throwIfAborted()
  if (!tools.length) return
  const connected = availableTools()
  const seen = new Set<string>()
  for (const { kind, model } of tools) {
    if (seen.has(kind) || !connected.some((t) => t.kind === kind && t.model === model))
      throw Error('工程で選んだモデルの接続または用途を確認してください。')
    seen.add(kind)
  }
}

async function requestAsset(
  model: string,
  kind: 'image' | 'embedding',
  payload: { input: string[] } | { prompt: string; n: 1; quality: 'low' },
  signal: AbortSignal,
  onUsage?: (usage: unknown) => void,
): Promise<unknown[]> {
  const credential = await assetCredential(model, kind, signal)
  signal.throwIfAborted()
  const response = await fetch(credential.url, {
    ...gatewayTransport(credential.url),
    method: 'POST',
    headers: { ...credential.headers, 'Content-Type': 'application/json' },
    signal,
    redirect: 'error',
    credentials: 'omit',
    body: JSON.stringify({ model: credential.model, ...payload }),
  })
  signal.throwIfAborted()
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw Error(model + ' HTTP ' + response.status)
  }
  const result = await response.json().catch(() => null)
  signal.throwIfAborted()
  if (result?.error || !Array.isArray(result?.data)) throw Error(model + ' の応答形式を確認できません。')
  captureUsage(model, result.usage)
  onUsage?.(result.usage)
  return result.data
}

function decodeBase64(value: unknown) {
  if (typeof value !== 'string' || !value) throw Error('Base64データが必要です。')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) throw Error('Base64データが不正です。')
  return bytes
}

export function checkOpus(audio: Buffer) {
  const invalid = () => Error('Ogg Opusの音声形式を確認できません。')
  if (!audio.length) throw invalid()
  let offset = 0
  while (offset < audio.length) {
    if (
      offset + 27 > audio.length ||
      audio.toString('latin1', offset, offset + 4) !== 'OggS' ||
      audio[offset + 4] !== 0
    )
      throw invalid()
    const packet = offset + 27 + audio[offset + 26]
    const size = audio.subarray(offset + 27, packet).reduce((sum, n) => sum + n, 0)
    if (packet + size > audio.length) throw invalid()
    if (
      !offset &&
      (size < 19 ||
        audio.toString('latin1', packet, packet + 8) !== 'OpusHead' ||
        !audio[packet + 9] ||
        packet + size === audio.length)
    )
      throw invalid()
    offset = packet + size
  }
}

export function checkPng(png: Buffer) {
  const invalid = () => Error('生成したPNG画像の形式を確認できません。')
  if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw invalid()
  let data = false
  for (let offset = 8; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const end = offset + 8 + size
    if (end + 4 > png.length || crc32(png.subarray(offset + 4, end)) !== png.readUInt32BE(end))
      throw invalid()
    if (offset === 8 && (type !== 'IHDR' || size !== 13 || !png.readUInt32BE(16) || !png.readUInt32BE(20)))
      throw invalid()
    if (type === 'IDAT' && size) data = true
    if (type === 'IEND') {
      if (!data || size || end + 4 !== png.length) throw invalid()
      return
    }
    offset = end + 4
  }
  throw invalid()
}

export function unitVectors(rows: unknown[], count: number, dimensions?: number) {
  const invalid = () => Error('埋め込みベクトルの件数、順序または値を確認できません。')
  if (rows.length !== count) throw invalid()
  const results: number[][] = []
  for (const row of rows) {
    const { index, embedding } = (row ?? {}) as { index: number; embedding: unknown }
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      results[index] ||
      !Array.isArray(embedding) ||
      !embedding.length ||
      !embedding.every(Number.isFinite)
    )
      throw invalid()
    dimensions ??= embedding.length
    if (embedding.length !== dimensions) throw invalid()
    const norm = Math.sqrt(embedding.reduce((sum, x) => sum + x * x, 0))
    if (!norm || !Number.isFinite(norm)) throw invalid()
    results[index] = embedding.map((x) => x / norm)
  }
  return results
}

// Split on paragraph boundaries. Even a long paragraph of four-byte code points fits an embedding input.
function passages(text: string) {
  return text.split(/\n\s*\n/u).flatMap((paragraph) => paragraph.trim().match(/.{1,1800}/gsu) ?? [])
}

async function retrieve(
  model: string,
  input: WorkInput,
  transcript: string | undefined,
  signal: AbortSignal,
): Promise<Reference> {
  const sources = [
    { source: '今回の入力', text: input.text },
    ...(transcript ? [{ source: '入力音声の文字起こし', text: transcript }] : []),
    ...input.references.map((r, i) => ({
      source: '参照資料' + (i + 1) + '「' + r.source + '」',
      text: r.text,
    })),
    { source: '前工程', text: input.previous },
  ]
  const excerpts = sources.flatMap(({ source, text }) =>
    passages(text).map((text, i) => ({ source, section: i + 1, text })),
  )
  if (!excerpts.length) throw Error('埋め込み検索の対象となる原文がありません。')
  const questions = [input.text, transcript].flatMap(
    (text) => text?.split(/(?<=[。\n？?])/u).filter((part) => /[？?]$/u.test(part)) ?? [],
  )
  const ranked = await rankPassages(
    model,
    [input.instruction, ...questions].join('\n'),
    excerpts.map((excerpt) => excerpt.text),
    signal,
  )
  // A user's question often has the highest cosine similarity to itself. Prefer actual supporting text.
  const asked = new Set(questions.map((question) => question.trim()))
  const evidence = ranked.filter((i) => !asked.has(excerpts[i].text))
  return {
    source: '埋め込み検索結果（原文からの抜粋）',
    text: JSON.stringify((evidence.length ? evidence : ranked).slice(0, 3).map((i) => excerpts[i])),
  }
}

// Evaluation and live retrieval must rank the same way. Return original positions, not vectors.
export async function rankPassages(
  model: string,
  question: string,
  documents: string[],
  signal: AbortSignal,
  onUsage?: (usage: unknown) => void,
) {
  const queries = passages(question)
  if (!queries.length) throw Error('埋め込み検索の目的を確認してください。')
  // Keep only scores and source text after each batch. No vectors enter the prompt or stored artifacts.
  const texts = [...queries, ...documents]
  const scores: number[] = []
  const query: number[] = []
  for (let start = 0; start < texts.length; start += 32) {
    const batch = texts.slice(start, start + 32)
    const vectors = unitVectors(
      await requestAsset(model, 'embedding', { input: batch }, signal, onUsage),
      batch.length,
      query.length || undefined,
    )
    for (const [index, vector] of vectors.entries()) {
      if (start + index < queries.length) {
        for (let i = 0; i < vector.length; i++) query[i] = (query[i] ?? 0) + vector[i]
      } else {
        scores.push(vector.reduce((sum, x, i) => sum + x * query[i], 0))
      }
    }
  }
  return documents.map((_, i) => i).sort((a, b) => scores[b] - scores[a])
}

export async function prepareWork(
  tools: WorkTool[],
  input: WorkInput,
  signal: AbortSignal,
): Promise<{ text: string; references: Reference[]; transcript?: string }> {
  checkTools(tools, signal)
  let transcript: string | undefined
  if (tools.some((t) => t.kind === 'stt')) {
    if (!input.audio) throw Error('文字起こしには音声入力が必要です。')
    const audio = decodeBase64(input.audio)
    if (!wavDuration(audio)) checkOpus(audio)
    transcript = await transcribeJapanese(audio, signal)
    signal.throwIfAborted()
  }
  const references = [...input.references]
  const embedding = tools.find((t) => t.kind === 'embedding')
  if (embedding) references.push(await retrieve(embedding.model, input, transcript, signal))
  signal.throwIfAborted()
  const text = transcript
    ? [input.text, '入力音声の文字起こし\n' + transcript].filter(Boolean).join('\n\n')
    : input.text
  return { text, references, ...(transcript && { transcript }) }
}

export async function produceWork(
  tools: WorkTool[],
  output: string,
  signal: AbortSignal,
  onUsage?: (usage: unknown) => void,
): Promise<WorkAsset[]> {
  checkTools(tools, signal)
  const assets: WorkAsset[] = []
  for (const { kind, model } of tools) {
    if (kind === 'image') {
      if (!output.trim()) throw Error('画像を生成するための指示がありません。')
      const data = await requestAsset(
        model,
        kind,
        { prompt: output, n: 1, quality: 'low' },
        signal,
        onUsage,
      )
      if (data.length !== 1) throw Error('画像の生成結果が不正です。')
      const bytes = decodeBase64((data[0] as { b64_json?: unknown } | null)?.b64_json)
      checkPng(bytes)
      assets.push({ kind, model, mime: 'image/png', base64: bytes.toString('base64') })
    }
    if (kind === 'tts') {
      const audio = await synthesizeJapanese(output, signal)
      signal.throwIfAborted()
      const mime = wavDuration(audio) ? 'audio/wav' : 'audio/ogg'
      if (mime === 'audio/ogg') checkOpus(audio)
      assets.push({ kind, model, mime, base64: audio.toString('base64') })
    }
  }
  signal.throwIfAborted()
  return assets
}

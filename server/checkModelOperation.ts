import { randomBytes } from 'node:crypto'
import { answer } from './model.ts'
import { decisionId } from './pluginBindings.ts'
import type { PluginOperation } from './pluginRoute.ts'
import { wavDuration } from './speech.ts'
import { boundedJson, negotiateLive } from './voice.ts'
import { checkOpus, checkPng, unitVectors } from './workTools.ts'
import { documentReceipt } from './documentGateway.ts'
import { probeMedia } from './azureMedia.ts'
import { probeTextService } from './azureTextServices.ts'
import { probeReader } from './immersiveReader.ts'
import type { InteractiveService } from './azureServices.ts'

type Auth = { url: string; model: string; headers: Record<string, string>; gateway?: true; target?: string }

// Only these fixed messages may reach the UI. Never forward a provider's
// response body, URL, headers or the underlying network exception.
const failures = {
  certificate:
    '接続先の証明書を検証できません。VIVANTサーバーが信頼するCA証明書と接続先URLを確認してください。',
  network: '接続先から応答を受信できません。URLとVIVANTサーバーのネットワークを確認してください。',
  format:
    '接続先から応答を受信しましたが、応答形式を確認できません。APIの種類と接続先URLを確認してください。',
  contentType: '接続先からJSON以外の応答を受信しました。APIのURLとプロキシの設定を確認してください。',
  outputLimit: 'モデルに接続できましたが、確認用の出力上限に達し、回答の生成が完了しませんでした。',
  noText: 'モデルから応答を受信しましたが、最終回答のテキストを確認できません。',
} as const

export class ModelCheckError extends Error {
  constructor(reason: keyof typeof failures) {
    super(failures[reason])
  }
}

function certificateError(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined
  const code = (cause as NodeJS.ErrnoException | undefined)?.code
  return (
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'CERT_NOT_YET_VALID' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID'
  )
}

export class ModelCheckHttpError extends Error {
  readonly status: number
  constructor(status: number) {
    super('接続先が HTTP ' + status + ' を返しました。')
    this.status = status
  }
}

// An isolated offer with no local candidates or private key. It cannot open
// microphone media or take over a call. The provider must negotiate both
// audio and the data channel using Hayato's configured voice.
async function probeVoice(auth: Auth, signal: AbortSignal, send: typeof fetch) {
  const ice = [
    'a=ice-ufrag:' + randomBytes(8).toString('hex'),
    'a=ice-pwd:' + randomBytes(16).toString('hex'),
    'a=fingerprint:sha-256 ' + randomBytes(32).toString('hex').match(/../g)!.join(':').toUpperCase(),
    'a=setup:actpass',
  ]
  const sdp = [
    'v=0',
    'o=- ' + Date.now() + ' 2 IN IP4 0.0.0.0',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0 1',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'c=IN IP4 0.0.0.0',
    ...ice,
    'a=mid:0',
    'a=sendrecv',
    'a=rtcp-mux',
    'a=rtpmap:111 opus/48000/2',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    ...ice,
    'a=mid:1',
    'a=sctp-port:5000',
    '',
  ].join('\r\n')
  const answer = await negotiateLive(auth, sdp, '接続確認のみ。音声を出力しない。', signal, send)
  if (!('sdp' in answer)) throw Error()
  const remote = answer.sdp
  if (
    remote === sdp ||
    /^m=(audio|application) 0 /m.test(remote) ||
    !/^a=rtpmap:\d+ opus\/48000/im.test(remote) ||
    !/^a=sctp-port:\d+/m.test(remote)
  )
    throw Error()
}

// Speech accepts uncompressed mono PCM on both routes. This is half a
// second of silence, independent of the microphone and previous calls.
function silence() {
  const audio = Buffer.alloc(44 + 16000)
  audio.write('RIFF')
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(16000, 24)
  audio.writeUInt32LE(32000, 28)
  audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(audio.length - 44, 40)
  return audio
}

function payload(
  operation: Exclude<PluginOperation, 'voice' | InteractiveService>,
  { model, gateway }: Auth,
  headers: Record<string, string>,
) {
  headers['Content-Type'] = 'application/json'
  switch (operation) {
    case 'text':
      return JSON.stringify({ model, input: 'Reply with OK.', store: false, max_output_tokens: 128 })
    case 'embedding':
      return JSON.stringify({ model, input: ['OK'] })
    case 'image':
      return JSON.stringify({ model, prompt: 'A plain blue square.', n: 1, quality: 'low' })
    case 'decision':
      return JSON.stringify({
        model,
        state: { quantity: 1 },
        questions: {
          route: {
            type: 'choice',
            instructions: 'quantity と同じ数を選ぶ',
            criteria: { one: '1', two: '2' },
          },
        },
      })
    case 'language':
      return JSON.stringify({
        kind: 'KeyPhraseExtraction',
        analysisInput: { documents: [{ id: '0', text: '青い空です。', language: 'ja' }] },
        parameters: { loggingOptOut: true },
      })
    case 'read':
      // A blank 64x64 grayscale PNG. No external image URL or uploaded document.
      return JSON.stringify({
        base64Source:
          'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR4nO3MQREAAAwCIPuX1hD77SAA6VEEAoFAIBAIBAKBQCAQfA8Gpwvw4pr3blgAAAAASUVORK5CYII=',
      })
    case 'stt':
      headers['Content-Type'] = 'audio/wav'
      headers.Accept = 'application/json'
      return silence()
    case 'tts':
      headers['User-Agent'] = 'VIVANT'
      headers['Content-Type'] = 'application/ssml+xml'
      headers['X-Microsoft-OutputFormat'] = gateway
        ? 'riff-16khz-16bit-mono-pcm'
        : 'ogg-16khz-16bit-mono-opus'
      return '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ja-JP"><voice name="ja-JP-NanamiNeural">はい。</voice></speak>'
  }
}

async function validate(
  operation: Exclude<PluginOperation, 'voice' | InteractiveService>,
  auth: Auth,
  res: Response,
) {
  if (operation === 'read') {
    // Only confirm acceptance. Never forward credentials to a response URL.
    const endpoint = new URL(auth.url)
    if (auth.gateway) {
      await documentReceipt(endpoint, res)
      return
    }
    const location = URL.parse(res.headers.get('operation-location') ?? '', endpoint)
    const prefix = endpoint.pathname.replace(/:analyze$/, '/analyzeResults/')
    if (
      res.status !== 202 ||
      !location ||
      location.origin !== endpoint.origin ||
      location.username ||
      location.password ||
      !location.pathname.startsWith(prefix) ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(location.pathname.slice(prefix.length))
    )
      throw Error()
    return
  }
  if (res.status !== 200 || !res.body) throw Error()
  if (operation === 'tts') {
    const chunks: Uint8Array[] = []
    let length = 0
    for await (const chunk of res.body) {
      if ((length += chunk.length) > 512 * 1024) throw Error()
      chunks.push(chunk)
    }
    const audio = Buffer.concat(chunks)
    if (!auth.gateway) return checkOpus(audio)
    if (!wavDuration(audio)) throw Error()
    return
  }
  if (!/^application\/json\b/i.test(res.headers.get('content-type') ?? ''))
    throw new ModelCheckError('contentType')
  const body = await boundedJson(res.body, operation === 'image' ? 16 * 1024 * 1024 : 512 * 1024)
  if (
    operation === 'text' &&
    !body?.error &&
    body?.status === 'incomplete' &&
    body.incomplete_details?.reason === 'max_output_tokens'
  )
    throw new ModelCheckError('outputLimit')
  if (!body || body.error || (body.status && body.status !== 'completed')) throw Error()
  switch (operation) {
    case 'text': {
      const text = answer('responses', body)
      if (typeof text !== 'string' || !text.trim()) throw new ModelCheckError('noText')
      return
    }
    case 'embedding':
      if (!Array.isArray(body.data)) throw Error()
      unitVectors(body.data, 1)
      return
    case 'image': {
      const base64 = body.data?.[0]?.b64_json
      if (!Array.isArray(body.data) || body.data.length !== 1 || typeof base64 !== 'string') throw Error()
      const png = Buffer.from(base64, 'base64')
      if (png.toString('base64') !== base64) throw Error()
      return checkPng(png)
    }
    case 'decision':
      if (
        body.model !== (auth.target ?? decisionId) ||
        !['one', 'two'].includes(body.answers?.route?.choice)
      )
        throw Error()
      return
    case 'language': {
      const docs = body.results?.documents
      if (
        !Array.isArray(docs) ||
        docs.length !== 1 ||
        docs[0]?.id !== '0' ||
        !Array.isArray(docs[0].keyPhrases)
      )
        throw Error()
      return
    }
    case 'stt':
      if (!['NoMatch', 'InitialSilenceTimeout', 'Success'].includes(body.RecognitionStatus)) throw Error()
  }
}

// Single request only. The caller resolves the approved endpoint and credential.
// Do not return response bodies, request metadata or transport diagnostics.
export async function checkModelOperation(
  operation: PluginOperation,
  auth: Auth,
  signal: AbortSignal,
  send: typeof fetch,
): Promise<void> {
  let received = false
  const request: typeof fetch = async (url, init) => {
    const response = await send(url, init)
    received = true
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new ModelCheckHttpError(response.status)
    }
    return response
  }
  try {
    signal.throwIfAborted()
    if (operation === 'voice') await probeVoice(auth, signal, request)
    else if (operation === 'immersiveReader') await probeReader(auth, signal, request)
    else if (operation === 'contentUnderstanding' || operation === 'vision' || operation === 'customVision')
      await probeMedia(operation, auth, signal, request)
    else if (operation === 'translator' || operation === 'contentSafety' || operation === 'foundryIQ')
      await probeTextService(operation, auth, signal, request)
    else {
      const headers = { ...auth.headers }
      const body = payload(operation, auth, headers)
      const res = await request(auth.url, {
        method: 'POST',
        headers,
        body,
        signal,
        redirect: 'error',
        credentials: 'omit',
      })
      try {
        await validate(operation, auth, res)
      } finally {
        if (!res.bodyUsed) await res.body?.cancel().catch(() => {})
      }
    }
    signal.throwIfAborted()
  } catch (error) {
    if (signal.aborted) throw Error('接続確認を中断しました。')
    if (error instanceof ModelCheckHttpError || error instanceof ModelCheckError) throw error
    if (!received && certificateError(error)) throw new ModelCheckError('certificate')
    throw new ModelCheckError(received ? 'format' : 'network')
  }
}

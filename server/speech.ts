import { gatewayTransport } from './gatewayTransport.ts'
import { captureSpeech } from './usage.ts'
import { speechCredential } from './ai-config.ts'

// The gateway pins Azure Speech to uncompressed 16 kHz mono PCM. Walk RIFF
// chunks so metadata is excluded from billing and truncated samples are rejected.
export function wavDuration(audio: Buffer) {
  if (
    audio.length < 44 ||
    audio.toString('latin1', 0, 4) !== 'RIFF' ||
    audio.readUInt32LE(4) !== audio.length - 8 ||
    audio.toString('latin1', 8, 12) !== 'WAVE'
  )
    return
  let format = false
  let samples = 0
  for (let offset = 12; offset < audio.length;) {
    if (offset + 8 > audio.length) return
    const type = audio.toString('latin1', offset, offset + 4)
    const length = audio.readUInt32LE(offset + 4)
    offset += 8
    const end = offset + length + (length % 2)
    if (end > audio.length) return
    if (type === 'fmt ') {
      if (
        format ||
        length < 16 ||
        audio.readUInt16LE(offset) !== 1 ||
        audio.readUInt16LE(offset + 2) !== 1 ||
        audio.readUInt32LE(offset + 4) !== 16000 ||
        audio.readUInt32LE(offset + 8) !== 32000 ||
        audio.readUInt16LE(offset + 12) !== 2 ||
        audio.readUInt16LE(offset + 14) !== 16
      )
        return
      format = true
    } else if (type === 'data') {
      if (!format || samples || !length || length % 2) return
      samples = length / 2
    }
    offset = end
  }
  if (samples) return samples / 16000
}

// Short Japanese utterances, independent of the full-duplex Live session.
export async function synthesizeJapanese(text: string, signal: AbortSignal) {
  if (!text.trim()) throw Error('読み上げるテキストがありません。')
  const auth = await speechCredential('tts', signal)
  const { url, headers } = auth
  const gateway = 'gateway' in auth && auth.gateway
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const response = await fetch(url, {
    ...gatewayTransport(url),
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      ...headers,
      'User-Agent': 'Vivant',
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': gateway ? 'riff-16khz-16bit-mono-pcm' : 'ogg-16khz-16bit-mono-opus',
    },
    body:
      '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ja-JP"><voice name="ja-JP-NanamiNeural">' +
      escaped +
      '</voice></speak>',
  })
  if (!response.ok) throw Error('Azure Speech TTS HTTP ' + response.status)
  captureSpeech('speech:tts', Array.from(text).length)
  const audio = Buffer.from(await response.arrayBuffer())
  if (gateway ? !wavDuration(audio) : audio.toString('latin1', 0, 4) !== 'OggS')
    throw Error('Azure Speechの音声形式を確認できません。')
  return audio
}

export async function transcribeJapanese(audio: Uint8Array, signal: AbortSignal) {
  const bytes = Buffer.from(audio)
  const wav = wavDuration(bytes)
  const ogg = bytes.toString('latin1', 0, 4) === 'OggS'
  if (!wav && !ogg) throw Error('WAVまたはOgg Opusの音声が必要です。')
  const auth = await speechCredential('stt', signal)
  const { url, headers } = auth
  const gateway = 'gateway' in auth && auth.gateway
  if (gateway && !wav) throw Error('APIMの音声認識にはWAV（16 kHz、16 bit、モノラルPCM）が必要です。')
  if (!gateway && !ogg) throw Error('Azure直接接続の音声認識にはOgg Opusが必要です。')
  const response = await fetch(url, {
    ...gatewayTransport(url),
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      ...headers,
      'Content-Type': gateway ? 'audio/wav' : 'audio/ogg; codecs=opus',
      Accept: 'application/json',
    },
    body: new Uint8Array(audio),
  })
  if (!response.ok) throw Error('Azure Speech STT HTTP ' + response.status)
  captureSpeech('speech:stt', wav ?? opusDuration(bytes))
  const data = await response.json()
  const text = data.DisplayText ?? (gateway && data.NBest?.[0]?.Display)
  if (data.RecognitionStatus !== 'Success' || typeof text !== 'string' || !text.trim())
    throw Error('Azure Speechで発話を認識できませんでした。')
  return text
}

// Ogg Opus granule positions always use a 48 kHz clock. Never infer seconds
// from compressed byte length. Missing or incomplete headers remain unpriced.
function opusDuration(data: Buffer) {
  let offset = 0,
    preSkip: number | undefined,
    serial: number | undefined
  while (offset + 27 <= data.length && data.toString('ascii', offset, offset + 4) === 'OggS') {
    const pages = data[offset + 26],
      start = offset + 27 + pages
    if (start > data.length) return
    const length = data.subarray(offset + 27, start).reduce((n, x) => n + x, 0)
    if (start + length > data.length) return
    const id = data.readUInt32LE(offset + 14)
    if (serial !== undefined && serial !== id) return
    serial = id
    if (offset === 0 && length >= 19 && data.toString('ascii', start, start + 8) === 'OpusHead')
      preSkip = data.readUInt16LE(start + 10)
    const pos = Number(data.readBigInt64LE(offset + 6))
    if (
      (data[offset + 5] & 4) !== 0 &&
      start + length === data.length &&
      preSkip !== undefined &&
      Number.isSafeInteger(pos) &&
      pos > preSkip
    )
      return (pos - preSkip) / 48000
    offset = start + length
  }
}

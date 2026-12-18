import { captureSpeech } from './usage.ts'
import { speechCredential } from './ai-config.ts'

// Short Japanese utterances, independent of the full-duplex Live session.
export async function synthesizeJapanese(text: string, signal: AbortSignal) {
  if (!text.trim()) throw Error('読み上げるテキストがありません。')
  const { url, headers } = await speechCredential('tts', signal)
  const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const response = await fetch(url, {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      ...headers,
      'User-Agent': 'Vivant',
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'ogg-16khz-16bit-mono-opus',
    },
    body:
      '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ja-JP"><voice name="ja-JP-NanamiNeural">' +
      escaped +
      '</voice></speak>',
  })
  if (!response.ok) throw Error('Azure Speech TTS HTTP ' + response.status)
  captureSpeech('speech:tts', Array.from(text).length)
  const audio = Buffer.from(await response.arrayBuffer())
  if (audio.toString('ascii', 0, 4) !== 'OggS') throw Error('Azure Speechの音声形式を確認できません。')
  return audio
}

export async function transcribeJapanese(audio: Uint8Array, signal: AbortSignal) {
  if (Buffer.from(audio.subarray(0, 4)).toString('ascii') !== 'OggS')
    throw Error('Ogg Opusの音声が必要です。')
  const { url, headers } = await speechCredential('stt', signal)
  const response = await fetch(url, {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { ...headers, 'Content-Type': 'audio/ogg; codecs=opus', Accept: 'application/json' },
    body: new Uint8Array(audio),
  })
  if (!response.ok) throw Error('Azure Speech STT HTTP ' + response.status)
  captureSpeech('speech:stt', opusDuration(Buffer.from(audio)))
  const data = await response.json()
  if (
    data.RecognitionStatus !== 'Success' ||
    typeof data.DisplayText !== 'string' ||
    !data.DisplayText.trim()
  )
    throw Error('Azure Speechで発話を認識できませんでした。')
  return data.DisplayText as string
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

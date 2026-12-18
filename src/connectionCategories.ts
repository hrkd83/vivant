import type { ModelPlugin } from '../server/schema.ts'

export const modelCategories = [
  'テキスト生成',
  '画像生成',
  '意思決定',
  '埋め込み',
  'リアルタイム音声',
  '音声',
  '動画生成',
  '検索・文書解析',
  '言語処理',
  '画像解析',
  'コンテンツ安全性',
  'Azure AI サービス',
  '用途未確認',
] as const

// Previously registered Speech endpoints may predate the service directory.
export function serviceOf(plugin: ModelPlugin) {
  return plugin.service ?? (plugin.kind === 'speech' ? 'speech' : undefined)
}

export function serviceCategory(service: string) {
  switch (service) {
    case 'speech':
      return '音声'
    case 'document-intelligence':
    case 'search':
    case 'foundry-iq':
    case 'content-understanding':
      return '検索・文書解析'
    case 'language':
    case 'translator':
      return '言語処理'
    case 'vision':
    case 'face':
    case 'custom-vision':
      return '画像解析'
    case 'content-safety':
      return 'コンテンツ安全性'
    default:
      return 'Azure AI サービス'
  }
}

// Display defaults only. A protocol listed on a model need not be its primary use.
export function candidateCategories({
  id,
  purpose,
  interfaces = [],
}: {
  id: string
  purpose: string
  interfaces?: string[]
}): string[] {
  const realtime = interfaces.some((api) => api === 'Live' || api.startsWith('Realtime'))
  if (purpose.startsWith('音声')) {
    if (purpose === '音声会話' && realtime) return ['リアルタイム音声']
    if (interfaces.includes('Realtime Transcription') || interfaces.includes('Realtime Translation'))
      return ['リアルタイム音声', '音声']
    return ['音声']
  }
  if (purpose.startsWith('画像生成')) return ['画像生成']
  if (purpose === '動画生成') return ['動画生成']
  if (purpose === '埋め込み' || id.startsWith('text-embedding-')) return ['埋め込み']
  if (purpose.startsWith('文書解析') || purpose.startsWith('検索結果')) return ['検索・文書解析']
  if (purpose.startsWith('意思決定') || purpose === 'モデルの振り分け' || /^microsoft-decision-/i.test(id))
    return ['意思決定']
  // The availability and retirement tables often carry an ID only. Use
  // explicit modality hints for filtering, never to infer an execution API.
  if (!purpose || purpose === '用途未確認' || purpose === '未確認') {
    if (/^(?:gpt|mai|stable)-image-|^(?:flux[.-]|stable-diffusion-|dall-e-)/i.test(id)) return ['画像生成']
    if (/(?:^|-)(?:embed|embedding)(?:-|$)/i.test(id)) return ['埋め込み']
    if (/(?:^|-)(?:ocr|rerank|document-ai)(?:-|$)/i.test(id)) return ['検索・文書解析']
    if (/^model-router$/i.test(id)) return ['意思決定']
    const audio = /(?:^|-)(?:transcribe|translate|tts|whisper|audio)(?:-|$)/i.test(id)
    if (/(?:^|-)(?:live|realtime)(?:-|$)/i.test(id))
      return audio ? ['リアルタイム音声', '音声'] : ['リアルタイム音声']
    if (audio) return ['音声']
    if (/^gpt-\d|(?:^|-)(?:chat|instruct|codex|code)(?:-|$)/i.test(id)) return ['テキスト生成']
    return ['用途未確認']
  }
  return ['テキスト生成']
}

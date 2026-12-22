import type { OfficialRate } from './schema.ts'

// Match a service's public meter and carry its dimension into both price views.
// In particular, Language and Content Safety both sell "Standard Text Records".
const dimensions = {
  pages: ['1K', '1,000ページ'],
  records: ['1K', '1,000レコード'],
  images: ['1K', '1,000画像'],
  storage: ['1K', '1,000画像・月'],
  transactions: ['1K', '1,000件'],
  searches: ['1K', '1,000件の検索取引'],
  tokens: ['1K', '1,000トークン'],
  characters: ['1M', '100万文字'],
  hours: ['1 Hour', '1時間'],
  searchUnits: ['1 Hour', '1検索ユニット・時間'],
} as const

type Meter = [sku: string, meter: string, dimension: keyof typeof dimensions, label: string, tier?: number]
function product(
  model: string,
  productName: string,
  meters: Meter[],
  region: 'eastus2' | 'global' = 'eastus2',
  serviceName = 'Foundry Tools',
) {
  return meters.map(([sku, meter, dimension, label, tier = 0]) => {
    const [unit, quantity] = dimensions[dimension]
    return { model, serviceName, productName, region, sku, meter, unit, quantity, label, tier }
  })
}

const services = [
  ...product('speech:tts', 'Azure Speech', [
    ['S1', 'S1 Neural Text To Speech Characters', 'characters', '音声合成'],
  ]),
  ...product('speech:stt', 'Azure Speech', [['S1', 'S1 Speech To Text', 'hours', '音声認識']]),
  ...product(
    'web-iq:search',
    'Microsoft Web IQ',
    [['Web', 'Web Transactions', 'searches', 'Web 検索']],
    'global',
    'MS Bing Services',
  ),
  ...product('azure:document-read', 'Azure Document Intelligence', [
    ['S0', 'S0 Read Pages', 'pages', 'Read（月100万ページまで）'],
    ['S0', 'S0 Pre-built Pages', 'pages', 'Layout・Invoice（共通）'],
  ]),
  ...product('azure:language', 'Azure Language', [
    ['Standard', 'Standard Text Records', 'records', 'キー フレーズ抽出など（月50万レコードまで）'],
    ['Standard', 'Standard Summarization Text Records', 'records', '要約'],
    ['Standard', 'Standard QA Text Records', 'records', '質問応答'],
    ['Standard', 'Standard CLU Text Records', 'records', '会話言語理解'],
    ['Standard', 'Standard Custom Text Records', 'records', 'カスタムテキスト分析'],
    ['Standard', 'Standard Custom Summarization Text Records', 'records', 'カスタム要約'],
  ]),
  ...product(
    'azure:catalog:translator',
    'Azure Translator',
    [
      ['S1 Standard', 'S1 Standard Characters', 'characters', 'テキスト翻訳'],
      ['S1 Document', 'S1 Document Characters', 'characters', '文書翻訳'],
      ['S1 Image', 'S1 Image Images', 'images', '画像翻訳'],
      ['S1 Custom Translation', 'S1 Custom Translation Characters', 'characters', 'カスタム翻訳'],
      ['S1 Custom Training', 'S1 Custom Training Characters', 'characters', 'カスタム学習'],
    ],
    'global',
  ),
  ...product('azure:catalog:content-understanding', 'Azure Content Understanding', [
    ['Doc Content Extraction Min', 'Doc Content Extraction Min Pages', 'pages', '文書抽出・最小'],
    ['Doc Content Extraction Basic', 'Doc Content Extraction Basic Pages', 'pages', '文書抽出・基本'],
    ['Doc Content Extraction Standard', 'Doc Content Extraction Standard Pages', 'pages', '文書抽出・標準'],
    [
      'Doc Content Extraction Sync Min',
      'Doc Content Extraction Sync Min Pages',
      'pages',
      '同期文書抽出・最小',
    ],
    ['Doc Co Extr Sync Basic', 'Doc Co Extr Sync Basic Pages', 'pages', '同期文書抽出・基本'],
    ['Doc Co Extr Sync Standard', 'Doc Co Extr Sync Standard Pages', 'pages', '同期文書抽出・標準'],
    ['Add-On Layout', 'Add-On Layout Pages', 'pages', 'レイアウト追加処理'],
    ['Audio Content Extraction', 'Audio Content Extraction', 'hours', '音声抽出'],
    ['Video Content Extraction', 'Video Content Extraction', 'hours', '動画抽出'],
    ['Std Contextualization', 'Std Contextualization Tokens', 'tokens', '文脈処理・標準'],
    ['Adv Contextual', 'Adv Contextual Tokens', 'tokens', '文脈処理・高度'],
  ]),
  ...product('azure:catalog:vision', 'Azure Vision', [
    [
      'Image Analysis Group 1',
      'Image Analysis Group 1 Transactions',
      'transactions',
      '画像分析・グループ1',
    ],
    [
      'Image Analysis Group 1-1',
      'Image Analysis Group 1-1 Transactions',
      'transactions',
      '画像分析・グループ1-1',
    ],
    [
      'Image Analysis Group 2',
      'Image Analysis Group 2 Transactions',
      'transactions',
      '画像分析・グループ2',
    ],
    ['Vectorize Image', 'Vectorize Image Transactions', 'transactions', '画像のベクトル化'],
    ['Vectorize Text', 'Vectorize Text Transactions', 'transactions', 'テキストのベクトル化'],
    [
      'Image Retrieval - Ingestion',
      'Image Retrieval - Ingestion Transactions',
      'transactions',
      '画像検索・取り込み',
    ],
    ['Image Retrieval - Query', 'Image Retrieval - Query Transactions', 'transactions', '画像検索・クエリ'],
  ]),
  ...product(
    'azure:catalog:foundry-iq',
    'Azure AI Search',
    [
      ...[
        'Basic',
        'Standard S1',
        'Standard S2',
        'Standard S3',
        'Storage Optimized L1',
        'Storage Optimized L2',
      ].map((sku): Meter => [sku, sku + ' Unit', 'searchUnits', '検索容量・' + sku]),
      ...['Minimum', 'Low', 'Medium'].map((level): Meter => {
        const sku = 'Agentic Retrieval ' + level + ' Reasoning'
        return [sku, sku + ' Tokens', 'tokens', 'エージェント検索・' + level + '（無料枠超過分）']
      }),
    ],
    'eastus2',
    'Azure Cognitive Search',
  ),
  ...product('azure:catalog:content-safety', 'Content Safety', [
    ['Standard', 'Standard Text Records', 'records', 'テキスト分析'],
    ['Standard', 'Standard Images', 'images', '画像分析'],
  ]),
  ...product('azure:catalog:custom-vision', 'Azure Custom Vision', [
    ['S0', 'S0 Transactions', 'transactions', '予測'],
    ['S0', 'S0 Image Storage', 'storage', '画像保存'],
    ['S0', 'S0 Training', 'hours', '学習'],
  ]),
  // The first 3 × 1M characters have a zero price on these same meter IDs.
  ...product(
    'azure:catalog:immersive-reader',
    'Immersive Reader',
    [
      ['Commercial', 'Commercial Characters', 'characters', '商用（月300万文字超過分）', 3],
      ['EDU/Nonprofit', 'EDU/Nonprofit Characters', 'characters', '教育・非営利（月300万文字超過分）', 3],
    ],
    'global',
  ),
]

export const serviceProducts = [...new Set(services.map((s) => s.productName))]

export function identifyServiceRate(row: Record<string, unknown>) {
  const region = row.armRegionName === 'Global' ? 'global' : row.armRegionName
  const entry = services.find(
    (s) =>
      s.productName === row.productName &&
      s.serviceName === row.serviceName &&
      s.region === region &&
      s.meter === row.meterName &&
      s.sku === row.skuName &&
      s.unit === row.unitOfMeasure &&
      s.tier === row.tierMinimumUnits,
  )
  if (entry) return { model: entry.model, kind: 'other' as const }
}

export function serviceMeter(rate: Pick<OfficialRate, 'model' | 'meter' | 'unit'>) {
  return services.find((s) => s.model === rate.model && s.meter === rate.meter && s.unit === rate.unit)
}

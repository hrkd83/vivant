// Fixed capability names are shared by the source editor and the gateway.
// The caller selects a public input. An agent cannot change it at execution.
export const webTools = {
  'vivant-web-search': {
    mode: 'search',
    name: 'Web検索',
    purpose: '公開した検索語で情報を探し、引用元を取得',
    method: 'Responses API',
    category: 'Web検索',
  },
  'vivant-web-page': {
    mode: 'page',
    name: '公開ページの取得',
    purpose: '指定したページの本文を取得',
    method: 'HTTPS',
    category: 'Web取得',
  },
  'vivant-web-scrape': {
    mode: 'scrape',
    name: 'HTMLの部分抽出',
    purpose: '指定した表や見出しなどを抽出',
    method: 'HTML解析',
    category: 'スクレイピング',
  },
  'vivant-web-crawl': {
    mode: 'crawl',
    name: '公開サイトの巡回',
    purpose: '同じサイトの許可された範囲を順に取得',
    method: 'HTTPS',
    category: 'Web巡回',
  },
  'vivant-web-browser': {
    mode: 'browser',
    name: '動的ページの取得',
    purpose: '通信を制限したブラウザで表示後の本文を取得',
    method: '隔離レンダラ',
    category: 'ブラウザ',
  },
} as const
export type WebToolId = keyof typeof webTools
export function isWebTool(id: string): id is WebToolId {
  return Object.hasOwn(webTools, id)
}
export type WebFields = {
  url: string
  selector?: string
  maxPages?: number
  includePaths?: string[]
  excludePaths?: string[]
}
export function webFields(operation: string): WebFields {
  try {
    const fields = JSON.parse(operation)
    if (typeof fields?.url === 'string') return fields
  } catch {
    /* unfinished form */
  }
  return { url: '' }
}
export function webDescription(id: string, operation: string) {
  if (!isWebTool(id) || !operation || webTools[id].mode === 'search') return operation
  const { url, selector, maxPages, includePaths, excludePaths } = webFields(operation)
  return [
    url,
    selector && '抽出 ' + selector,
    maxPages && '最大' + maxPages + 'ページ',
    Array.isArray(includePaths) && includePaths.length > 0 && '対象 ' + includePaths.join('、'),
    Array.isArray(excludePaths) && excludePaths.length > 0 && '除外 ' + excludePaths.join('、'),
  ]
    .filter(Boolean)
    .join(' ・ ')
}
export const officialTools = [
  {
    id: 'prices',
    name: 'Azure Retail Prices API',
    host: 'prices.azure.com',
    method: 'GET / JSON',
    category: 'API',
    purpose: '従量課金の公開単価を円で取得',
  },
  {
    id: 'catalog',
    name: 'Microsoft Learn',
    host: 'learn.microsoft.com',
    method: 'HTML解析',
    category: 'スクレイピング',
    purpose: '提供状況・廃止予定・廃止履歴の3表を照合',
  },
] as const

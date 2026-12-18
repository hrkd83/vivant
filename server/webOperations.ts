import { textEndpoint, previousTextAnchor, organizationAccess } from './ai-config.ts'
import { browserBinding, browserConfigured, readWeb, validateWebRead, type WebRead } from './politeWeb.ts'
import { readWebSearch, validSearchIntent } from './webSearch.ts'
import { isWebTool, webTools, type WebToolId } from './webTools.ts'
import type { Endpoint } from './gateway.ts'

export function webBinding(id: WebToolId) {
  const { mode } = webTools[id]
  if (mode === 'search') {
    const text = textEndpoint()
    return text && text.format === 'responses' && text.id === organizationAccess().model
      ? ['search', previousTextAnchor()]
      : undefined
  }
  if (mode === 'browser') return browserConfigured() ? [mode, browserBinding()] : undefined
  return [mode]
}
export function webEndpoints(): Endpoint[] {
  return (Object.keys(webTools) as WebToolId[]).flatMap((id) =>
    webBinding(id) ? [{ id, name: webTools[id].name, protocol: 'WEB' }] : [],
  )
}
function publicInput(id: string, operation: string): string | WebRead {
  if (!isWebTool(id) || !webBinding(id)) throw Error('Webツールの接続を確認してください。')
  const { mode } = webTools[id]
  if (mode === 'search') {
    if (!validSearchIntent(operation)) throw Error('外部に送信できる検索語を指定してください。')
    return operation
  }
  const fields = JSON.parse(operation)
  const allowed = [
    'url',
    ...(mode === 'scrape' ? ['selector'] : []),
    ...(mode === 'crawl' ? ['maxPages', 'includePaths', 'excludePaths', 'selector'] : []),
  ]
  if (!fields || Object.keys(fields).some((k) => !allowed.includes(k)))
    throw Error('Web取得条件を確認してください。')
  return validateWebRead({ ...fields, mode })
}
export function matchesWeb(id: string, operation: string) {
  try {
    publicInput(id, operation)
    return true
  } catch {
    return false
  }
}
export async function readPublicSource(id: string, operation: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const input = publicInput(id, operation)
  return typeof input === 'string' ? readWebSearch(input, signal) : readWeb(input, signal)
}

// Attribution comes from the read receipt, never from prose produced by an editor.
export function webAttribution(source: string, text: string) {
  const parsed = JSON.parse(text)
  const items = parsed.出典 ?? parsed.pages
  const skip = parsed.mode === 'crawl' && parsed.skipped
  const scope =
    skip &&
    [
      '巡回から取得した資料 ' + items.length + '件',
      skip.outside && '範囲外 ' + skip.outside + '件',
      skip.filtered && 'パス指定で除外 ' + skip.filtered + '件',
      skip.robots && 'robots.txtで除外 ' + skip.robots + '件',
      skip.limit && '件数上限で除外 ' + skip.limit + '件',
      skip.nofollow && 'リンク追跡禁止',
    ]
      .filter(Boolean)
      .join(' ・ ')
  return items.map((item: { url: string; title: string; fetchedAt?: string }, index: number) => ({
    source,
    ...(index === 0 && scope && { scope }),
    url: item.url,
    title: item.title || new URL(item.url).hostname,
    fetchedAt: item.fetchedAt ?? parsed.取得日時,
  }))
}

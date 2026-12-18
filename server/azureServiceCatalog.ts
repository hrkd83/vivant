import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { content, elements } from './learnTables.ts'
import type { AzureService } from './schema.ts'
import type { WebPage } from './webCache.ts'
import { pageInfo } from './webDocument.ts'
import { ReadIssue, target, withSite } from './webTransport.ts'

const source = target('https://learn.microsoft.com/en-us/azure/ai-services/what-are-ai-services')
type Element = DefaultTreeAdapterMap['element']

function invalid(): never {
  throw new ReadIssue('Microsoft Learn の Foundry Tools 一覧を確認できません。')
}

function value(node: Element) {
  return content(node).trim().replace(/\s+/g, ' ')
}

// A row is a published service, not a deployment, endpoint or authorization.
// Only link to Learn. Do not dereference links, descriptions or icon sources.
function service(cell: Element, retiring: boolean): AzureService {
  const row = value(cell)
  const retired = /\(retired\)$/i.test(row)
  const name = row.replace(/\s*\((?:retired|retiring|deprecated)\)$/i, '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9 .+&()'/-]{0,119}$/.test(name)) invalid()
  const id = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-$/, '')
  const link = [...elements(cell, ['a'])].find((a) => value(a))
  const href = link?.attrs.find((a) => a.name === 'href')?.value
  const url = href && URL.parse(href, source)
  if (
    !url ||
    url.origin !== source.origin ||
    url.username ||
    url.password ||
    !/^\/(?:en-us\/)?azure\//i.test(url.pathname)
  )
    invalid()
  return {
    id,
    name,
    state: retired
      ? 'retired'
      : retiring || /\((?:retiring|deprecated)\)$/i.test(row)
        ? 'retiring'
        : 'available',
    url: url.origin + url.pathname,
  }
}

function services(html: string) {
  const root = parse(html)
  pageInfo(root)
  const entries = new Map<string, AzureService>()
  let active = false,
    retiring = false,
    listed = false,
    scheduled = false
  for (const element of elements(root, ['h2', 'h3', 'p', 'table'])) {
    if (element.tagName === 'h2') {
      active = /^(?:available foundry tools|available azure ai services)$/i.test(value(element))
      continue
    }
    if (!active) continue
    if (element.tagName !== 'table') {
      if (/\b(?:scheduled for retirement|retiring|retired)\b/i.test(value(element))) retiring = true
      continue
    }
    const [head, ...rows] = [...elements(element, ['tr'])]
    const headers = head && [...elements(head, ['th'])].map(value)
    if (!headers || headers.join('|') !== 'Service|Description' || !rows.length) invalid()
    for (const row of rows) {
      const cells = [...elements(row, ['td'])]
      if (cells.length !== 2 || !value(cells[1])) invalid()
      const item = service(cells[0], retiring)
      if (entries.has(item.id)) invalid()
      entries.set(item.id, item)
      if (item.state === 'available') listed = true
      else scheduled = true
    }
  }
  // A truncated retirement table must not re-enable an existing service.
  if (!listed || !scheduled) invalid()
  return [...entries.values()]
}

export async function readAzureServices(reader: { get(url: URL): Promise<WebPage> }) {
  const page = await reader.get(source)
  return {
    services: services(page.text),
    serviceSource: source.href,
    servicesAsOf: (page.validatedAt ?? page.fetchedAt).slice(0, 10),
  }
}

export function fetchAzureServices(signal: AbortSignal) {
  return withSite(source, signal, readAzureServices)
}

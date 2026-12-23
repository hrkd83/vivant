import dns from 'node:dns/promises'
import timers from 'node:timers/promises'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { Agent } from 'undici'
import { limits } from './limits.ts'
import { publicAddress, publicUrl, withSignal } from './narrativeSources.ts'
import { bot, robotsPolicy } from './robots.ts'
import { restricted } from './webDocument.ts'
import { candidate, freshUntil, pageCache, revalidated, type CachedPage, type WebPage } from './webCache.ts'
import type { webPacing } from './webPacing.ts'

export class ReadIssue extends Error {}
// A bad document does not invalidate unrelated pages. Transport, DNS,
// pacing and server failures must end the whole discovery run.
class SkipDocument extends ReadIssue {}
const otherOrigin =
  '別のサイトに転送されます。www の有無などを確認し、転送後の公式サイトのHTTPS URLを指定してください。'

type Pacing = ReturnType<typeof webPacing>
let sharedPacing: Pacing | undefined
export function shareWebPacing(pacing: Pacing) {
  sharedPacing = pacing
}

function pacingFailure(): never {
  throw new ReadIssue('Web取得の待機時間を台帳と共有できないため停止しました。')
}

export function target(raw: string, base?: URL) {
  if (!base && (!/^https:\/\/[^/]/i.test(raw) || raw.includes('#')))
    throw new ReadIssue('公開HTTPSページのURLを確認してください。')
  const url = publicUrl(raw, base)
  // Reject aliases that can change the directory or routing at a reverse proxy.
  if (
    /\/\/|;|%(?:0.|1.|7f|2f|5c|25|3b|3f|23)/i.test(url.pathname) ||
    /[\p{Cc}\p{Cf}\\]/u.test(decodeURIComponent(url.pathname))
  )
    throw new ReadIssue('公開Webページのパスを確認してください。')
  // Fold unreserved aliases before scope checks, duplicate suppression and access.
  url.pathname = url.pathname.replace(/%[0-9a-f]{2}/gi, (s) => {
    const value = String.fromCharCode(parseInt(s.slice(1), 16))
    return /^[a-z0-9._~-]$/i.test(value) ? value : s.toUpperCase()
  })
  return url
}

function agentName() {
  const contact = process.env.VIVANT_WEB_CONTACT
  if (
    contact &&
    (contact.length > 256 ||
      !/^(?:https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~-]*)*|mailto:[a-z0-9._+-]+@[a-z0-9.-]+)$/i.test(contact))
  )
    throw new ReadIssue('公開するWeb取得の連絡先を確認してください。')
  return bot + '/1.0 (VIVANT; public information reader' + (contact ? '; +' + contact : '') + ')'
}

type Site = {
  busy: boolean
  company?: boolean
  next: number
  retry: number
  robots?: ReturnType<typeof robotsPolicy>
  agent?: string
  expires: number
}
const sites = new Map<string, Site>()
const pages = pageCache()
const accept = {
  robots: 'text/plain',
  html: 'text/html',
  script: 'application/javascript, text/javascript',
  document: 'text/html, application/pdf, application/octet-stream',
  sitemap:
    'application/xml, text/xml, text/plain, application/gzip, application/x-gzip, application/octet-stream',
}
type Kind = keyof typeof accept

async function limitedBytes(response: Response, limit: number, signal: AbortSignal) {
  const reader = response.body?.getReader()
  const error = new SkipDocument('Web応答の形式・容量を確認してください。')
  if (!reader) throw error
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    if (Number(response.headers.get('content-length')) > limit) throw error
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.length) > limit) throw error
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function limitedText(response: Response, limit: number, signal: AbortSignal) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await limitedBytes(response, limit, signal))
}

const unzip = promisify(gunzip)
async function companyText(response: Response, sitemap: boolean, signal: AbortSignal) {
  const limit = (sitemap ? 10 : 4) * 1024 * 1024
  let bytes: Buffer = await limitedBytes(response, limit, signal)
  try {
    // fetch already decodes HTTP Content-Encoding. A .gz file, however, may
    // arrive as a gzip payload in its own right. Bound both representations.
    if (sitemap && bytes[0] === 0x1f && bytes[1] === 0x8b)
      bytes = await unzip(bytes, { maxOutputLength: limit })
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new SkipDocument('Web応答の文字コード・圧縮形式・容量を確認してください。')
  }
}

function backoff(site: Site, response: Response) {
  const after = response.headers.get('retry-after')?.trim()
  const now = Date.now()
  const specified = !after ? 0 : /^\d+$/.test(after) ? now + Number(after) * 1000 : Date.parse(after)
  const recovery = [401, 403, 407, 451].includes(response.status)
    ? now + 15 * 60_000
    : response.status === 429 || response.status >= 500
      ? now + 60_000
      : 0
  site.retry = Math.max(site.retry, recovery, specified || 0)
}

// Resolve afresh on every request. Refuse mixed public/private DNS records and
// connect to one verified address without changing the host or TLS identity.
export async function pinnedAgent(url: URL, signal: AbortSignal) {
  signal.throwIfAborted()
  const addresses = await withSignal(dns.lookup(url.hostname + '.', { all: true }), signal)
  if (!addresses.length || !addresses.every((a) => publicAddress(a.address)))
    throw new ReadIssue('公開アドレスを確認できません。')
  const address = addresses.find((a) => a.family === 4) ?? addresses[0]
  return new Agent({
    connect: {
      servername: url.hostname,
      rejectUnauthorized: true,
      family: address.family,
      lookup(_name, _options, done) {
        done(null, address.address, address.family)
      },
    },
  })
}

type Result =
  | { page: WebPage; rulesUntil?: number; pending?: CachedPage }
  | { location: string }
  | { bytes: Buffer; fetchedAt: string }
async function request(
  url: URL,
  kind: Kind,
  site: Site,
  parent: AbortSignal,
  agent: string,
  lease?: ReturnType<Pacing>,
): Promise<Result> {
  parent.throwIfAborted()
  if (site.retry > Date.now()) throw new ReadIssue('Web取得先の再試行待ちです。後ほどお試しください。')
  const previous = kind === 'html' ? pages.get(url, agent) : undefined
  if (previous && previous.freshUntil > Date.now()) {
    // A local hit must not bypass a failed ledger or another process owning this read.
    const wait = lease ? await lease.claim().catch(pacingFailure) : 0
    if (wait === undefined) throw new ReadIssue('Web取得は処理中です。重複した取得を停止しました。')
    if (wait > 60_000) throw new ReadIssue('Web取得先の再試行待ちです。後ほどお試しください。')
    if (previous.freshUntil > Date.now()) return { page: { ...previous.page, cache: 'hit' } }
  }
  if (site.next - Date.now() > 60_000) throw new ReadIssue('取得先が指定した巡回間隔が経過していません。')
  if (site.next > Date.now()) await timers.setTimeout(site.next - Date.now(), undefined, { signal: parent })
  while (lease) {
    parent.throwIfAborted()
    const wait = await lease.claim().catch(pacingFailure)
    if (wait === undefined) throw new ReadIssue('Web取得は処理中です。重複した取得を停止しました。')
    if (wait === 0) break
    if (wait > 60_000) throw new ReadIssue('Web取得先の再試行待ちです。後ほどお試しください。')
    await timers.setTimeout(wait, undefined, { signal: parent })
  }
  parent.throwIfAborted()
  try {
    if (previous) pages.remove(url.href)
    const result = await fetchDocument(url, kind, site, parent, agent, previous)
    if (kind === 'robots' && 'page' in result) {
      site.robots = robotsPolicy(result.page.text)
      site.agent = agent
      pages.prune(url.origin, site.robots.allows)
      // Keep large rule sets for this read only.
      site.expires = Buffer.byteLength(result.page.text) <= 64 * 1024 ? (result.rulesUntil ?? 0) : 0
    }
    return result
  } catch (error) {
    if (!(error instanceof ReadIssue)) site.retry = Math.max(site.retry, Date.now() + 60_000)
    if (kind === 'robots' || site.retry > Date.now()) {
      pages.prune(url.origin)
      site.expires = 0
    }
    throw error
  } finally {
    const now = Date.now()
    site.next = now + (site.robots?.delay ?? 2000)
    await lease?.record(Math.max(site.next, site.retry) - now).catch(pacingFailure)
  }
}

async function fetchDocument(
  url: URL,
  kind: Kind,
  site: Site,
  parent: AbortSignal,
  agent: string,
  previous?: CachedPage,
): Promise<Result> {
  const pdf = site.company && kind === 'document' && /\.pdf$/i.test(url.pathname)
  const signal = AbortSignal.any([parent, AbortSignal.timeout(pdf ? 30_000 : 12_000)])
  const dispatcher = await pinnedAgent(url, signal)
  let response: Response | undefined
  try {
    signal.throwIfAborted()
    const init = {
      dispatcher,
      method: 'GET',
      credentials: 'omit',
      redirect: site.company ? 'manual' : 'error',
      signal,
      headers: {
        Accept: accept[kind],
        'User-Agent': agent,
        'Accept-Encoding': 'identity',
        ...previous?.conditions,
      },
    } as const
    const start = Date.now()
    response = await fetch(url.href, init)
    const end = Date.now()
    backoff(site, response)
    const rulesUntil = kind === 'robots' ? freshUntil(response.headers, start, end, true) : 0
    const timestamp = new Date(end).toISOString()
    if (kind === 'robots' && [404, 410].includes(response.status))
      return { page: { text: '', nofollow: false, fetchedAt: timestamp }, rulesUntil }
    const rules = [response.headers.get('x-robots-tag'), response.headers.get('content-signal')].join(',')
    if (site.company && [301, 302, 303, 307, 308].includes(response.status)) {
      // No permission to read the site until robots.txt itself succeeds.
      if (kind === 'robots') throw new ReadIssue(otherOrigin)
      const location = response.headers.get('location')
      if (!location || response.redirected || restricted(rules) || /\bnofollow\b/i.test(rules))
        throw new SkipDocument('転送先の取得を停止しました。')
      return { location }
    }
    const reuse = response.status === 304 && previous
    if ((!reuse && response.status !== 200) || response.redirected)
      throw new SkipDocument('公開Web取得を停止しました（HTTP ' + response.status + '）。')
    const encoding = response.headers.get('content-encoding')
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (
      (encoding && encoding !== 'identity' && !(kind === 'sitemap' && /^(?:x-)?gzip$/i.test(encoding))) ||
      (mime ? !accept[kind].split(', ').includes(mime) : !reuse)
    )
      throw new SkipDocument('Web応答の種類を確認してください。')
    if (kind !== 'robots' && restricted(rules))
      throw new SkipDocument('取得先の利用指定により停止しました。')
    if (kind === 'document' && mime !== 'text/html') {
      const bytes = await limitedBytes(response, limits.company.pdfMiB * 1024 * 1024, signal)
      if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
        throw new SkipDocument('PDFの形式を確認してください。')
      return { bytes, fetchedAt: timestamp }
    }
    const headers = reuse ? revalidated(reuse, response.headers) : response.headers
    if (!headers) throw new ReadIssue('Web応答の更新状態を確認できないため停止しました。')
    const text =
      kind === 'document' || kind === 'sitemap'
        ? await companyText(response, kind === 'sitemap', signal)
        : reuse
          ? reuse.page.text
          : await limitedText(response, kind === 'html' ? 4 * 1024 * 1024 : 512 * 1024, signal)
    if (kind === 'robots' && /^\s*</.test(text)) throw new ReadIssue('robots.txtの形式を確認してください。')
    const page: WebPage = {
      text,
      nofollow: (!!reuse && reuse.page.nofollow) || /\bnofollow\b/i.test(rules),
      fetchedAt: reuse ? reuse.page.fetchedAt : timestamp,
      ...(reuse && { validatedAt: timestamp, cache: 'revalidated' as const }),
    }
    return {
      page,
      rulesUntil,
      pending: kind === 'html' ? candidate(page, agent, headers, start, end) : undefined,
    }
  } finally {
    if (!response?.body?.locked) await response?.body?.cancel().catch(() => {})
    await dispatcher.destroy()
  }
}

type CompanyDocument =
  { type: 'html'; url: URL; page: WebPage } | { type: 'pdf'; url: URL; bytes: Buffer; fetchedAt: string }

type Reader = {
  allows: (url: URL) => boolean
  get: (url: URL, kind?: 'html' | 'script' | 'sitemap') => Promise<WebPage>
  readonly stopped: boolean
  sitemaps: string[]
  document: (url: URL) => Promise<CompanyDocument>
}

export function companyTarget(raw: string, base: URL) {
  let next: URL
  try {
    next = target(raw, base)
  } catch {
    throw new SkipDocument('公開HTTPSページのURLを確認してください。')
  }
  if (next.origin !== base.origin) throw new SkipDocument(otherOrigin)
  if (
    /\/(?:log[-_]?out|sign[-_]?out|unsubscribe|delete|cart|checkout|login|register|admin)(?:[/.]|$)/i.test(
      next.pathname,
    )
  )
    throw new SkipDocument('取得範囲外のURLです。')
  return next
}

// Pace the preset, browser and ordinary tools together. No retries or queued
// copies of overlapping runs. Admit pages only after all content checks succeed.
export async function withSite<T>(
  seed: URL,
  parent: AbortSignal,
  run: (reader: Reader, signal: AbortSignal) => Promise<T>,
  mode?: 'company',
): Promise<T> {
  parent.throwIfAborted()
  const company = mode === 'company'
  if (company) seed = target(seed.href)
  const signal = AbortSignal.any([parent, AbortSignal.timeout(company ? 360_000 : 60_000)])
  const now = Date.now()
  for (const [key, s] of sites)
    if (!s.busy && Math.max(s.next, s.retry, s.expires) <= now) sites.delete(key)
  const site: Site = sites.get(seed.origin) ?? { busy: false, next: 0, retry: 0, expires: 0 }
  if (
    site.busy ||
    (sites.size >= 256 && !sites.has(seed.origin)) ||
    [...sites.values()].filter((s) => s.busy).length >= 4
  )
    throw new ReadIssue('Web取得は処理中です。重複した取得を停止しました。')
  site.busy = true
  site.company = company
  sites.set(seed.origin, site)
  const lease = sharedPacing?.(seed)
  try {
    const agent = agentName()
    if (!site.robots || site.expires <= now || site.agent !== agent)
      await request(new URL('/robots.txt', seed), 'robots', site, signal, agent, lease)
    const policy = site.robots!
    const allows = (url: URL) => url.origin === seed.origin && policy.allows(url)
    const staged = new Map<string, CachedPage>()
    let stopped = false
    let reading = false
    async function discover(start: URL, kind: 'document' | 'sitemap') {
      if (!company || stopped || reading) throw new ReadIssue('Web取得は停止中または処理中です。')
      reading = true
      try {
        let url = companyTarget(start.href, seed)
        const visited = new Set<string>()
        for (;;) {
          if (!allows(url)) throw new SkipDocument('robots.txt または取得範囲の指定により停止しました。')
          if (visited.has(url.href) || visited.size >= 4)
            throw new SkipDocument('転送が続いたため停止しました。')
          visited.add(url.href)
          const result = await request(url, kind, site, signal, agent, lease)
          if (site.retry > Date.now()) stopped = true
          if (!('location' in result)) return { url, result }
          if (stopped) throw new ReadIssue('Web取得先の再試行待ちです。後ほどお試しください。')
          url = companyTarget(result.location, url)
        }
      } catch (error) {
        if (!(error instanceof SkipDocument) || site.retry > Date.now()) stopped = true
        throw error
      } finally {
        reading = false
      }
    }
    const value = await run(
      {
        allows,
        get stopped() {
          return stopped || signal.aborted || site.retry > Date.now()
        },
        sitemaps: company ? [...policy.sitemaps] : [],
        async document(start) {
          const { url, result } = await discover(start, 'document')
          if ('bytes' in result) return { type: 'pdf', url, ...result }
          return { type: 'html', url, page: result.page }
        },
        async get(url, kind = 'html') {
          if (kind === 'sitemap') {
            const { result } = await discover(url, kind)
            if (!('page' in result)) throw new ReadIssue('サイトマップの形式を確認してください。')
            return result.page
          }
          if (company) throw new ReadIssue('企業サイトの資料として取得してください。')
          if (!allows(url)) throw new ReadIssue('robots.txt または取得範囲の指定により停止しました。')
          const result = await request(url, kind, site, signal, agent, lease)
          if (!('page' in result)) throw new ReadIssue('Web応答の種類を確認してください。')
          if (result.pending) staged.set(url.href, result.pending)
          return result.page
        },
      },
      signal,
    )
    signal.throwIfAborted()
    for (const [url, entry] of staged) pages.save(url, entry)
    return value
  } catch (error) {
    parent.throwIfAborted()
    if (error instanceof ReadIssue) throw error
    throw new ReadIssue('Web取得を停止しました。公開範囲・利用指定・応答形式と待ち時間を確認してください。')
  } finally {
    if (site.expires <= Date.now()) delete site.robots
    site.busy = false
    await lease?.release().catch(pacingFailure)
  }
}

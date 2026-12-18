import { limits } from './limits.ts'
import { limitedText, pinnedAgent, ReadIssue, target, withSite } from './webTransport.ts'
import { selectorSyntax, webDocument } from './webDocument.ts'

import type { WebFields } from './webTools.ts'
export type WebRead = WebFields & {
  mode: 'page' | 'scrape' | 'crawl' | 'browser'
}

// Exact paths and directory descendants only. An operator's filters may
// narrow the permitted frontier, never expand it or execute a supplied regex.
function under(path: string, roots: string[]) {
  return roots.some((root) => path === root || path.startsWith(root.endsWith('/') ? root : root + '/'))
}

export function validateWebRead(input: unknown): WebRead {
  const invalid = new ReadIssue('Web取得のURL、方式、抽出条件または巡回件数を確認してください。')
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some(
      (k) => !['url', 'mode', 'selector', 'maxPages', 'includePaths', 'excludePaths'].includes(k),
    )
  )
    throw invalid
  const { url, mode, selector, maxPages } = input as WebRead
  if (
    !['page', 'scrape', 'crawl', 'browser'].includes(mode) ||
    (mode === 'scrape' && !selector) ||
    (selector !== undefined &&
      (typeof selector !== 'string' ||
        (mode !== 'scrape' && mode !== 'crawl') ||
        !selector ||
        selector.length > 100 ||
        !selectorSyntax.test(selector))) ||
    (maxPages !== undefined &&
      (mode !== 'crawl' || !Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 5))
  )
    throw invalid
  let start: URL
  function paths(raw: unknown) {
    if (raw === undefined) return []
    if (mode !== 'crawl' || !Array.isArray(raw) || !raw.length || raw.length > 100) throw invalid
    return [
      ...new Set(
        raw.map((item) => {
          if (
            typeof item !== 'string' ||
            !item.startsWith('/') ||
            /\/\/|[?#*\\]|(?:^|\/)\.{1,2}(?:\/|$)|\s/u.test(decodeURIComponent(item))
          )
            throw invalid
          const dest = target(item, start)
          if (dest.origin !== start.origin || !dest.pathname.startsWith(new URL('.', start).pathname))
            throw invalid
          return dest.pathname
        }),
      ),
    ]
  }
  let includePaths: string[], excludePaths: string[]
  try {
    start = target(url)
    includePaths = paths((input as WebRead).includePaths)
    excludePaths = paths((input as WebRead).excludePaths)
    if (
      under(start.pathname, excludePaths) ||
      ((selector || includePaths.length || excludePaths.length) && mode === 'crawl' && maxPages === 1)
    )
      throw invalid
  } catch {
    throw invalid
  }
  return {
    url: start.href,
    mode,
    ...(selector && { selector }),
    ...(includePaths.length && { includePaths }),
    ...(excludePaths.length && { excludePaths }),
    ...(mode === 'crawl' && { maxPages: maxPages ?? 3 }),
  }
}

// A deployment may explicitly bind a trusted, offline rendering service.
// It receives no workload, cookies or credentials for the site being read.
export function browserBinding(): string | undefined {
  const endpoint = process.env.VIVANT_WEB_RENDERER_URL
  const token = process.env.VIVANT_WEB_RENDERER_KEY
  if (
    !endpoint ||
    !/^https:\/\/[^/]/i.test(endpoint) ||
    /[?#@\s\\]/.test(endpoint) ||
    !token ||
    !/^[!-~]{32,4096}$/.test(token) ||
    endpoint.includes(token)
  )
    return
  try {
    return target(endpoint).href
  } catch {
    return
  }
}

export function browserConfigured() {
  return !!browserBinding()
}

async function render(
  endpoint: string,
  url: string,
  html: string,
  scripts: { url: string; text: string }[],
  signal: AbortSignal,
) {
  const key = process.env.VIVANT_WEB_RENDERER_KEY
  if (!key || endpoint !== browserBinding()) throw new ReadIssue('ブラウザ接続が変更されました。')
  const dispatcher = await pinnedAgent(target(endpoint), signal)
  try {
    const init = {
      dispatcher,
      signal,
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: 'Bearer ' + key,
      },
      body: JSON.stringify({ url, html, scripts, network: 'deny' }),
    } as const
    const response = await fetch(endpoint, init)
    if (
      response.status !== 200 ||
      response.redirected ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    ) {
      await response.body?.cancel()
      throw new ReadIssue('隔離ブラウザが利用できません。')
    }
    const value = JSON.parse(await limitedText(response, 4 * 1024 * 1024, signal))
    if (typeof value?.html !== 'string' || !value.html || value.html.includes(key))
      throw new ReadIssue('隔離ブラウザの応答を確認してください。')
    return value.html as string
  } finally {
    await dispatcher.destroy()
  }
}

// The root is a fixed operator-provided URL. Never follow a second level,
// navigation commands, download links, dynamic queries, or another origin.
function resolveLink(href: string, base: URL) {
  try {
    const next = target(href, base)
    if (next.origin === base.origin && !next.search) return next
  } catch {
    /* The site may include unsupported or private links. */
  }
}

export async function readWeb(input: WebRead, signal: AbortSignal): Promise<string> {
  const { url, mode, selector, maxPages = 1, includePaths = [], excludePaths = [] } = validateWebRead(input)
  const discoverOnly = mode === 'crawl' && !!(selector || includePaths.length || excludePaths.length)
  const seed = target(url)
  const renderer = mode === 'browser' ? browserBinding() : undefined
  if (mode === 'browser' && !renderer) throw new ReadIssue('隔離ブラウザの接続が未設定です。')
  return withSite(seed, signal, async (client, lifetime) => {
    const queue = new Map([[seed.href, seed]])
    const pages: { url: string; title: string; text: string; fetchedAt: string }[] = []
    const skipped = {
      outside: 0,
      robots: 0,
      limit: 0,
      nofollow: false,
      ...(discoverOnly && { filtered: 0 }),
    }
    const directory = new URL('.', seed).pathname
    for (const current of queue.values()) {
      const { text: html, nofollow, fetchedAt, validatedAt, cache } = await client.get(current)
      const discovery = discoverOnly && current === seed
      let info = await webDocument(html, lifetime, discovery ? undefined : selector, !!renderer)
      const base = info.base ? resolveLink(info.base, current) : current
      if (renderer) {
        const scripts: { url: string; text: string }[] = []
        let bytes = 0
        if (base && !nofollow && !info.nofollow)
          for (const src of new Set(info.scripts)) {
            const script = resolveLink(src, base)
            if (
              !script ||
              !/\.m?js$/i.test(script.pathname) ||
              !client.allows(script) ||
              scripts.some((s) => s.url === script.href)
            )
              continue
            const { text } = await client.get(script, 'script')
            bytes += Buffer.byteLength(text)
            if (bytes > 512 * 1024) throw new ReadIssue('隔離ブラウザのスクリプトが容量を超えました。')
            scripts.push({ url: script.href, text })
            if (scripts.length === 3) break
          }
        const rendered = await render(renderer, current.href, html, scripts, lifetime)
        info = await webDocument(rendered, lifetime, selector)
      }
      if (!discovery)
        pages.push({
          url: current.href,
          title: info.title,
          text: info.text,
          fetchedAt,
          ...(cache && { cache, validatedAt }),
        })
      if (mode !== 'crawl' || current !== seed) continue
      if (nofollow || info.nofollow) {
        skipped.nofollow = true
        continue
      }
      for (const link of info.links) {
        const candidate = base && resolveLink(link, base)
        if (
          !candidate ||
          !candidate.pathname.startsWith(directory) ||
          /\/(?:log[-_]?out|sign[-_]?out|unsubscribe|delete|cart|checkout|login|register|admin)(?:[/.]|$)/i.test(
            candidate.pathname,
          ) ||
          (/\.[a-z0-9]{1,8}$/i.test(candidate.pathname) && !/\.html?$/i.test(candidate.pathname))
        ) {
          skipped.outside++
          continue
        }
        if (queue.has(candidate.href)) continue
        if (
          (includePaths.length > 0 && !under(candidate.pathname, includePaths)) ||
          under(candidate.pathname, excludePaths)
        ) {
          skipped.filtered = (skipped.filtered ?? 0) + 1
          continue
        }
        if (!client.allows(candidate)) {
          skipped.robots++
          continue
        }
        if (queue.size >= maxPages) {
          skipped.limit++
          continue
        }
        queue.set(candidate.href, candidate)
      }
    }
    lifetime.throwIfAborted()
    if (!pages.length)
      throw new ReadIssue(
        '巡回条件とサイトの利用指定を満たすリンクがありません。対象パスと除外パスを確認してください。',
      )
    const result = JSON.stringify({ mode, pages, skipped })
    if (
      renderer &&
      process.env.VIVANT_WEB_RENDERER_KEY &&
      result.includes(process.env.VIVANT_WEB_RENDERER_KEY)
    )
      throw new ReadIssue('隔離ブラウザの応答を確認してください。')
    if (Buffer.byteLength(result) > limits.readSource.bytes)
      throw new ReadIssue('抽出結果が大きすぎます。対象を絞ってください。')
    return result
  })
}

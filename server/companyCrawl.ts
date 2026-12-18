import { SaxesParser } from 'saxes'
import { setImmediate } from 'node:timers/promises'
import { limits } from './limits.ts'
import { extractCompanyPdf } from './narrativeSources.ts'
import type { CompanyPage, CompanyProgress, CompanySummary } from './schema.ts'
import { webDocument } from './webDocument.ts'
import { companyTarget, ReadIssue, target, withSite } from './webTransport.ts'

// SAX avoids materializing a large sitemap tree. Never admit locations from a
// malformed document, a DTD or extension elements such as image:loc.
function locations(xml: string, remaining: number) {
  const parser = new SaxesParser({ xmlns: true })
  const stack: string[] = []
  const links: string[] = []
  let index = false,
    overflow = false,
    attributes = 0
  let loc: string | undefined
  parser.on('doctype', () => {
    throw Error()
  })
  parser.on('opentagstart', () => {
    attributes = 0
  })
  parser.on('attribute', () => {
    if (++attributes > 128) throw Error()
  })
  parser.on('opentag', ({ local, uri }) => {
    if (stack.length >= 32 || loc !== undefined) throw Error()
    const name = !uri || /^https?:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9$/.test(uri) ? local : ''
    if (!stack.length) {
      if (name !== 'sitemapindex' && name !== 'urlset') throw Error()
      index = name === 'sitemapindex'
    }
    if (stack.length === 2 && stack[1] === (index ? 'sitemap' : 'url') && name === 'loc') loc = ''
    stack.push(name)
  })
  function text(value: string) {
    if (loc !== undefined && loc.length <= 2048) loc += value
  }
  parser.on('text', text)
  parser.on('cdata', text)
  parser.on('closetag', () => {
    if (loc !== undefined) {
      if (links.length >= remaining) overflow = true
      else links.push(loc.trim())
      loc = undefined
    }
    stack.pop()
  })
  parser.write(xml).close()
  return { index, links, overflow }
}

const topics = [
  /サイトマップ|\bsite[ -]?map\b/,
  /理念|方針|行動指針|価値観|パーパス|ミッション|ビジョン|バリュー|\b(?:philosophy|mission|vision|purpose|values?|mvv|principles|identity)\b/,
  /代表|社長|メッセージ|あいさつ|挨拶|\b(?:ceo|president|greetings?|message|topmessage|leadership)\b/,
  /沿革|社史|歩み|歴史|\b(?:history|heritage|milestones?|story)\b/,
  /統合報告|年次報告|中期|経営計画|経営戦略|\b(?:annual|integrated|strategy|plan|midterm|report)\b/,
  /投資家|株主|決算|\b(?:ir|investors?|financial|shareholders?)\b/,
  /会社|企業|概要|プロフィール|事業内容|\b(?:company|corporate|corp|about|aboutus|profile|overview|outline|business|organization)\b/,
  /サステナ|持続可能|社会的責任|\b(?:sustainability|csr|esg|governance)\b/,
]

function candidate(url: URL, anchor?: string) {
  const label = anchor ?? ''
  const path = decodeURIComponent(url.pathname)
  const title = (label + ' ' + path).normalize('NFKC').toLowerCase().replaceAll('_', ' ')
  const topic = topics.findIndex((pattern) => pattern.test(title))
  const pdf = /\.pdf$/i.test(path) || /\bpdf\b/.test(title)
  // A labelled attachment can live behind a numeric URL in a separate assets
  // directory. Trust the response type, never the extension, for extraction.
  if (topic < 0 && !(pdf && anchor !== undefined)) return
  const archive =
    /ニュース|プレスリリース|採用|\b(?:news|press|release|recruit|careers?|products?|events?|blog)\b/.test(
      title,
    )
  const year = Number(title.match(/(?:19|20)\d{2}/)?.[0])
  const score =
    (label ? 5 : 0) +
    (topic === 0 ? 12 : 0) +
    (pdf ? 2 : 0) -
    (archive ? 20 : 0) -
    (year ? Math.min(10, Math.max(0, new Date().getFullYear() - year)) : 0)
  return { url, label, topic, score, pdf }
}

type Candidate = NonNullable<ReturnType<typeof candidate>>

function resolveLink(raw: string, base: URL) {
  try {
    return companyTarget(raw, base)
  } catch {
    // Ignore inaccessible links without exposing the raw value.
  }
}

export async function crawlCompany(
  url: string,
  signal: AbortSignal,
  progress: (info: CompanyProgress) => void,
  pdf: (bytes: Buffer, signal: AbortSignal) => Promise<string> = extractCompanyPdf,
): Promise<{ pages: CompanyPage[]; summary: CompanySummary }> {
  const seed = target(url)
  return withSite(
    seed,
    signal,
    async (reader, lifetime) => {
      const summary: CompanySummary = {
        discovered: 1,
        read: 0,
        pdfs: 0,
        skipped: 0,
        sitemaps: 0,
        partial: false,
      }
      const report = (stage: CompanyProgress['stage'], current?: URL) => {
        const { discovered, read, pdfs, skipped } = summary
        progress({ stage, discovered, read, pdfs, skipped, ...(current && { current: current.pathname }) })
        lifetime.throwIfAborted()
      }
      const pages: CompanyPage[] = []
      const bodies = new Set<string>()
      const maps = new Set<string>()
      const queue: URL[] = []
      const known = new Set([seed.href])
      const visited = new Set<string>()
      const pending = new Map<string, Candidate>()
      const sampled = new Map<number, number>()
      let entries = 0

      function enqueue(raw: string, base: URL, label?: string, map = false) {
        const link = resolveLink(raw, base)
        if (!link || visited.has(link.href)) return
        if (map || /sitemap[^/]*\.xml(?:\.gz)?$/i.test(link.pathname)) {
          if (maps.has(link.href)) return
          if (maps.size < limits.company.sitemaps) {
            maps.add(link.href)
            queue.push(link)
          } else summary.partial = true
          return
        }
        if (
          /\.[a-z0-9]{1,8}$/i.test(link.pathname) &&
          !/\.(?:[sx]?html?|pdf|php|aspx?|jsp)$/i.test(link.pathname)
        )
          return
        known.add(link.href)
        summary.discovered = known.size
        const item = candidate(link, label)
        if (item && (!pending.has(link.href) || item.score > pending.get(link.href)!.score))
          pending.set(link.href, item)
      }

      // Favor different topics before visiting another year or translation of
      // the same report. Re-rank as new links appear in company and IR sections.
      function next() {
        let best: Candidate | undefined
        let highest = -Infinity
        for (const item of pending.values()) {
          const score =
            item.score - 10 * (sampled.get(item.topic) ?? 0) + (item.pdf && !summary.pdfs ? 6 : 0)
          if (score > highest) {
            best = item
            highest = score
          }
        }
        return best
      }

      async function read(requested: URL, label: string) {
        visited.add(requested.href)
        pending.delete(requested.href)
        const document = await reader.document(requested)
        const final = document.url
        if (final.href !== requested.href && visited.has(final.href)) {
          summary.skipped++
          return
        }
        visited.add(final.href)
        pending.delete(final.href)
        let name = label || decodeURIComponent(final.pathname.split('/').at(-1)!) || final.hostname
        let text: string
        let follow = false
        if (document.type === 'pdf') {
          try {
            text = await pdf(document.bytes, lifetime)
            if (!text.trim()) throw Error()
          } catch (error) {
            summary.unreadablePdfs = (summary.unreadablePdfs ?? 0) + 1
            throw error
          }
        } else {
          const info = await webDocument(document.page.text, lifetime, undefined, false, 'company')
          text = info.text
          name = info.title || name
          follow = !document.page.nofollow && !info.nofollow
          if (follow) {
            const base = info.base ? resolveLink(info.base, final) : final
            if (base) for (const { href, label } of info.anchorLinks ?? []) enqueue(href, base, label)
          } else summary.partial = true
        }
        lifetime.throwIfAborted()
        if (!text.trim() || bodies.has(text)) summary.skipped++
        else {
          bodies.add(text)
          pages.push({
            name:
              name
                .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
                .trim()
                .slice(0, 200)
                .replace(/\p{Cs}/gu, '') || final.hostname,
            url: final.href,
            text,
            kind: document.type,
          })
          summary.read++
          if (document.type === 'pdf') summary.pdfs++
        }
        return follow
      }

      report('discover', seed)
      const follow = await read(seed, '')
      if (follow) {
        for (const path of reader.sitemaps) enqueue(path, seed, undefined, true)
        if (!maps.size) enqueue('/sitemap.xml', seed, undefined, true)
      }
      // Navigation can point to an HTML sitemap that itself links to an XML
      // index. Drain newly discovered maps before choosing each document.
      for (let i = 1; i < limits.company.documents && !reader.stopped; i++) {
        while (queue.length && !reader.stopped) {
          if (entries >= limits.company.entries) {
            summary.partial = true
            queue.length = 0
            break
          }
          const map = queue.shift()!
          report('discover', map)
          try {
            const page = await reader.get(map, 'sitemap')
            if (page.nofollow) throw Error()
            const listing = locations(page.text, limits.company.entries - entries)
            summary.sitemaps++
            if (listing.overflow) summary.partial = true
            for (const link of listing.links) {
              if (++entries % 512 === 0) await setImmediate(undefined, { signal: lifetime })
              enqueue(link, map, undefined, listing.index)
            }
          } catch {
            lifetime.throwIfAborted()
            summary.skipped++
          }
        }
        if (reader.stopped) break
        const item = next()
        if (!item) break
        report('collect', item.url)
        sampled.set(item.topic, (sampled.get(item.topic) ?? 0) + 1)
        try {
          await read(item.url, item.label)
        } catch {
          lifetime.throwIfAborted()
          summary.skipped++
        }
      }
      if (!pages.length)
        throw new ReadIssue(
          '公開サイトから本文を読み取れませんでした。企業情報のページを指定してください。',
        )
      summary.partial ||= reader.stopped || summary.skipped > 0 || summary.discovered > summary.read
      report('collect')
      return { pages, summary }
    },
    'company',
  )
}

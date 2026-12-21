import { SaxesParser } from 'saxes'
import { setImmediate } from 'node:timers/promises'
import { limits } from './limits.ts'
import { companyResearch, companyTopic, type Topic } from './companyProfile.ts'
import { extractCompanyPdf, companyPdfIssue } from './narrativeSources.ts'
import type { CompanyDocumentReport, CompanyPage, CompanyProgress, CompanySummary } from './schema.ts'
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

// Keep the initial survey short so that nested document libraries still get
// room within the same per-site budget. Financial archives are useful after
// first-party explanations of purpose, strategy and value creation.
const priority: Record<Topic, number> = {
  home: 0,
  map: 35,
  overview: 52,
  company: 30,
  principles: 54,
  leadership: 46,
  history: 40,
  investors: 35,
  library: 36,
  strategy: 37,
  report: 36,
  valueCreation: 38,
  financial: 19,
  ai: 50,
  sustainability: 31,
  group: 20,
  business: 31,
  funding: 22,
  recruiting: 21,
  pricing: 16,
  examples: 19,
  news: 11,
  attachment: 9,
}
const irTopics = new Set<Topic>([
  'investors',
  'library',
  'strategy',
  'report',
  'valueCreation',
  'financial',
])
const survey = new Set<Topic>(['map', 'overview', 'company'])

function displayName(url: URL, label?: string) {
  return (
    (label || decodeURIComponent(url.pathname.split('/').at(-1)!) || url.hostname)
      .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
      .trim()
      .slice(0, 200)
      .replace(/\p{Cs}/gu, '') || url.hostname
  )
}

function sourceLink(url: URL, anchor?: string) {
  const label = anchor ?? ''
  const path = decodeURIComponent(url.pathname)
  const title = (label + ' ' + path).normalize('NFKC').toLowerCase().replaceAll('_', ' ')
  const pdf = /\.pdf$/i.test(path) || /\bpdf\b/.test(title)
  const heading = label && companyTopic(label)
  // Job listings often contain "strategy", "corporate" or "business" in
  // every title. Keep the hiring hub and pages that describe the company.
  if (
    /\/(?:careers?|jobs?)\/[^/]+/i.test(path) &&
    !/(?:culture|about|values?|mission|benefits|philosophy|vision|history|index|message|カルチャー|企業理念|会社紹介|価値観)/i.test(
      title,
    )
  )
    return
  const topic =
    (heading === 'overview' || heading === 'pricing' ? heading : companyTopic(title)) ??
    (/\/products?\/?$/i.test(path) ? 'business' : pdf && anchor !== undefined ? 'attachment' : undefined)
  if (!topic) return
  const depth = path.split('/').length - 2
  const archive = /ニュース|プレスリリース|\b(?:news|press|release|events?|blog|archives?)\b/.test(title)
  // Ignore individual posts in generic news archives unless the label
  // signals something of interest such as a funding or IPO announcement.
  if (topic === 'news' && !/\/(?:news|press|release|topics)\/?(?:index\.html?)?$/i.test(path) && !heading)
    return
  const language = /^\/(?:en|english|cn|zh)\//i.test(path)
  // A forward-looking plan's target year is not a publication date. Don't
  // use arbitrary numbers embedded in asset identifiers as a recency signal.
  const year = Number(title.match(/(?:^|[^\d])((?:19|20)\d{2})(?=[^\d]|$)/)?.[1])
  const age = topic === 'strategy' || !year ? 0 : Math.max(0, new Date().getFullYear() - year)
  // Give the actual plan and the latest integrated report priority over
  // supplementary downloads, even after reading the index in the same topic.
  const primaryReport =
    pdf &&
    (topic === 'strategy' ||
      (topic === 'report' && /統合(?:報告|レポート)|integrated[ -]?report/.test(title) && age <= 1))
  const score =
    priority[topic] +
    (primaryReport ? 18 : 0) +
    (/沿革|事業紹介|事業内容|事業概要|事業領域|会社概要|企業概要/.test(label) ? 12 : 0) +
    (/\/(?:history|milestones)\/?$/i.test(path) ? 5 : 0) +
    (label ? 5 : 0) +
    (pdf ? 4 : 0) -
    (archive && topic !== 'funding' && topic !== 'news' ? 18 : 0) -
    (language ? 6 : 0) -
    Math.min(6, depth) -
    Math.min(20, age * 3)
  return { url, label, topic, score, pdf }
}

type SourceLink = NonNullable<ReturnType<typeof sourceLink>>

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
  pdf: (
    bytes: Buffer,
    signal: AbortSignal,
    report: CompanyDocumentReport,
  ) => Promise<string> = extractCompanyPdf,
): Promise<{ pages: CompanyPage[]; summary: CompanySummary }> {
  const seed = target(url)
  return withSite(
    seed,
    signal,
    async (reader, lifetime) => {
      const documents: CompanyDocumentReport[] = []
      const summary: CompanySummary = {
        discovered: 1,
        read: 0,
        pdfs: 0,
        skipped: 0,
        sitemaps: 0,
        partial: false,
        documents,
      }
      const research = companyResearch()
      const report = (stage: CompanyProgress['stage'], current?: URL) => {
        const { discovered, read, pdfs, skipped, profile, plan } = summary
        progress({
          stage,
          discovered,
          read,
          pdfs,
          skipped,
          profile,
          plan,
          ...(current && { current: current.pathname }),
        })
        lifetime.throwIfAborted()
      }
      const pages: CompanyPage[] = []
      const bodies = new Set<string>()
      const maps = new Set<string>()
      const queue: URL[] = []
      const known = new Set([seed.href])
      const visited = new Set<string>()
      const pending = new Map<string, SourceLink>()
      const sampled = new Map<Topic, number>()
      const covered = new Set<Topic>()
      const external = new Map<string, string>()
      let entries = 0

      // Show a limited number of public *references* for manual review.
      // A reference never relaxes the same-origin policy, even for PDFs.
      function noteExternal(raw: string, base: URL, label: string) {
        if (external.size >= 6 || !/^(?:https:)?\/\//i.test(raw)) return
        try {
          const url = target(raw, base)
          if (url.origin === base.origin || url.search) return
          companyTarget(url.href, url)
          const item = sourceLink(url, label)
          if (item && irTopics.has(item.topic)) external.set(url.href, displayName(url, label))
        } catch {
          // Ignore unsafe/invalid destinations and never echo raw input.
        }
      }

      function enqueue(raw: string, base: URL, label?: string, map = false) {
        const link = resolveLink(raw, base)
        if (!link) {
          if (label !== undefined) noteExternal(raw, base, label)
          return
        }
        if (visited.has(link.href)) return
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
        const item = sourceLink(link, label)
        if (!item) return
        research.found.add(item.topic)
        if (!pending.has(link.href) || item.score > pending.get(link.href)!.score)
          pending.set(link.href, item)
      }

      // Compute topic weights once per decision, not once per sitemap entry.
      // Deep links from an IR index can outrank the next index in that topic.
      function next(
        stage: CompanyProgress['stage'],
        boosts: Partial<Record<Topic, number>>,
        omit?: Set<Topic>,
      ) {
        const weights = new Map<Topic, number>()
        for (const topic of research.found) {
          const attempts = sampled.get(topic) ?? 0
          const missing = !covered.has(topic)
          const bonus =
            stage === 'profile' && survey.has(topic) && !attempts
              ? 50
              : stage === 'refine' && missing
                ? 28
                : 0
          weights.set(topic, bonus + (boosts[topic] ?? 0) - attempts * (missing ? 8 : 17))
        }
        let best: SourceLink | undefined
        let highest = -Infinity
        for (const item of pending.values()) {
          if (omit?.has(item.topic)) continue
          const score = item.score + (weights.get(item.topic) ?? 0) + (item.pdf && !summary.pdfs ? 4 : 0)
          if (score > highest) {
            best = item
            highest = score
          }
        }
        return best
      }

      async function read(requested: URL, label: string, topic: Topic) {
        visited.add(requested.href)
        pending.delete(requested.href)
        const entry: CompanyDocumentReport = {
          name: displayName(requested, label),
          url: requested.href,
          status: 'failed',
          reason: '取得先の利用指定、応答形式または待ち時間を確認してください。',
        }
        documents.push(entry)
        try {
          const document = await reader.document(requested)
          const final = document.url
          if (final.href !== requested.href && visited.has(final.href)) {
            entry.status = 'skipped'
            entry.reason = '転送先はすでに取得済みです。'
            summary.skipped++
            return
          }
          visited.add(final.href)
          pending.delete(final.href)
          entry.url = final.href
          entry.kind = document.type
          entry.name = displayName(final, label)
          let text: string
          let follow = false
          if (document.type === 'pdf') {
            try {
              text = await pdf(document.bytes, lifetime, entry)
              if (!text.trim()) throw Error()
            } catch (error) {
              summary.unreadablePdfs = (summary.unreadablePdfs ?? 0) + 1
              entry.reason = companyPdfIssue(error)
              throw error
            }
          } else {
            const info = await webDocument(document.page.text, lifetime, undefined, false, 'company')
            text = info.text
            entry.name = displayName(final, info.title || label)
            follow = !document.page.nofollow && !info.nofollow
            if (follow) {
              const base = info.base ? resolveLink(info.base, final) : final
              if (base) for (const { href, label } of info.anchorLinks ?? []) enqueue(href, base, label)
            } else summary.partial = true
          }
          lifetime.throwIfAborted()
          if (!text.trim() || bodies.has(text)) {
            entry.status = 'skipped'
            entry.reason = text.trim()
              ? '取得済みの資料と本文が重複しています。'
              : '読める本文がありません。'
            summary.skipped++
          } else {
            bodies.add(text)
            const page = { name: entry.name, url: final.href, text, kind: document.type }
            pages.push(page)
            research.observe(page, topic)
            covered.add(topic)
            entry.status = 'read'
            delete entry.reason
            summary.read++
            if (document.type === 'pdf') summary.pdfs++
          }
          return follow
        } catch (error) {
          if (error instanceof ReadIssue) entry.reason = error.message
          else if (error instanceof Error && error.name === 'TimeoutError')
            entry.reason = '資料の取得が制限時間内に終わらず、巡回を停止しました。'
          else if (entry.kind === undefined)
            entry.reason = '取得先と通信できなかったため、巡回を停止しました。'
          throw error
        }
      }

      report('discover', seed)
      const follow = await read(seed, '', 'home')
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
        const { profile, plan, boosts } = research.assess()
        summary.profile = profile
        summary.plan = plan
        const stage =
          i === 1 ||
          (i <= 3 && [...survey].some((topic) => research.found.has(topic) && !sampled.has(topic)))
            ? 'profile'
            : i >= limits.company.documents - 6
              ? 'refine'
              : 'collect'
        const item = next(stage, boosts)
        if (!item) break
        report(stage, item.url)
        sampled.set(item.topic, (sampled.get(item.topic) ?? 0) + 1)
        try {
          await read(item.url, item.label, item.topic)
        } catch {
          lifetime.throwIfAborted()
          summary.skipped++
        }
      }
      if (!pages.length)
        throw new ReadIssue(
          '公開サイトから本文を読み取れませんでした。企業情報のページを指定してください。',
        )
      const { profile, plan, boosts } = research.assess()
      summary.profile = profile
      summary.plan = plan
      if (external.size) summary.externalLinks = Array.from(external, ([url, name]) => ({ url, name }))
      const omitted = new Set<Topic>()
      while (omitted.size < 6) {
        const item = next('refine', boosts, omitted)
        if (!item) break
        omitted.add(item.topic)
        documents.push({
          url: item.url.href,
          name: displayName(item.url, item.label),
          status: 'pending',
          reason: reader.stopped
            ? '取得先の応答により巡回を停止しました。'
            : '巡回件数の上限に達しました。',
        })
      }
      summary.partial ||=
        reader.stopped || summary.skipped > 0 || summary.discovered > summary.read || external.size > 0
      report(visited.size >= limits.company.documents - 6 ? 'refine' : 'collect')
      return { pages, summary }
    },
    'company',
  )
}

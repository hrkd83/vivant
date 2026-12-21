import type { CompanyNarrative, CompanyResearch, CompanyReview } from './schema.ts'
import { narrativeKeys, narrativeRules } from './narrative.ts'
import { extractCompanyPdf } from './narrativeSources.ts'
import { webDocument } from './webDocument.ts'
import { companyTarget, target, withSite } from './webTransport.ts'

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('調査内容を確認してください。')
}
function field(text: string, max: number) {
  check(typeof text === 'string' && text.length <= max && text.replace(/[\s\p{Cf}]/gu, ''))
  check(!/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/[\n\t\r]/g, '')))
  return text.trim()
}
function siteUrl(url: string) {
  const seed = target(field(url, 2048))
  check(!seed.search)
  return companyTarget(seed.href, seed)
}

export function checkedResearch(input: CompanyResearch, at: string): CompanyResearch {
  const seed = siteUrl(input.url)
  const source = (url: string) => companyTarget(target(field(url, 2048)).href, seed).href
  check(Array.isArray(input.profile) && input.profile.length <= 12)
  check(Array.isArray(input.strategy) && input.strategy.length <= 6)
  const profile = input.profile.map((item) => {
    const { confidence } = item
    check(['high', 'medium', 'low'].includes(confidence))
    return {
      label: field(item.label, 50),
      value: field(item.value, 200),
      confidence,
      evidence: field(item.evidence, 300),
      ...(item.url !== undefined && { url: source(item.url) }),
    }
  })
  check(new Set(profile.map((p) => p.label)).size === profile.length)
  const strategy = input.strategy.map((item) => {
    const { page } = item
    if (page !== undefined) check(Number.isSafeInteger(page) && page >= 1 && page <= 300)
    return {
      text: field(item.text, 300),
      quote: field(item.quote, 200),
      name: field(item.name, 200),
      url: source(item.url),
      ...(page !== undefined && { page }),
    }
  })
  return {
    url: seed.href,
    profile,
    strategy,
    reviewedAt: at,
    ...(input.scope !== undefined && input.scope !== '' && { scope: field(input.scope, 200) }),
  }
}

type Reference = { field: string; quote: string; page?: number }
type Document = { name: string; url: string; refs: Reference[] }

export function reviewSources(value: CompanyNarrative) {
  const seed = siteUrl(value.research!.url)
  const sources = new Map<string, Document>()
  function include(name: string, url: string, ref: Reference) {
    try {
      const link = companyTarget(target(url).href, seed).href
      const doc = sources.get(link) ?? { name, url: link, refs: [] }
      doc.refs.push(ref)
      sources.set(link, doc)
    } catch {
      // Ordinary uploads and references to other sites are outside this consent.
    }
  }
  for (const item of value.sources ?? []) {
    if (!item.url || !item.kind) continue
    for (const key of narrativeKeys) {
      const quote = item.quotes[key]
      if (quote)
        include(item.name, item.url, { field: narrativeRules[key].title, quote, page: item.pages?.[key] })
    }
  }
  for (const item of value.research!.strategy)
    include(item.name, item.url, { field: '経営戦略', quote: item.quote, page: item.page })
  return { seed, sources: [...sources.values()] }
}

export function changedReferences(body: string, refs: Reference[]) {
  const normalize = (s: string) => s.normalize('NFC').replace(/\s+/g, '')
  const pages = body.split('\f').map(normalize)
  return [
    ...new Set(
      refs
        .filter(({ quote, page }) => {
          const sample = normalize(quote)
          return page ? !pages[page - 1]?.includes(sample) : !pages.some((p) => p.includes(sample))
        })
        .map((r) => r.field),
    ),
  ]
}

// Deliberately avoid OCR, inference or storing the fetched content on a review.
export async function reviewCompany(value: CompanyNarrative, signal: AbortSignal): Promise<CompanyReview> {
  const { seed, sources } = reviewSources(value)
  const items: CompanyReview['items'] = []
  if (!sources.length) return { items }
  return withSite(
    seed,
    signal,
    async (site, lifetime) => {
      for (const { name, url, refs } of sources) {
        try {
          if (site.stopped) throw Error()
          const doc = await site.document(new URL(url))
          const body =
            doc.type === 'pdf'
              ? await extractCompanyPdf(doc.bytes, lifetime)
              : (await webDocument(doc.page.text, lifetime, undefined, false, 'company')).text
          if (!body.trim()) throw Error()
          const fields = changedReferences(body, refs)
          items.push({ name, url, status: fields.length ? 'changed' : 'same', fields })
        } catch {
          lifetime.throwIfAborted()
          items.push({ name, url, status: 'unavailable', fields: [] })
        }
      }
      return { items }
    },
    'company',
  )
}

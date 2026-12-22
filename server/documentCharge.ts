import { serviceOperations } from './azureServices.ts'
import { limits } from './limits.ts'
import type { OfficialRate } from './schema.ts'

export type DocumentModel = 'read' | 'layout'
export type DocumentPlan = { model: DocumentModel; pages: string }
export const firstPages = '1-' + limits.company.ocrPages

// The requested range is an upper bound. Count the pages Azure actually
// analyzed, including blank pages, independently of any usable OCR text.
export function analyzedPages(result: unknown, plan: DocumentPlan) {
  const data = result as { modelId?: unknown; pages?: unknown } | undefined
  const pages = data?.pages
  if (
    (data?.modelId !== undefined && data.modelId !== 'prebuilt-' + plan.model) ||
    !Array.isArray(pages) ||
    !pages.length ||
    pages.length > limits.company.ocrPages
  )
    return
  const selected = plan.pages === firstPages ? undefined : new Set(plan.pages.split(',').map(Number))
  let previous = 0
  for (const page of pages) {
    const n = page?.pageNumber
    if (
      !Number.isSafeInteger(n) ||
      n <= previous ||
      n > limits.company.ocrPages ||
      (selected && !selected.has(n))
    )
      return
    previous = n
  }
  return pages.length
}

export function documentCharge(
  model: DocumentModel | null,
  pages: number | null | undefined,
  rates: OfficialRate[],
  at: number,
) {
  if (!pages || !Number.isSafeInteger(pages) || pages < 1 || pages > limits.company.ocrPages) return
  if (model !== 'read' && model !== 'layout') return
  const meter = model === 'read' ? 'S0 Read Pages' : 'S0 Pre-built Pages'
  const rate = rates.find(
    (r) =>
      r.model === serviceOperations.read.id &&
      r.region === 'eastus2' &&
      r.meter === meter &&
      r.unit === '1K' &&
      Date.parse(r.effective) <= at,
  )
  if (rate && Number.isFinite(rate.yen) && rate.yen > 0) return (rate.yen * pages) / 1000
}

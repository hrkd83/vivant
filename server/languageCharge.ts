import { serviceOperations } from './azureServices.ts'
import type { OfficialRate } from './schema.ts'

export const languageLimits = { documents: 5, characters: 3000 }
const recordSize = 1000
const maxRecords = languageLimits.documents * Math.ceil(languageLimits.characters / recordSize)
const characters = new Intl.Segmenter('ja', { granularity: 'grapheme' })

// Match successful results to the exact excerpts sent. A failed document
// contributes no records, but a successful extraction can have no phrases.
export function languageRecords(documents: { id: string; text: string }[], reply: unknown) {
  const data = reply as
    { kind?: unknown; error?: unknown; results?: { documents?: unknown; errors?: unknown } } | undefined
  const successes = data?.results?.documents
  const errors = data?.results?.errors ?? []
  if (
    data?.error !== undefined ||
    (data?.kind !== undefined && data.kind !== 'KeyPhraseExtractionResults') ||
    !Array.isArray(successes) ||
    !successes.length ||
    !Array.isArray(errors) ||
    successes.length + errors.length !== documents.length
  )
    return
  const remaining = new Map(documents.map((d) => [d.id, d.text]))
  for (const failure of errors) {
    if (!failure?.error || !remaining.delete(failure.id)) return
  }
  let records = 0
  for (const result of successes) {
    const text = remaining.get(result?.id)
    if (
      !text ||
      result.error !== undefined ||
      !Array.isArray(result.keyPhrases) ||
      result.keyPhrases.some((p: unknown) => typeof p !== 'string')
    )
      return
    remaining.delete(result.id)
    // Azure Language measures text elements (StringInfo.LengthInTextElements).
    let length = 0
    for (const _ of characters.segment(text)) length++
    records += Math.ceil(length / recordSize)
  }
  return records
}

export function isLanguageRate(rate: OfficialRate) {
  return (
    rate.model === serviceOperations.language.id &&
    rate.kind === 'other' &&
    rate.region === 'eastus2' &&
    rate.meter === 'Standard Text Records' &&
    rate.unit === '1K' &&
    Number.isFinite(rate.yen) &&
    rate.yen > 0
  )
}

export function languageCharge(records: number | undefined | null, rates: OfficialRate[], at: number) {
  if (!records || !Number.isSafeInteger(records) || records < 1 || records > maxRecords) return
  const rate = rates.find((r) => isLanguageRate(r) && Date.parse(r.effective) <= at)
  if (rate) return (rate.yen * records) / 1000
}

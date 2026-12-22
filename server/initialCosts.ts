import { serviceOperations } from './azureServices.ts'
import { definitions } from './modelCatalog.ts'
import { documentCharge, type DocumentModel } from './documentCharge.ts'
import { isLanguageRate, languageCharge } from './languageCharge.ts'
import { charge } from './modelRegistry.ts'
import type { Query } from './ledger.ts'
import type { CostSummary, CostTotal, OfficialRate, Session } from './schema.ts'

const textModels = new Set(definitions.filter((m) => m.kind === 'text').map((m) => m.id))
const documents = serviceOperations.read.id
const language = serviceOperations.language.id

// Only retain metering quantities. False distinguishes an invalid measurement
// from a legacy row, for which there was no cache breakdown column at all.
export type InitialTokens = { cached_tokens: number; cache_write_tokens: number } | false
export function initialTokens(model: string, usage?: Record<string, unknown>): InitialTokens | undefined {
  if (!textModels.has(model)) return
  const parts = usage?.input_tokens_details as Record<string, unknown> | undefined
  const read = parts?.cached_tokens ?? 0
  const write = parts?.cache_write_tokens ?? 0
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  if (
    !valid(usage?.input_tokens) ||
    !valid(usage.output_tokens) ||
    !valid(read) ||
    !valid(write) ||
    read + write > usage.input_tokens
  )
    return false
  return { cached_tokens: read, cache_write_tokens: write }
}

type Row = {
  model: string
  target: string
  phase: string
  reference: string
  at: Date
  month: boolean
  input: number
  output: number
  seconds: number
  characters: number
  documentModel: DocumentModel | null
  documentPages: number | null
  languageRecords: number | null
  tokens: InitialTokens | null
}

function estimate(row: Row, rates: OfficialRate[]) {
  const at = new Date(row.at).getTime()
  const { model, seconds, characters, tokens } = row
  if (model === documents) return documentCharge(row.documentModel, row.documentPages, rates, at)
  if (model === language) return languageCharge(row.languageRecords, rates, at)
  if (textModels.has(model)) {
    // Earlier versions also mapped missing output to zero. Don't guess which
    // of those rows represented a genuine zero-token completion.
    if (tokens === false || (tokens === null && !row.output)) return
    return charge(
      model,
      {
        input_tokens: row.input,
        output_tokens: row.output,
        input_tokens_details: tokens ?? undefined,
      },
      rates,
      at,
    )
  }
  const speech = model === serviceOperations.tts.id
  if (!speech && model !== serviceOperations.stt.id && !/^gpt-live-\d+(?:\.\d+)?$/.test(model)) return
  const quantity = speech ? characters : seconds
  if (!Number.isFinite(quantity) || quantity <= 0) return
  const meter = rates.find(
    (r) => r.model === model && r.unit === (speech ? '1M' : '1 Hour') && Date.parse(r.effective) <= at,
  )
  if (meter) return (quantity * meter.yen) / (speech ? 1e6 : 3600)
}

// This projection is exclusively for the dashboard. Budget guards, model
// selection and board comparisons still see the original, immutable ledger.
export async function addInitialEstimates(q: Query, costs: CostSummary, state: Session) {
  const reviews = state.assignments
    .find((j) => j.presetId === 'prices')
    ?.results.filter(
      (r) => r.priceReview && r.quality?.length === 2 && r.quality.every((c) => c.status === 'pass'),
    )
  const first = reviews?.find((r) => r.priceReview!.initial)
  // Older price lists may lack these services. Use only the first accepted
  // list with the relevant meter, independently for each service.
  const initial = {
    review: first,
    rates: first?.priceReview?.rows.map((r) => r.current) ?? state.setupRates?.data,
  }
  function firstWith(matches: (rate: OfficialRate) => boolean) {
    const review = reviews?.findLast((r) => r.priceReview!.rows.some((entry) => matches(entry.current)))
    const rates = (review?.priceReview?.rows.map((r) => r.current) ?? state.setupRates?.data)?.filter(
      matches,
    )
    return { review, rates }
  }
  const documentSource = firstWith((rate) => rate.model === documents)
  const languageSource = firstWith(isLanguageRate)
  const { rows } = await q<Row>(
    `
    SELECT model,target,phase,reference,at,seconds,characters::float8 AS characters,
           document_model AS "documentModel",document_pages AS "documentPages",
           language_records AS "languageRecords",
           input_tokens::float8 AS input,output_tokens::float8 AS output,initial_tokens AS tokens,
           at >= (date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo') AS month
      FROM vivant_usage
     WHERE yen IS NULL AND web_requests=0 AND web_yen IS NULL
       AND (rate_date='' OR model IN ($1,$2))
       AND (model<>$1 OR document_pages IS NOT NULL)
       AND (model<>$2 OR language_records IS NOT NULL)`,
    [documents, language],
  )
  const references = new Map(costs.byReference?.map((group) => [group.key, group]))
  for (const row of rows) {
    const { review, rates } =
      row.model === documents ? documentSource : row.model === language ? languageSource : initial
    if (review && !(new Date(row.at).getTime() <= Date.parse(review.at))) continue
    const yen = rates && estimate(row, rates)
    const groups: (CostTotal | undefined)[] = [
      costs.total,
      row.month ? costs.month : undefined,
      costs.byModel.find((g) => g.key === row.model),
      costs.byPhase.find((g) => g.key === row.phase),
      costs.byJob.find((g) => g.key === row.target),
      row.phase === '業務実行' ? references.get(row.reference) : undefined,
      costs.recent.find(
        (g) => g.reference === row.reference && g.target === row.target && g.phase === row.phase,
      ),
    ]
    for (const group of groups) {
      if (
        !group ||
        group.unpriced <=
          (group.awaitingRates ?? 0) +
            (group.missingDocumentPages ?? 0) +
            (group.missingLanguageRecords ?? 0)
      )
        continue
      if (!rates?.length) group.awaitingRates = (group.awaitingRates ?? 0) + 1
      else if (yen !== undefined && Number.isFinite(yen) && yen > 0) {
        const extra = (group.initialEstimate ??= { calls: 0, yen: 0, assumedUncached: 0 })
        extra.calls++
        extra.yen += yen
        if (textModels.has(row.model) && row.tokens === null) extra.assumedUncached++
        group.unpriced--
        group.yen += yen
      }
    }
  }
}

import { AsyncLocalStorage } from 'node:async_hooks'
import { charge, currentRates, pricedAt } from './modelRegistry.ts'
import { assetCharge } from './assetCharge.ts'
import { pluginOperation } from './pluginBindings.ts'
import { documentCharge, type DocumentModel } from './documentCharge.ts'
import { languageCharge } from './languageCharge.ts'
import { serviceOperations } from './azureServices.ts'
import { addInitialEstimates, initialTokens, type InitialTokens } from './initialCosts.ts'
import type { Command, CostSummary, CostTotal, Session } from './schema.ts'
import type { Database, Query } from './ledger.ts'

type Context = { target: string; phase: string; reference: string }
type Entry = Context & {
  event: string
  model: string
  yen?: number
  input: number
  output: number
  seconds: number
  characters: number
  documentModel?: DocumentModel
  documentPages?: number
  languageRecords?: number
  initialTokens?: InitialTokens
  // Undefined for non-search calls. Null means a provider search was
  // observed without a trustworthy billable request count.
  webRequests?: number | null
  webYen?: number
  rateDate: string
  at: string
}
type Sink = (entry: Entry) => Promise<void>
const context = new AsyncLocalStorage<Context>()
// Each scheduled run has its own live guard, including subordinate cost scopes.
// Abort further calls as soon as usage is known, even within a multi-turn step.
const spending = new AsyncLocalStorage<(yen?: number) => void>()
export function guardSpending<T>(account: (yen?: number) => void, run: () => T) {
  return spending.run(account, run)
}
let sink: Sink | undefined
export function recordCharges(write?: Sink) {
  sink = write
}
const pending = new Set<Promise<void>>()
export const flushCharges = () => Promise.all([...pending])
export function costScope<T>(scope: Partial<Context>, run: () => T) {
  const parent = context.getStore()
  return context.run(
    {
      target: scope.target ?? parent?.target ?? 'platform',
      phase: scope.phase ?? parent?.phase ?? '連絡官',
      reference: scope.reference ?? parent?.reference ?? crypto.randomUUID(),
    },
    run,
  )
}
export function commandPhase(cmd: Command) {
  switch (cmd.action) {
    case 'approve':
      return '開始審議'
    case 'reviewBoard':
      return '日次審議'
    case 'reviewPortfolio':
    case 'resolvePortfolio':
      return '週次審議'
    case 'trial':
      return '試行後審議'
    case 'run':
      return '業務実行'
    case 'intake':
    case 'design':
    case 'nameTeam':
    case 'nameJob':
      return '設計'
    case 'narrative':
      return '企業情報'
    default:
      return '連絡官'
  }
}

type Metering = Partial<
  Pick<
    Entry,
    | 'input'
    | 'output'
    | 'seconds'
    | 'characters'
    | 'documentModel'
    | 'documentPages'
    | 'languageRecords'
    | 'webRequests'
    | 'webYen'
    | 'initialTokens'
  >
>
function save(model: string, yen: number | undefined, metering: Metering, voice?: Context) {
  if (!sink) return
  const scope = voice ??
    context.getStore() ?? { target: 'platform', phase: '連絡官', reference: crypto.randomUUID() }
  const record = {
    ...scope,
    event: voice?.reference ?? crypto.randomUUID(),
    model,
    at: new Date().toISOString(),
    yen,
    input: 0,
    output: 0,
    seconds: 0,
    characters: 0,
    ...metering,
    rateDate: pricedAt(),
  }
  const guard = spending.getStore()
  if (guard) {
    const { webRequests, webYen } = metering
    const unknown = yen === undefined || webRequests === null || (webRequests && webYen === undefined)
    guard(unknown ? undefined : yen! + (webYen ?? 0))
  }
  const writing = sink(record).catch(() => {
    guard?.(undefined)
    console.error('モデルの使用量を記録できませんでした。')
  })
  pending.add(writing)
  void writing.finally(() => pending.delete(writing))
  return writing
}
const whole = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0)
export function captureUsage(model: string, raw: unknown, webRequests?: number | null) {
  if (!sink) return
  const u = raw as Record<string, unknown> | undefined
  const input = whole(u?.input_tokens ?? u?.prompt_tokens)
  const output = whole(u?.output_tokens ?? u?.completion_tokens)
  let yen: number | undefined
  const api = pluginOperation(model)
  if (api === 'embedding' || api === 'image') yen = assetCharge(model, raw)
  else if (u) yen = charge(model, u)
  const metering: Metering = { input, output }
  if (!pricedAt()) metering.initialTokens = initialTokens(model, u)
  if (webRequests === undefined) return save(model, yen, metering)
  const price = currentRates().find(
    (r) =>
      r.model === 'web-iq:search' &&
      r.unit === '1K' &&
      r.meter === 'Web Transactions' &&
      Date.parse(r.effective) <= Date.now(),
  )
  const webYen = price && webRequests !== null ? (price.yen * webRequests) / 1000 : undefined
  return save(model, yen, { ...metering, webRequests, webYen })
}
export function captureDocument(documentModel: DocumentModel, documentPages?: number) {
  const yen = documentCharge(documentModel, documentPages, currentRates(), Date.now())
  return save(serviceOperations.read.id, yen, { documentModel, documentPages })
}
export function captureLanguage(languageRecords?: number) {
  const yen = languageCharge(languageRecords, currentRates(), Date.now())
  return save(serviceOperations.language.id, yen, { languageRecords })
}
export function captureSpeech(model: 'speech:tts' | 'speech:stt', quantity?: number) {
  if (!quantity || quantity <= 0 || !Number.isFinite(quantity)) quantity = undefined
  const audio = model === 'speech:stt'
  const unit = currentRates().find((r) => r.model === model && r.unit === (audio ? '1 Hour' : '1M'))?.yen
  const yen = quantity && unit !== undefined ? (quantity * unit) / (audio ? 3600 : 1e6) : undefined
  return save(model, yen, audio ? { seconds: quantity ?? 0 } : { characters: quantity ?? 0 })
}
export async function captureDuration(model: string, seconds: number, target?: string, reference?: string) {
  if (!Number.isFinite(seconds) || seconds <= 0) return
  const price = currentRates().find((r) => r.model === model && r.unit === '1 Hour')?.yen
  await save(
    model,
    price !== undefined ? (price * seconds) / 3600 : undefined,
    { seconds },
    {
      phase: '音声通話',
      target: target ?? 'platform',
      reference: reference ?? crypto.randomUUID(),
    },
  )
}

export async function initializeUsage(q: Query) {
  await q(
    'CREATE TABLE IF NOT EXISTS vivant_usage_start(singleton boolean PRIMARY KEY CHECK(singleton),since timestamptz NOT NULL DEFAULT clock_timestamp())',
  )
  await q('INSERT INTO vivant_usage_start(singleton) VALUES(true) ON CONFLICT DO NOTHING')
  await q(`CREATE TABLE IF NOT EXISTS vivant_usage(
    event text PRIMARY KEY, at timestamptz NOT NULL, reference text NOT NULL, target text NOT NULL,
    phase text NOT NULL, model text NOT NULL, yen numeric, input_tokens bigint NOT NULL, output_tokens bigint NOT NULL,
    seconds double precision NOT NULL, characters bigint NOT NULL, rate_date text NOT NULL)`)
  await q(
    'ALTER TABLE vivant_usage ADD COLUMN IF NOT EXISTS web_requests bigint DEFAULT 0, ADD COLUMN IF NOT EXISTS web_yen numeric, ADD COLUMN IF NOT EXISTS initial_tokens jsonb',
  )
  await q(
    'ALTER TABLE vivant_usage ADD COLUMN IF NOT EXISTS document_model text, ADD COLUMN IF NOT EXISTS document_pages integer',
  )
  await q('ALTER TABLE vivant_usage ADD COLUMN IF NOT EXISTS language_records integer')
  await q('CREATE INDEX IF NOT EXISTS vivant_usage_ref ON vivant_usage(reference,phase)')
  await q('CREATE INDEX IF NOT EXISTS vivant_usage_target ON vivant_usage(target,at DESC)')
}
const webUnknown = 'web_requests IS NULL OR (web_requests > 0 AND web_yen IS NULL)'
// Count each Responses call once even when it incurred several search
// transactions. Keep the known subtotal when either meter is missing.
const sum = `(COALESCE(SUM(yen),0)+COALESCE(SUM(web_yen),0))::float8 AS yen,COUNT(*)::int AS calls,
  COUNT(*) FILTER (WHERE yen IS NULL OR ${webUnknown})::int AS unpriced,
  COUNT(*) FILTER (WHERE ${webUnknown})::int AS "webSearchUnpriced",
  COALESCE(SUM(web_requests),0)::float8 AS "webSearchRequests",
  COALESCE(SUM(web_yen),0)::float8 AS "webSearchYen",
  COALESCE(SUM(document_pages) FILTER (WHERE document_model='read'),0)::float8 AS "documentReadPages",
  COALESCE(SUM(document_pages) FILTER (WHERE document_model='layout'),0)::float8 AS "documentLayoutPages",
  COUNT(*) FILTER (WHERE model='${serviceOperations.read.id}' AND document_pages IS NULL AND yen IS NULL)::int AS "missingDocumentPages",
  COALESCE(SUM(language_records),0)::float8 AS "languageRecords",
  COUNT(*) FILTER (WHERE model='${serviceOperations.language.id}' AND language_records IS NULL AND yen IS NULL)::int AS "missingLanguageRecords",
  COALESCE(SUM(input_tokens),0)::float8 AS "inputTokens",COALESCE(SUM(output_tokens),0)::float8 AS "outputTokens",
  COALESCE(SUM(seconds),0)::float8 AS seconds`
export function usageStore(db: Database) {
  return {
    write: (e: Entry) =>
      db.transaction(async (q) => {
        await q(
          `INSERT INTO vivant_usage(event,at,reference,target,phase,model,yen,input_tokens,output_tokens,seconds,characters,rate_date,web_requests,web_yen,initial_tokens,document_model,document_pages,language_records)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18) ON CONFLICT DO NOTHING`,
          [
            e.event,
            e.at,
            e.reference,
            e.target,
            e.phase,
            e.model,
            e.yen ?? null,
            e.input,
            e.output,
            e.seconds,
            e.characters,
            e.rateDate,
            e.webRequests === undefined ? 0 : e.webRequests,
            e.webYen ?? null,
            e.initialTokens === undefined ? null : JSON.stringify(e.initialTokens),
            e.documentModel ?? null,
            e.documentPages ?? null,
            e.languageRecords ?? null,
          ],
        )
      }),
    async forReference(id: string) {
      await flushCharges()
      return db.transaction(
        async (q) =>
          (await q<CostTotal>('SELECT ' + sum + ' FROM vivant_usage WHERE reference=$1', [id])).rows[0],
      )
    },
    async forJob(id: string) {
      await flushCharges()
      return db.transaction(async (q) => {
        const row = (await q<CostTotal>('SELECT ' + sum + ' FROM vivant_usage WHERE target=$1', [id]))
          .rows[0]
        return row.calls ? row : undefined
      })
    },
    async summary(display?: Session): Promise<CostSummary> {
      await flushCharges()
      return db.transaction(async (q) => {
        const start = (await q<{ since: Date }>('SELECT since FROM vivant_usage_start')).rows[0]
        const total = (where = '') =>
          q<CostTotal>('SELECT ' + sum + ' FROM vivant_usage ' + where).then((r) => r.rows[0])
        const groups = (key: 'target' | 'phase' | 'model') =>
          q<CostTotal & { key: string }>(
            'SELECT ' +
              key +
              ' AS key,' +
              sum +
              ' FROM vivant_usage GROUP BY ' +
              key +
              ' ORDER BY yen DESC',
          ).then((r) => r.rows)
        const recent = await q<CostTotal & { reference: string; target: string; phase: string; at: Date }>(
          'SELECT reference,target,phase,MAX(at) AS at,' +
            sum +
            ' FROM vivant_usage GROUP BY reference,target,phase ORDER BY MAX(at) DESC LIMIT 60',
        )
        const summary = {
          since: new Date(start.since).toISOString(),
          total: await total(),
          month: await total(
            "WHERE at >= (date_trunc('month',now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo')",
          ),
          byReference: (
            await q<CostTotal & { key: string }>(
              'SELECT reference AS key,' +
                sum +
                " FROM vivant_usage WHERE phase='業務実行' GROUP BY reference",
            )
          ).rows,
          byJob: await groups('target'),
          byPhase: await groups('phase'),
          byModel: await groups('model'),
          recent: recent.rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() })),
        }
        if (display && summary.total.unpriced) await addInitialEstimates(q, summary, display)
        return summary
      })
    },
  }
}

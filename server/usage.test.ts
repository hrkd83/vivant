import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { openLedger } from './ledger.ts'
import { languageCharge } from './languageCharge.ts'
import { currentRates, pricedAt, publishRates } from './modelRegistry.ts'
import type { OfficialRate, Session } from './schema.ts'
import {
  captureDocument,
  captureDuration,
  captureLanguage,
  captureSpeech,
  captureUsage,
  commandPhase,
  costScope,
  flushCharges,
  recordCharges,
} from './usage.ts'

const luna = 'gpt-6-luna'
const decision = 'microsoft-decision-1.1'
const embedding = 'text-embedding-3-small'
const image = 'gpt-image-2.5-flare'
const live = 'gpt-live-1'
const withoutAnalysis = {
  documentReadPages: 0,
  documentLayoutPages: 0,
  missingDocumentPages: 0,
  languageRecords: 0,
  missingLanguageRecords: 0,
}
const withoutSearch = { ...withoutAnalysis, webSearchRequests: 0, webSearchUnpriced: 0, webSearchYen: 0 }

// Deliberately simple unit prices. These tests do not depend on a live price feed or a currency quote.
function rate(
  model: string,
  kind: OfficialRate['kind'],
  yen: number,
  meter: string = kind,
  unit = '1M',
): OfficialRate {
  return {
    model,
    kind,
    meterId: crypto.randomUUID(),
    meter,
    unit,
    region: 'eastus2',
    effective: '2023-01-01T00:00:00Z',
    yen,
    ...(model.startsWith('speech:') || unit === '1 Hour'
      ? {}
      : { perMillion: unit === '1K' ? yen * 1000 : yen }),
  }
}
const rates = [
  rate(luna, 'input', 1000),
  rate(luna, 'cacheRead', 100),
  rate(luna, 'cacheWrite', 2000),
  rate(luna, 'output', 3000),
  rate(decision, 'input', 500),
  rate(embedding, 'input', 1, 'text-embedding-3-small-glbl Tokens', '1K'),
  rate(image, 'other', 1000, 'Image-2.5-flare txt inp Gl 1M Tokens'),
  rate(image, 'other', 2000, 'Image-2.5-flare img opt Gl 1M Tokens'),
  rate(live, 'other', 3600, 'Live 1 Gl Unit', '1 Hour'),
  rate('speech:stt', 'other', 360, 'S1 Speech To Text', '1 Hour'),
  rate('speech:tts', 'other', 1750, 'S1 Neural Text To Speech Characters'),
]
async function setup(t: TestContext) {
  const oldRates = currentRates()
  const oldDate = pricedAt()
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(async () => {
    await flushCharges()
    recordCharges()
    publishRates(oldRates, oldDate)
    await db.close()
  })
  publishRates(rates, '2024-01-01')
  recordCharges(db.usage.write)
  return db.usage
}

test('トークン料金はキャッシュ分を二重計上せず、Decision・埋め込み・画像の従量料金も同じ業務に集約する', async (t) => {
  const usage = await setup(t)
  const initial = await usage.summary()
  assert.equal(initial.total.calls, 0)
  assert.ok(Number.isFinite(Date.parse(initial.since)))
  costScope({ target: 'job-A', phase: '試行', reference: 'trial-A' }, () => {
    // 700 input + 200 cache reads + 100 cache writes + 500 output = 2.42 yen.
    captureUsage(luna, {
      input_tokens: 1000,
      output_tokens: 500,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
    })
    captureUsage(decision, { input_tokens: 2000 })
    captureUsage(embedding, { prompt_tokens: 2000, total_tokens: 2000 })
    captureUsage(image, {
      input_tokens: 100,
      output_tokens: 200,
      total_tokens: 300,
      input_tokens_details: { text_tokens: 100, image_tokens: 0 },
    })
  })
  // summary() itself must wait for the asynchronous writes.
  const paid = await usage.summary()
  assert.equal(paid.since, initial.since)
  assert.deepEqual(paid.total, {
    ...withoutSearch,
    calls: 4,
    unpriced: 0,
    yen: 5.92,
    inputTokens: 5100,
    outputTokens: 700,
    seconds: 0,
  })
  assert.deepEqual(paid.byJob, [{ key: 'job-A', ...paid.total }])
  assert.deepEqual(paid.byPhase, [{ key: '試行', ...paid.total }])
  assert.deepEqual(Object.fromEntries(paid.byModel.map((r) => [r.key, r.yen])), {
    [luna]: 2.42,
    [decision]: 1,
    [embedding]: 2,
    [image]: 0.5,
  })
  assert.equal(paid.recent.length, 1)
  assert.equal(paid.recent[0].reference, 'trial-A')
  assert.equal(paid.recent[0].yen, paid.total.yen)
  assert.ok(Number.isFinite(Date.parse(paid.recent[0].at)))
})

test('並行する二つのコマンドと入れ子の工程の間で、業務・フェーズ・実行IDを混在させない', async (t) => {
  const usage = await setup(t)
  const design = { action: 'design', model: luna, target: 'job-A' } as const
  const run = { action: 'run', text: '実行用', target: 'job-B' } as const
  await Promise.all([
    costScope({ target: design.target, phase: commandPhase(design), reference: 'request-A' }, async () => {
      await setImmediate()
      await costScope({ phase: commandPhase({ action: 'approve', target: design.target }) }, async () => {
        await setImmediate()
        captureUsage(decision, { input_tokens: 2000 })
      })
      captureUsage(luna, { input_tokens: 1000, output_tokens: 1000 })
    }),
    costScope({ target: run.target, phase: commandPhase(run), reference: 'request-B' }, async () => {
      captureUsage(embedding, { prompt_tokens: 1000 })
      await setImmediate()
      captureUsage(luna, { input_tokens: 2000, output_tokens: 1000 })
    }),
  ])
  captureUsage(decision, { input_tokens: 1000 })
  const result = await usage.summary()
  assert.equal(result.total.calls, 5)
  assert.equal(result.total.yen, 11.5)
  assert.deepEqual(Object.fromEntries(result.byJob.map((g) => [g.key, g.yen])), {
    'job-A': 5,
    'job-B': 6,
    platform: 0.5,
  })
  assert.deepEqual(Object.fromEntries(result.byPhase.map((g) => [g.key, g.yen])), {
    設計: 4,
    開始審議: 1,
    業務実行: 6,
    連絡官: 0.5,
  })
  assert.deepEqual(result.byReference, [
    {
      ...withoutSearch,
      key: 'request-B',
      calls: 2,
      unpriced: 0,
      yen: 6,
      inputTokens: 3000,
      outputTokens: 1000,
      seconds: 0,
    },
  ])
  assert.deepEqual(
    result.recent
      .filter((x) => x.target !== 'platform')
      .map(({ reference, target, phase, calls, yen }) => [reference, target, phase, calls, yen])
      .sort(),
    [
      ['request-A', 'job-A', '設計', 1, 4],
      ['request-A', 'job-A', '開始審議', 1, 1],
      ['request-B', 'job-B', '業務実行', 2, 6],
    ].sort(),
  )
  const fallback = result.recent.find((x) => x.target === 'platform')!
  assert.ok(fallback.reference && !['request-A', 'request-B'].includes(fallback.reference))
})

test('通話終了の重複を一件に保ち、秒数と文字数を別々に課金し、料金不明の呼び出しも記録する', async (t) => {
  const usage = await setup(t)
  await Promise.all([
    captureDuration(live, 12.5, 'job-A', 'call-A'),
    captureDuration(live, 12.5, 'job-A', 'call-A'),
  ])
  await captureDuration(live, 90, 'job-A', 'call-A')
  await captureDuration(live, 0, 'job-A', 'empty')
  await captureDuration(live, NaN, 'job-A', 'invalid')
  await captureDuration('unpriced-live', 2.5, 'job-B', 'call-B')
  costScope({ target: 'job-A', phase: '業務実行', reference: 'work-A' }, () => {
    captureSpeech('speech:stt', 1800.5)
    captureSpeech('speech:tts', 1000)
    captureUsage(luna, undefined)
    captureUsage('unpriced-text', { input_tokens: 123, output_tokens: 7 })
  })
  const result = await usage.summary()
  assert.deepEqual(result.total, {
    ...withoutSearch,
    calls: 6,
    unpriced: 3,
    yen: 194.3,
    inputTokens: 123,
    outputTokens: 7,
    seconds: 1815.5,
  })
  const calls = result.byPhase.find((g) => g.key === '音声通話')!
  assert.deepEqual([calls.calls, calls.seconds, calls.yen, calls.unpriced], [2, 15, 12.5, 1])
  const voice = result.recent.find((r) => r.reference === 'call-A')!
  assert.deepEqual([voice.target, voice.calls, voice.seconds, voice.yen], ['job-A', 1, 12.5, 12.5])
  const speech = result.byModel.find((g) => g.key === 'speech:tts')!
  assert.deepEqual([speech.seconds, speech.yen], [0, 1.75])
  assert.equal(result.byModel.find((g) => g.key === 'speech:stt')?.yen, 180.05)
  assert.equal(result.byModel.find((g) => g.key === 'unpriced-text')?.unpriced, 1)
  captureSpeech('speech:tts', -100)
  captureSpeech('speech:stt', Infinity)
  const afterInvalid = await usage.summary()
  assert.deepEqual(afterInvalid.total, { ...result.total, calls: 8, unpriced: 5 })
})

test('月次の締めは日本時間の1日0時。1ミリ秒前だけは前月に残す', async (t) => {
  const usage = await setup(t)
  // Use the database clock to compute the boundary independently of the host timezone.
  const jst = 9 * 60 * 60 * 1000
  const local = new Date(Date.parse((await usage.summary()).since) + jst)
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - jst
  const write = (at: number, yen: number) =>
    usage.write({
      model: luna,
      target: 'job-A',
      phase: '業務実行',
      reference: 'month',
      event: crypto.randomUUID(),
      input: yen * 1000,
      output: 0,
      characters: 0,
      seconds: 0,
      yen,
      rateDate: '2024-01-01',
      at: new Date(at).toISOString(),
    })
  await write(start - 1, 5)
  await write(start, 2)
  const result = await usage.summary()
  assert.equal(result.total.yen, 7)
  assert.deepEqual(result.month, {
    ...withoutSearch,
    calls: 1,
    yen: 2,
    unpriced: 0,
    inputTokens: 2000,
    outputTokens: 0,
    seconds: 0,
  })
  assert.equal(result.recent[0].at, new Date(start).toISOString())
})

test('Web検索をモデル応答に紐付け、単価・件数が不明でも判明分を合算し既存費用を再計上しない', async (t) => {
  const usage = await setup(t)
  const run = (requests: number | null, model = luna) =>
    costScope({ phase: '業務実行', target: 'job', reference: 'search' }, () =>
      captureUsage(model, { input_tokens: 1000, output_tokens: 1000 }, requests),
    )
  run(1) // Search price not yet registered. Retain token cost and count.
  publishRates([...rates, rate('web-iq:search', 'other', 1500, 'Web Transactions', '1K')], '2025-01-01')
  run(3) // 4 yen tokens plus 4.5 yen for three searches.
  run(null) // Missing usage is not a free search.
  run(2, 'unknown-model') // Keep the 3 yen search cost.
  const result = await usage.summary()
  assert.deepEqual(result.total, {
    ...withoutAnalysis,
    calls: 4,
    unpriced: 3,
    inputTokens: 4000,
    outputTokens: 4000,
    seconds: 0,
    yen: 19.5,
    webSearchRequests: 6,
    webSearchUnpriced: 2,
    webSearchYen: 7.5,
  })
  assert.deepEqual(result.byReference, [{ key: 'search', ...result.total }])
  assert.deepEqual(result.byJob, [{ key: 'job', ...result.total }])
  assert.deepEqual(await usage.forJob('job'), result.total)
})

test('単価を更新しても過去の原価を再計算せず、以前の未算出分を遡って有料にしない', async (t) => {
  const usage = await setup(t)
  const run = (reference: string) =>
    costScope({ target: 'job-A', phase: '日次審議', reference }, () => {
      captureUsage(luna, { input_tokens: 1000, output_tokens: 1000 })
      captureUsage('new-model', { input_tokens: 1000, output_tokens: 1000 })
    })
  run('before')
  const old = await usage.summary()
  assert.equal(old.total.yen, 4)
  assert.equal(old.total.unpriced, 1)
  publishRates(
    [
      rate(luna, 'input', 2000),
      rate(luna, 'output', 6000),
      rate('new-model', 'input', 500),
      rate('new-model', 'output', 500),
    ],
    '2025-01-01',
  )
  assert.deepEqual(await usage.summary(), old)
  run('after')
  const result = await usage.summary()
  assert.equal(result.total.yen, 13)
  assert.equal(result.total.unpriced, 1)
  assert.deepEqual(
    result.recent.find((r) => r.reference === 'before'),
    old.recent[0],
  )
  assert.equal(result.recent.find((r) => r.reference === 'after')?.yen, 9)
})

test('初回単価を待つ間も利用量を保存し、画面だけにキャッシュ・通話の概算を反映して旧履歴は区別する', async (t) => {
  const usage = await setup(t)
  publishRates([], '')
  const state: Session = { assignments: [], chat: [] }
  costScope({ target: 'job', phase: '業務実行', reference: 'first' }, () => {
    captureUsage(luna, {
      input_tokens: 1000,
      output_tokens: 500,
      input_tokens_details: { cached_tokens: 200, cache_write_tokens: 100 },
    })
    captureUsage('azure:language', undefined)
  })
  await captureDuration(live, 12.5, 'job', 'phone')
  const raw = await usage.summary()
  const waiting = await usage.summary(state)
  assert.equal(waiting.total.awaitingRates, 2)
  assert.equal(waiting.total.missingLanguageRecords, 1)
  assert.equal(waiting.total.unpriced, 3)
  state.setupRates = { asOf: new Date().toISOString(), data: rates }
  const view = await usage.summary(state)
  for (const group of [view.total, view.month, view.byJob[0]]) {
    assert.equal(group.unpriced, 1)
    assert.equal(group.missingLanguageRecords, 1)
    assert.equal(group.yen, 14.92)
    assert.deepEqual(group.initialEstimate, { calls: 2, yen: 14.92, assumedUncached: 0 })
  }
  for (const group of [
    view.byPhase.find((g) => g.key === '業務実行'),
    view.byReference?.[0],
    view.recent.find((g) => g.reference === 'first'),
  ]) {
    assert.equal(group?.initialEstimate?.yen, 2.42)
    assert.equal(group?.unpriced, 1)
  }
  assert.equal(view.byModel.find((g) => g.key === live)?.yen, 12.5)
  assert.deepEqual(await usage.summary(), raw)
  assert.equal((await usage.forReference('first')).unpriced, 2)
  assert.equal((await usage.forJob('job'))?.yen, 0)
})

test('初回の合格単価だけで過去の利用を推定し、後日の価格や利用量の欠落を混ぜない', async (t) => {
  const usage = await setup(t)
  const at = '2025-04-02T10:00:00Z'
  const write = (event: string, override: Partial<Parameters<typeof usage.write>[0]> = {}) =>
    usage.write({
      target: 'job',
      phase: '業務実行',
      reference: event,
      event,
      model: luna,
      at,
      input: 1000,
      output: 1000,
      characters: 0,
      seconds: 0,
      rateDate: '',
      ...override,
    })
  await write('legacy')
  await write('no-output', { output: 0 })
  await write('no-usage', { input: 0 })
  await write('too-early', { at: '2022-10-10T00:00:00Z' })
  await write('after-first', { at: '2025-04-04T10:00:00Z' })
  await write('missing-rate', { rateDate: '2025-04-02' })
  await write('unknown-search', { webRequests: null })
  await write('already-priced', { yen: 3, rateDate: '2025-04-02' })
  await write('legacy-language', { model: 'azure:language', rateDate: '2025-04-02' })
  const first = {
    at: '2025-04-03T00:00:00Z',
    quality: [{ status: 'pass' }, { status: 'pass' }],
    priceReview: { initial: true, asOf: at, rows: rates.map((current) => ({ current })) },
  }
  const state = { assignments: [{ presetId: 'prices', results: [first] }] } as unknown as Session
  publishRates([rate(luna, 'input', 9999), rate(luna, 'output', 9999)], '2025-04-04')
  const view = await usage.summary(state)
  assert.equal(view.total.calls, 9)
  assert.deepEqual(view.total.initialEstimate, { calls: 1, yen: 4, assumedUncached: 1 })
  assert.equal(view.total.yen, 7)
  assert.equal(view.total.unpriced, 7)
  assert.equal(view.total.missingLanguageRecords, 1)
  assert.equal(view.total.webSearchUnpriced, 1)
  assert.equal((await usage.summary()).total.yen, 3)
  first.quality[0].status = 'revise'
  assert.equal((await usage.summary(state)).total.initialEstimate, undefined)
})

test('初期設定中も欠落した出力や壊れたキャッシュ内訳を通常入力と見なさない', async (t) => {
  const usage = await setup(t)
  publishRates([], '')
  captureUsage(luna, { input_tokens: 1000 })
  captureUsage(luna, {
    input_tokens: 1000,
    output_tokens: 20,
    input_tokens_details: { cached_tokens: 1100 },
  })
  captureUsage(luna, { input_tokens: 1000, output_tokens: 0 })
  const view = await usage.summary({
    assignments: [],
    chat: [],
    setupRates: { asOf: new Date().toISOString(), data: rates },
  })
  assert.equal(view.total.unpriced, 2)
  assert.deepEqual(view.total.initialEstimate, { calls: 1, yen: 1, assumedUncached: 0 })
})

const documentId = 'azure:document-read'
const readRate = rate(documentId, 'other', 250, 'S0 Read Pages', '1K')
const layoutRate = rate(documentId, 'other', 1500, 'S0 Pre-built Pages', '1K')
const languageRate = rate('azure:language', 'other', 150, 'Standard Text Records', '1K')

test('重要語は有効なLanguage標準レコード単価だけを適用し、同名のContent Safetyや要約の単価を混ぜない', () => {
  const at = Date.now()
  for (const override of [
    { model: 'azure:catalog:content-safety' },
    { meter: 'Standard Summarization Text Records' },
    { region: 'global' },
    { unit: '1M' },
    { effective: '2999-01-01' },
    { yen: 0 },
    { yen: NaN },
  ])
    assert.equal(languageCharge(3, [{ ...languageRate, ...override }], at), undefined)
  for (const n of [undefined, null, -1, 0, 1.5, 16, Infinity])
    assert.equal(languageCharge(n, [languageRate], at), undefined)
  assert.equal(languageCharge(15, [languageRate], at), 2.25)
})

test('重要語のレコード数は音声合成の文字数と分け、旧履歴や応答不明は推測しない', async (t) => {
  const usage = await setup(t)
  publishRates([...rates, languageRate], '2025-04-01')
  costScope({ phase: '企業情報', target: 'platform', reference: 'analysis' }, () => {
    captureLanguage(5)
    captureLanguage()
    captureUsage('azure:language', undefined)
  })
  captureSpeech('speech:tts', 1000)
  const view = await usage.summary({ assignments: [], chat: [] })
  assert.equal(view.total.yen, 2.5)
  assert.equal(view.total.languageRecords, 5)
  assert.equal(view.total.missingLanguageRecords, 2)
  for (const group of [
    view.byModel.find((g) => g.key === 'azure:language')!,
    await usage.forReference('analysis'),
  ]) {
    assert.equal(group.calls, 3)
    assert.equal(group.languageRecords, 5)
    assert.equal(group.yen, 0.75)
    assert.equal(group.unpriced, 2)
    assert.equal(group.missingLanguageRecords, 2)
    assert.equal(group.awaitingRates, undefined)
  }
})

test('重要語の単価取得前は最初に標準レコードが合格した単価で画面だけを補完する', async (t) => {
  const usage = await setup(t)
  await captureLanguage(4)
  await captureLanguage()
  const state: Session = { assignments: [], chat: [] }
  const waiting = await usage.summary(state)
  assert.equal(waiting.total.awaitingRates, 1)
  assert.equal(waiting.total.missingLanguageRecords, 1)
  state.setupRates = { asOf: new Date().toISOString(), data: [languageRate] }
  assert.equal((await usage.summary(state)).total.initialEstimate?.yen, 0.6)
  const review = (current: OfficialRate) => ({
    at: new Date(Date.now() + 5000).toISOString(),
    quality: [{ status: 'pass' }, { status: 'pass' }],
    priceReview: { rows: [{ current }] },
  })
  const view = await usage.summary({
    assignments: [
      {
        presetId: 'prices',
        results: [
          review({ ...languageRate, yen: 999 }),
          review(languageRate),
          review({ ...languageRate, meter: 'Standard QA Text Records' }),
        ],
      },
    ],
  } as unknown as Session)
  assert.deepEqual(view.total.initialEstimate, { calls: 1, yen: 0.6, assumedUncached: 0 })
  assert.equal(view.total.unpriced, 1)
  assert.equal(view.total.missingLanguageRecords, 1)
  assert.equal((await usage.summary()).total.yen, 0)
})

test('文書解析は実際のページ数をReadとLayoutの各単価で計算し、不明なページは推測しない', async (t) => {
  const usage = await setup(t)
  const state: Session = { assignments: [], chat: [] }
  publishRates([layoutRate, readRate], '2025-03-01')
  costScope({ target: 'platform', phase: '企業情報', reference: 'analysis' }, () => {
    captureDocument('read', 3)
    captureDocument('layout', 2)
    captureDocument('read')
    captureUsage(documentId, undefined) // Existing installation without a page count.
  })
  const view = await usage.summary(state)
  for (const group of [
    view.total,
    view.month,
    view.byPhase[0],
    view.byModel[0],
    view.byJob[0],
    view.recent[0],
  ]) {
    assert.equal(group.calls, 4)
    assert.equal(group.documentReadPages, 3)
    assert.equal(group.documentLayoutPages, 2)
    assert.equal(group.yen, 3.75)
    assert.equal(group.missingDocumentPages, 2)
    assert.equal(group.unpriced, 2)
    assert.equal(group.unsupported, undefined)
    assert.equal(group.awaitingRates, undefined)
  }
  publishRates([layoutRate, { ...readRate, effective: '2999-01-01' }], '2025-03-02')
  await captureDocument('read', 1)
  assert.equal((await usage.summary()).total.unpriced, 3)
})

test('初回の文書単価を取得する前の利用は画面だけで推定し、既存の単価台帳には依存しない', async (t) => {
  const usage = await setup(t)
  publishRates([], '')
  await captureDocument('read', 2)
  await captureDocument('layout')
  const state: Session = { assignments: [], chat: [] }
  const waiting = await usage.summary(state)
  assert.equal(waiting.total.awaitingRates, 1)
  assert.equal(waiting.total.missingDocumentPages, 1)
  state.setupRates = { asOf: new Date().toISOString(), data: [layoutRate, readRate] }
  assert.equal((await usage.summary(state)).total.initialEstimate?.yen, 0.5)
  publishRates(rates, '2025-04-01')
  await captureDocument('layout', 3)
  const review = (data: OfficialRate[], initial: boolean) => ({
    at: new Date(Date.now() + 5000).toISOString(),
    quality: [{ status: 'pass' }, { status: 'pass' }],
    priceReview: { initial, rows: data.map((current) => ({ current })) },
  })
  const reviewed = await usage.summary({
    assignments: [
      {
        presetId: 'prices',
        results: [
          review([{ ...readRate, yen: 5000 }, layoutRate], false),
          review([readRate, layoutRate], false),
          review(rates, true),
        ],
      },
    ],
  } as unknown as Session)
  assert.deepEqual(reviewed.total.initialEstimate, { calls: 2, yen: 5, assumedUncached: 0 })
  assert.equal(reviewed.total.unpriced, 1)
  assert.equal((await usage.summary()).total.yen, 0)
})

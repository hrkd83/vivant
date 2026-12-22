import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { approvedView, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { openLedger } from './ledger.ts'
import { createPresets } from './presets.ts'
import { preparePreset } from './presetWork.ts'
import { ensurePresetAssignments } from './presetAssignments.ts'
import {
  acceptInventory,
  availableForUse,
  currentCatalog,
  currentRates,
  environmentView,
  forNewPlan,
  mergeCatalog,
  meterRate,
  migrationNotices,
  pricedAt,
  publishCatalog,
  publishRates,
  registeredModel,
  retirement,
} from './modelRegistry.ts'
import type {
  Assignment,
  BoardMinute,
  ExecutionPlan,
  OfficialCatalog,
  OfficialRate,
  Session,
} from './schema.ts'

const empty: Session = { assignments: [], chat: [] }
const model = 'example-model'
const price: OfficialRate = {
  model,
  meterId: 'sample',
  meter: 'sample',
  region: 'global',
  unit: '1M',
  kind: 'input',
  yen: 123,
  effective: '2020-01-01T00:00:00Z',
  perMillion: 123,
}
const record = {
  id: model,
  provider: 'Example',
  purpose: 'テキスト生成',
  regions: ['japaneast'],
  globalStandard: true,
}
function catalog(...models: OfficialCatalog['models']): OfficialCatalog {
  return { asOf: '2030-01-01', region: 'global', source: 'test', models }
}
function job(id: string, nextReviewAt: string): Assignment {
  return {
    id,
    nextReviewAt,
    approved: true,
    brief: '議事メモ',
    outcome: '',
    rules: '',
    sources: [],
    steps: [],
    model,
    discussion: [],
    results: [],
  }
}
function restore(t: TestContext) {
  const catalog = currentCatalog(),
    rates = currentRates(),
    date = pricedAt()
  t.after(() => {
    acceptInventory(undefined)
    publishCatalog(catalog)
    publishRates(rates, date)
  })
}
async function ledger(t: TestContext) {
  restore(t)
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  return db
}

test('初回取得前は同梱カタログ・単価を登録せず、標準承認済みの定例業務は設定を待つ', async (t) => {
  const db = await ledger(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('外部取得を禁止')
  })
  const presets = createPresets(db.presets)
  await presets.init()
  const state: Session = { assignments: [], chat: [] }
  ensurePresetAssignments(state)
  const data = await presets.dashboard(state)
  assert.equal(fetch.mock.callCount(), 0)
  assert.deepEqual(
    data.presets.map((p) => [p.id, p.frequency, p.status]),
    [
      ['prices', '毎日', 'waiting'],
      ['catalog', '毎日', 'waiting'],
      ['daily', '毎日', 'waiting'],
      ['weekly', '毎週', 'waiting'],
      ['blog', '毎日', 'waiting'],
      ['advisory', '毎週', 'waiting'],
    ],
  )
  assert.deepEqual(data.rates, [])
  assert.deepEqual(data.officialCatalog.models, [])
  assert.ok(data.presets.every((d) => /会社情報/.test(d.summary)))
  assert.ok(state.assignments.every((job) => job.approved && job.presetApproval && !job.board))
  const stored = await db.presets.read()
  assert.equal(stored.feeds.length, 0)
  assert.ok(stored.jobs.every((j) => !j.lastAt))
})

test('再起動時にDBの前回単価と廃止予定を復元し、起動ごとに同梱値で上書きしない', async (t) => {
  const db = await ledger(t)
  const data = catalog({
    ...record,
    version: '1',
    retirement: '2030-06-01',
    retirements: [{ version: '1', date: '2030-06-01' }],
  })
  const offerings = [{ type: 'Data Zone Standard', version: '2', regions: ['japaneast'] }]
  data.models.push({ ...record, id: 'zonal', globalStandard: undefined, offerings })
  await db.presets.seed({ id: 'catalog', asOf: data.asOf, data })
  await db.presets.seed({ id: 'prices', asOf: data.asOf, data: [price] })
  const before = await db.presets.read()
  for (let i = 0; i < 2; i++) {
    publishCatalog(catalog())
    publishRates([], '2020-01-01')
    const presets = createPresets(db.presets)
    await presets.init()
    const view = await presets.dashboard(empty)
    assert.equal(meterRate(model, 'input'), 123)
    assert.equal(pricedAt(), data.asOf)
    assert.equal(registeredModel(model)?.version, '1')
    assert.deepEqual(registeredModel('zonal')?.offerings, offerings)
    assert.equal(registeredModel('zonal')?.globalStandard, undefined)
    assert.equal(retirement(model), '2030-06-01')
    assert.equal(view.availability.find((r) => r.model === model)?.available, false)
    assert.deepEqual(await db.presets.read(), before)
  }
})

test('経営ブログの初回予定、執筆、失敗時の掲載見送りと再実行、審議中の停止を区別する', async (t) => {
  const db = await ledger(t)
  const presets = createPresets(db.presets)
  await presets.init()
  const state: Session = { chat: [], assignments: [], narrative: fixtureNarrative }
  ensurePresetAssignments(state)
  const blog = approvedView(state.assignments.find((j) => j.presetId === 'blog')!)
  state.assignments = [blog]
  const task = async () => (await presets.dashboard(state)).presets.find((p) => p.id === 'blog')!
  assert.equal((await task()).status, 'scheduled')
  assert.equal((await task()).nextAt, blog.board!.at)
  blog.presetAttemptAt = '2030-03-01T14:59:00.000Z'
  state.active = {
    action: 'run',
    target: blog.id,
    id: 'test',
    since: blog.presetAttemptAt,
    role: '経営ブログの執筆',
  }
  assert.equal((await task()).status, 'running')
  assert.equal((await task()).summary, state.active.role)
  delete state.active
  const failed = await task()
  assert.equal(failed.status, 'error')
  assert.equal(failed.nextAt, '2030-03-01T15:00:00.000Z')
  assert.match(failed.summary, /掲載されていません.*再実行/)
  blog.boardError = '審議中断'
  assert.equal((await task()).status, 'waiting')
  assert.equal((await task()).nextAt, undefined)
})

test('試行用の単価・カタログを作成しても公開中の定義や永続化された原本を変更しない', async (t) => {
  const db = await ledger(t)
  const old = catalog({
    ...record,
    version: '1',
    retirement: '2024-01-01',
    retirements: [{ version: '1', date: '2024-01-01' }],
  })
  await db.presets.seed({ id: 'catalog', asOf: old.asOf, data: old })
  await db.presets.seed({ id: 'prices', asOf: old.asOf, data: [price] })
  await createPresets(db.presets).init()
  const saved = await db.presets.read()
  const next = catalog({ ...record, version: '2', retirements: [{ version: '2', date: '2031-04-01' }] })
  const newPrice = { ...price, yen: 125, perMillion: 125 }
  const sources = { prices: async () => [newPrice], catalog: async () => next }
  const signal = new AbortController().signal
  const prices = await preparePreset(empty, { ...job('prices', ''), presetId: 'prices' }, signal, sources)
  const models = await preparePreset(empty, { ...job('catalog', ''), presetId: 'catalog' }, signal, sources)
  assert.deepEqual(prices.publication?.feed.data, [newPrice])
  assert.match(prices.text, /価格変更1件/)
  const feed = models.publication!.feed
  assert.equal(feed.id, 'catalog')
  assert.deepEqual(feed.data.models.find((m) => m.id === model)?.retirements, [
    { version: '1', date: '2024-01-01' },
    { version: '2', date: '2031-04-01' },
  ])
  assert.equal(registeredModel(model)?.version, '1')
  assert.equal(meterRate(model, 'input'), 123)
  assert.deepEqual(await db.presets.read(), saved)
})

test('試行中の単価欠落、重複、単位の食い違い、旧版への後退、提供の掲載がない一覧を拒否', async (t) => {
  restore(t)
  publishRates([price], '2020-01-01')
  const signal = new AbortController().signal
  const task = { ...job('price', ''), presetId: 'prices' as const }
  for (const rows of [
    [],
    [{ ...price, meterId: 'another' }],
    [price, price],
    [{ ...price, unit: '1 Hour' }],
    [{ ...price, effective: '2019-01-01T00:00:00Z' }],
  ]) {
    await assert.rejects(
      preparePreset(empty, task, signal, { prices: async () => rows, catalog: async () => catalog() }),
    )
    assert.equal(meterRate(model, 'input'), 123)
  }
  await assert.rejects(
    preparePreset(empty, { ...task, presetId: 'catalog' }, signal, {
      prices: async () => [],
      catalog: async () => catalog({ ...record, globalStandard: undefined }),
    }),
  )
})

test('会議の準備は承認済み業務の指標だけを読み、既存の議題や成果物の本文を再入力しない', async () => {
  const daily: Assignment = {
    ...job('agenda', ''),
    presetId: 'daily',
    results: [
      {
        model,
        at: '2026-12-18T00:00:00Z',
        steps: [{ role: '議題', id: 'first', instruction: '旧依頼本文', output: '以前の議題本文' }],
      },
    ],
  }
  const state: Session = {
    assignments: [daily, { ...job('draft', ''), approved: false, brief: '未承認の依頼' }],
    chat: [],
  }
  const before = structuredClone(state)
  for (const presetId of ['daily', 'weekly'] as const) {
    const packet = await preparePreset(state, { ...daily, presetId }, new AbortController().signal)
    assert.equal(packet.publication, undefined)
    assert.doesNotMatch(packet.text, /以前の議題本文|旧依頼本文|未承認の依頼/)
    assert.equal(JSON.parse(packet.text).対象件数, presetId === 'daily' ? 1 : 0)
  }
  assert.deepEqual(state, before)
})

test('日次・週次会議の予定と実行中を表示し、議事録と同じトランザクションで結果を保存する', async (t) => {
  const db = await ledger(t)
  const presets = createPresets(db.presets)
  await presets.init()
  const first = '2030-06-04T00:00:00Z',
    weekly = '2030-06-08T00:00:00Z'
  const state: Session = {
    chat: [],
    assignments: [
      { ...job('draft', '2030-01-01T00:00:00Z'), approved: false },
      { ...job('retired', '2030-01-01T00:00:00Z'), supersededBy: ['current'] },
      job('other', '2030-06-05T00:00:00Z'),
      job('current', first),
    ],
  }
  const board = async (s: Session = state) =>
    (await presets.dashboard(s, weekly)).presets.filter((p) => ['daily', 'weekly'].includes(p.id))
  assert.deepEqual(
    (await board()).map((p) => p.nextAt),
    [first, weekly],
  )
  const active = {
    id: 'meeting',
    action: 'reviewBoard',
    target: 'current',
    since: first,
    role: 'AI経営ボード',
  }
  assert.equal((await board({ ...state, active }))[0].status, 'running')
  assert.equal(
    (await board({ ...state, active: { ...active, action: 'reviewPortfolio' } }))[1].status,
    'running',
  )
  const minute: Omit<BoardMinute, 'seq'> = {
    id: 'daily-1',
    kind: 'regular',
    title: '日次',
    target: 'current',
    summary: '維持',
    at: first,
    references: [],
    rounds: [
      {
        id: 'vote',
        at: first,
        kind: 'health',
        status: 'approved',
        votes: [],
        fingerprint: 'example',
        agents: [],
        metrics: { runs: 1, failed: 0, turns: 2, employees: 1 },
      },
    ],
  }
  const event = { action: 'reviewBoard', actor: 'AI経営ボード', label: '業務を維持', target: minute.target }
  await db.change('daily-1', 0, () => ({ event, state, minute }))
  const daily = (await board())[0]
  assert.equal(daily.status, 'done')
  assert.equal(daily.summary, event.label)
  assert.ok(daily.lastAt)
  await assert.rejects(
    db.change('invalid', 1, () => ({
      state,
      event: { ...event, label: '不整合' },
      minute: { ...minute, target: 'other' },
    })),
  )
  assert.deepEqual((await board())[0], daily)
  await db.change('weekly-1', 1, () => ({
    state,
    event: { ...event, action: 'reviewPortfolio', label: '統合見送り' },
    minute: {
      ...minute,
      id: 'weekly-1',
      title: '週次',
      portfolio: { status: 'kept', before: [], after: [], moves: [] },
    },
  }))
  const [lastDaily, lastWeekly] = await board()
  assert.deepEqual(lastDaily, daily)
  assert.equal(lastWeekly.status, 'done')
  assert.equal(lastWeekly.summary, '統合見送り')
  assert.equal((await db.boardKnowledge()).total, 2)
  await db.change('start', 2, () => ({ state: { ...state, active }, event }))
  await db.change('failed', 3, () => ({ state, event: { ...event, action: 'failed', label: '点検失敗' } }))
  assert.equal((await board())[0].status, 'error')
  assert.equal((await db.boardKnowledge()).total, 2)
})

test('廃止履歴と接続定義を維持し、実配備バージョンと利用許可に応じて選択可否を分離する', (t) => {
  restore(t)
  const old = { version: '1', date: '2021-04-01' },
    current = { version: '2', date: '2030-04-01' }
  const prior = catalog({ ...record, version: old.version, retirement: old.date, retirements: [old] })
  const updated = catalog({
    ...record,
    version: current.version,
    retirement: current.date,
    retirements: [current],
  })
  const merged = mergeCatalog(prior, updated)
  assert.deepEqual(merged.models[0].retirements, [old, current])
  assert.equal(mergeCatalog(prior, catalog({ ...record, version: '2' })).models[0].retirement, undefined)
  publishCatalog(merged)
  const expected = {
    name: 'my-deployment',
    id: model,
    version: '2',
    sku: 'GlobalStandard',
    state: 'Succeeded',
  }
  acceptInventory([expected])
  assert.equal(retirement(model), '2030-04-01')
  assert.equal(availableForUse(model, 'my-deployment', Date.parse('2030-03-20')), true)
  assert.equal(forNewPlan(model, Date.parse('2030-03-20')), false)
  assert.equal(forNewPlan(model, Date.parse('2030-01-01')), true)
  assert.equal(availableForUse(model, 'my-deployment', Date.parse(current.date)), false)
  assert.equal(availableForUse(model, 'wrong'), false)
  const config = new Map([[model, expected.name]])
  const status = (targets: Map<string, string>) =>
    environmentView(targets).availability.find((r) => r.model === model)
  assert.equal(status(config)?.available, true)
  assert.equal(status(new Map())?.available, false)
  acceptInventory([{ ...expected, version: '1' }])
  assert.equal(retirement(model), old.date)
  assert.equal(status(config)?.available, false)
  assert.match(status(config)?.reason ?? '', /廃止済み/)
  const plan: ExecutionPlan = {
    router: '',
    quality: {},
    steps: [
      {
        name: '判定',
        effort: 'low',
        model: 'other',
        reason: '',
        tools: [{ model, kind: 'embedding', reason: '' }],
      },
    ],
  }
  assert.deepEqual(migrationNotices(plan), [{ model, retirement: old.date }])
  acceptInventory([{ ...expected, state: 'Failed' }])
  assert.equal(status(config)?.available, false)
  acceptInventory([])
  assert.equal(status(config)?.available, false)
})

test('単価点検では同じモデルの長短両方を数え、前回値と今回値を同じ課金IDで並べる', async (t) => {
  restore(t)
  const target = { ...job('prices', ''), presetId: 'prices' as const }
  const rates = ['ShCo', 'LoCo'].flatMap((context) =>
    ['Inp', 'Opt', 'Cd Inp', 'Cd Wr'].map((kind) => ({
      ...price,
      model: 'gpt-6.1-terra',
      meterId: context + kind,
      meter: '61 terra ' + context + ' ' + kind + ' Std Gl 1M Tokens',
    })),
  )
  const sources = { prices: async () => rates, catalog: async () => catalog() }
  publishRates([], '')
  const initial = await preparePreset(empty, target, t.signal, sources)
  const first = JSON.parse(initial.text)
  assert.match(first.比較基準, /初回/)
  assert.equal(first.前回比, null)
  assert.ok(initial.priceReview?.initial)
  assert.equal(initial.priceReview.rows.length, 8)
  assert.ok(initial.priceReview.rows.every((r) => !r.previous && r.change === 'initial'))
  assert.ok(!initial.text.includes(price.effective.slice(0, 10)))
  assert.ok(!initial.text.includes(initial.priceReview.asOf.slice(0, 10)))
  publishRates(
    rates
      .slice(0, 7)
      .reverse()
      .map((r, i) => (i === 6 ? { ...r, yen: 100 } : r)),
    '2020-01-02',
  )
  const packet = await preparePreset(empty, target, t.signal, sources)
  const later = JSON.parse(packet.text)
  assert.equal(later.検証済み明細.length, 8)
  for (const context of ['ShCo', 'LoCo'])
    assert.equal(later.検証済み明細.filter((r: string[]) => r[2].includes(context)).length, 4)
  assert.deepEqual(later.前回比, { 前回件数: 7, 新規: 1, 同額: 6, 値上げ: 1, 値下げ: 0 })
  assert.equal(later.検証済み明細[0][5], '値上げ')
  assert.equal(later.検証済み明細[0][6], 23)
  assert.doesNotMatch(packet.text, /"ShCo Inp"|[:,](?:123|100)[,}\]]|\d{4}-\d{2}-\d{2}/)
  const line = packet.priceReview!.rows[0]
  assert.equal(line.ref, later.検証済み明細[0][0])
  assert.equal(line.previous?.yen, 100)
  assert.equal(line.current.yen, 123)
  assert.equal(line.current.meterId, rates[0].meterId)
  assert.equal(line.current.effective, price.effective)
})

test('単位記号が同じ音声合成とトークンの料金を区別し、音声認識とLiveの時間単価を別に集計する', async (t) => {
  restore(t)
  publishRates([], '')
  const rates = [
    ['speech:tts', '1M', 'S1 Neural Text To Speech Characters'],
    ['speech:stt', '1 Hour', 'S1 Speech To Text'],
    ['gpt-live-1', '1 Hour', 'Live 1 Gl Unit'],
    ['gpt-6-luna', '1M', '6-luna ShortCo Opt Std Gl 1M Tokens'],
    ['web-iq:search', '1K', 'Web Transactions'],
  ].map(([model, unit, meter]) => ({ ...price, model, unit, meter, meterId: model }))
  const target = { ...job('prices', ''), presetId: 'prices' as const }
  const report = await preparePreset(empty, target, t.signal, {
    prices: async () => rates,
    catalog: async () => catalog(),
  })
  const proof = JSON.parse(report.text)
  assert.equal(proof.課金項目の検算, '1 + 2 + 1 + 1 = 5')
  assert.deepEqual(
    proof.単位別内訳.map((x: { 単位: string; モデル別件数: object }) => [
      x.単位,
      Object.keys(x.モデル別件数),
    ]),
    [
      ['1M（100万文字）', ['speech:tts']],
      ['1 Hour（1時間）', ['speech:stt', 'gpt-live-1']],
      ['1M（100万トークン）', ['gpt-6-luna']],
      ['1K（1,000件の検索取引）', ['web-iq:search']],
    ],
  )
})

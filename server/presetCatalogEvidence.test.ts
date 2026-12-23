import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import timers from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { fetchOfficialCatalog } from './officialCatalog.ts'
import { preparePreset } from './presetWork.ts'
import type { Assignment, OfficialCatalog } from './schema.ts'

const task: Assignment = {
  id: 'catalog',
  presetId: 'catalog',
  approved: true,
  model: 'test',
  brief: '台帳照合',
  outcome: '',
  rules: '',
  steps: [],
  sources: [],
  discussion: [],
  results: [],
}

function mockPublicPages(t: TestContext, pages: string[]) {
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (new URL(url).pathname === '/robots.txt')
      return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } })
    return new Response(pages.shift(), { headers: { 'content-type': 'text/html' } })
  })
}

test('公式3表から掲載107件・廃止日269件を再計数でき、前回比と履歴保持の根拠が一致する', async (t) => {
  const old = currentCatalog()
  t.after(() => publishCatalog(old))
  const prior = { provider: 'test', purpose: 'test', regions: ['eastus2'], globalStandard: true }
  publishCatalog({
    region: 'global',
    source: 'prior',
    asOf: '2025-01-01',
    models: [
      { ...prior, id: 'model0', retirements: [{ version: 'v1', date: '2028-01-01' }] },
      { ...prior, id: 'model-1', retirements: [{ version: 'v1', date: '2027-01-01' }] },
      { ...prior, id: 'removed', retirements: [{ version: 'v0', date: '2024-02-02' }] },
    ],
  })
  function table(column: string, count: number, offset: number, cell: string) {
    return (
      '<table><tr><th>Model</th><th>Version</th><th>' +
      column +
      '</th></tr>' +
      Array.from(
        { length: count },
        (_, i) => '<tr><td>model-' + (offset + i) + '</td><td>v1</td><td>' + cell + '</td></tr>',
      ).join('') +
      '</table>'
    )
  }
  const pages = [
    '<h2 id="global-standard">Global Standard</h2><h4 id="availability-for-azure-openai-in-foundry-models">OpenAI</h4>' +
      table('eastus2', 106, 0, '✅') +
      table('japaneast', 1, 0, '✅') +
      '<h4 id="availability-for-other-foundry-models-sold-by-azure">Other</h4>' +
      table('canadacentral', 1, 106, '✅'),
    '<h3>Azure OpenAI</h3>' + table('Retirement date', 202, 0, '2028-01-01'),
    '<h2>Azure OpenAI</h2>' + table('Retirement date', 67, 202, 'January 1, 2024'),
  ]
  mockPublicPages(t, pages)
  const result = await preparePreset({ assignments: [], chat: [] }, task, new AbortController().signal)
  const proof = JSON.parse(result.text)
  assert.deepEqual(proof.掲載照合, { 前回: 3, 継続: 2, 新規: 105, 掲載終了: 1, 今回: 107 })
  assert.deepEqual(proof.廃止日照合, {
    前回台帳: 3,
    同日継続: 1,
    新規: 267,
    日付変更: 1,
    前倒し: 0,
    延期: 1,
    今回表になく履歴保持: 1,
    今回公式: 269,
    反映後台帳: 270,
    今回公式の年別: { 2028: 202, 2024: 67 },
    今回公式の出典別: { B: 202, C: 67 },
  })
  assert.doesNotMatch(result.text, /\d{4}-\d{2}-\d{2}|January 1, 2024/)
  assert.equal(proof.比較区分, '前回台帳との比較')
  const feed = result.publication!.feed
  assert.equal(feed.id, 'catalog')
  assert.deepEqual(feed.data.models.find((m) => m.id === 'model-1')?.retirements, [
    { version: 'v1', date: '2028-01-01' },
  ])
  assert.deepEqual(feed.data.models.find((m) => m.id === 'removed')?.retirements, [
    { version: 'v0', date: '2024-02-02' },
  ])
  function flatten(groups: Array<{ 件数: number; 先頭番号: number; 行: string[][] }>) {
    return groups.flatMap(({ 行, 件数, 先頭番号 }, i) => {
      assert.equal(件数, 行.length)
      assert.equal(先頭番号, i * 10 + 1)
      return 行
    })
  }
  const listings = flatten(proof.掲載根拠)
  const dates = flatten(proof.廃止日根拠)
  assert.equal(proof.掲載原表の区分と列見出し.A3.section, 'global-standard')
  assert.equal(proof.掲載原表の区分と列見出し.A3.heading, 'Global Standard')
  assert.deepEqual(proof.掲載原表の区分と列見出し.A3.columns, ['Model', 'Version', 'canadacentral'])
  assert.equal(listings.length, 107)
  assert.equal(dates.length, 269)
  assert.equal(proof.原本照合.提供を確認した組合せ数, 108)
  assert.equal(proof.原本照合.廃止日を照合したモデル版数, dates.length)
  assert.equal(proof.原本照合.取得日までに到来, dates.filter((r) => r[3] === '取得日までに到来').length)
  assert.equal(proof.原本照合.取得日より後, dates.filter((r) => r[3] === '取得日より後').length)
  const row = (model: string) => dates.find((r) => r[0] === model)!
  assert.deepEqual(
    listings.find((r) => r[0] === 'model-106'),
    ['model-106', 'A3.1', row('model-106')[1], 'canadacentral', ''],
  )
  assert.equal(row('model-202')[4], 'C1.1')
  assert.equal(row('model-201')[4], 'B1.202')
  assert.equal(row('model-0')[2], '同日継続')
  assert.equal(row('model-1')[2], '延期')
  assert.equal(row('model-2')[2], '新規')
  assert.deepEqual(proof.廃止日変更_モデル版方向, [['model-1', row('model-1')[1], '延期']])
  assert.equal(proof.今回未掲載の履歴保持_モデル版[0][0], 'removed')
  assert.equal(listings[0].at(-1), 'model0')
  assert.equal(currentCatalog().asOf, '2025-01-01')
})

test('日付を含む版は同一版だけを比較し、初回・前倒し・新規・履歴保持を分ける', async (t) => {
  const previous = currentCatalog()
  t.after(() => publishCatalog(previous))
  publishCatalog({ models: [], region: 'global', source: '', asOf: '' })
  const record = {
    id: 'sample',
    provider: 'test',
    purpose: 'test',
    regions: ['eastus2'],
    globalStandard: true,
  }
  const version = '2026-03-10'
  const first = [
    { version, date: '2028-02-29' },
    { version: 'v1', date: '2026-06-01' },
  ]
  async function collect(retirements: typeof first) {
    const catalog: OfficialCatalog = {
      models: [{ ...record, retirements }],
      region: 'global',
      source: 'test',
      asOf: '2026-12-20',
    }
    const packet = await preparePreset({ assignments: [], chat: [] }, task, t.signal, {
      prices: async () => [],
      catalog: async () => catalog,
    })
    const feed = packet.publication!.feed
    assert.equal(feed.id, 'catalog')
    assert.doesNotMatch(packet.text, /\d{4}-\d{2}-\d{2}/)
    return { data: feed.data, proof: JSON.parse(packet.text) }
  }
  const initial = await collect(first)
  assert.equal(initial.proof.原本照合.廃止日を照合したモデル版数, undefined)
  assert.match(initial.proof.原本照合.原表位置, /記録なし/)
  const boundary = await collect([{ version: 'boundary', date: initial.data.asOf }, first[0]])
  assert.equal(boundary.proof.原本照合.取得日までに到来, 1)
  assert.equal(boundary.proof.原本照合.取得日より後, 1)
  assert.match(initial.proof.比較区分, /初回取得/)
  assert.equal(initial.proof.掲載照合.初回, 1)
  assert.equal(initial.proof.廃止日照合.初回, 2)
  assert.equal(initial.proof.廃止日照合.新規, undefined)
  publishCatalog(initial.data)
  const next = [
    { version, date: '2027-01-01' },
    { version: 'v3', date: '2029-01-01' },
  ]
  const { data, proof } = await collect(next)
  assert.equal(proof.廃止日照合.前倒し, 1)
  assert.equal(proof.廃止日照合.新規, 1)
  assert.equal(proof.廃止日照合.今回表になく履歴保持, 1)
  assert.equal(proof.廃止日照合.反映後台帳, 3)
  assert.equal(proof.原本照合.取得日までに到来, 0)
  assert.equal(proof.原本照合.取得日より後, 2)
  assert.equal(proof.廃止日変更_モデル版方向[0][2], '前倒し')
  assert.notEqual(proof.廃止日変更_モデル版方向[0][1], proof.廃止日新規_モデル版[0][1])
  assert.deepEqual(data.models[0].retirements, [next[0], first[1], next[1]])
  await assert.rejects(collect([{ version, date: '2027-02-29' }]), /版と廃止日/)
  await assert.rejects(collect([first[0], next[0]]), /複数の廃止日/)
  assert.deepEqual(currentCatalog().models[0].retirements, first)
})

test('異なる提供形態の同じIDは一度だけ掲載し、前回の地域・形態を持ち越さない', async (t) => {
  const prior = currentCatalog()
  t.after(() => publishCatalog(prior))
  const base = { provider: 'test', purpose: 'test', regions: ['eastus2'] }
  const oldDate = { version: 'v1', date: '2024-04-01' }
  publishCatalog({
    region: 'global',
    source: 'prior',
    asOf: '2025-01-01',
    models: [
      { ...base, id: 'zonal', globalStandard: true, version: 'v1', retirement: oldDate.date },
      {
        ...base,
        id: 'old',
        retirements: [oldDate],
        offerings: [{ type: 'Data Zone Standard', version: 'v1', regions: ['eastus2'] }],
      },
    ],
  })
  const table = (column: string, id: string, cell: string) =>
    '<table><tr><th>Model</th><th>Version</th><th>' +
    column +
    '</th></tr><tr><td>' +
    id +
    '</td><td>v2</td><td>' +
    cell +
    '</td></tr></table>'
  const pages = [
    '<h2 id="data-zone-standard">Data Zone Standard</h2>' +
      table('japaneast', 'zonal', '✅') +
      '<h2 id="regional-provisioned-managed">Regional Provisioned Managed</h2>' +
      table('japaneast', 'zonal', '✅'),
    '<h3>Azure OpenAI</h3>' + table('Retirement date', 'future', '2029-01-01'),
    '<h2>Azure OpenAI</h2>' + table('Retirement date', 'past', 'January 1, 2024'),
  ]
  mockPublicPages(t, pages)
  const data = await fetchOfficialCatalog(t.signal)
  const collect = () =>
    preparePreset({ assignments: [], chat: [] }, task, t.signal, {
      prices: async () => [],
      catalog: async () => data,
    })
  const result = await collect()
  const report = JSON.parse(result.text)
  assert.deepEqual(report.掲載照合, { 前回: 2, 継続: 1, 新規: 0, 掲載終了: 1, 今回: 1 })
  assert.deepEqual(report.提供形態別の掲載数_重複あり, {
    'Data Zone Standard': 1,
    'Regional Provisioned Managed': 1,
  })
  const feed = result.publication!.feed
  assert.equal(feed.id, 'catalog')
  const current = feed.data.models.find((m) => m.id === 'zonal')!
  assert.equal(current.globalStandard, undefined)
  assert.equal(current.retirement, undefined)
  assert.deepEqual(current.regions, ['japaneast'])
  assert.equal(current.offerings?.length, 2)
  const removed = feed.data.models.find((m) => m.id === 'old')!
  assert.equal(removed.offerings, undefined)
  assert.deepEqual(removed.regions, [])
  assert.deepEqual(removed.retirements, [oldDate])
  const retirement = data.models.find((m) => m.id === 'future')!.retirements![0]
  const original = retirement.date
  retirement.date = oldDate.date
  await assert.rejects(collect(), /廃止日の原表/)
  retirement.date = original
  const offerings = data.models.find((m) => m.id === 'zonal')!.offerings!
  const last = offerings.pop()!
  await assert.rejects(collect(), /原表とモデル版・地域の件数/)
  offerings.push(last)
  data.models.find((m) => m.id === 'zonal')!.offerings![1].regions.push('eastus')
  await assert.rejects(collect(), /原表とモデル版・地域/)
})

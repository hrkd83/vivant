import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import timers from 'node:timers/promises'
import test from 'node:test'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { preparePreset } from './presetWork.ts'
import type { Assignment } from './schema.ts'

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
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (new URL(url).pathname === '/robots.txt')
      return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } })
    return new Response(pages.shift(), { headers: { 'content-type': 'text/html' } })
  })
  const result = await preparePreset({ assignments: [], chat: [] }, task, new AbortController().signal)
  const proof = JSON.parse(result.text)
  assert.deepEqual(proof.掲載照合, { 前回: 3, 継続: 2, 新規: 105, 掲載終了: 1, 今回: 107 })
  assert.deepEqual(proof.廃止日照合, {
    前回台帳: 3,
    同日継続: 1,
    新規: 267,
    日付変更: 1,
    今回表になく履歴保持: 1,
    今回公式: 269,
    反映後台帳: 270,
    今回公式の年別: { 2028: 202, 2024: 67 },
    今回公式の出典別: { B: 202, C: 67 },
  })
  assert.deepEqual(proof.廃止日変更_モデル版旧日新日, [['model-1', 'v1', '2027-01-01', '2028-01-01']])
  assert.deepEqual(proof.今回未掲載の履歴_モデル版日付, [['removed', 'v0', '2024-02-02']])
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
  assert.deepEqual(
    listings.find((row) => row[0] === 'model-106'),
    ['model-106', 'A3.1', 'model-106', 'v1', 'canadacentral', '✅', ''],
  )
  assert.deepEqual(
    dates.find((row) => row[0] === 'model-202'),
    ['model-202', 'v1', '2024-01-01', 'C1.1', 'model-202', 'v1', 'January 1, 2024', '', '', ''],
  )
  assert.deepEqual(
    dates.find((row) => row[0] === 'model-201'),
    ['model-201', 'v1', '2028-01-01', 'B1.202', 'model-201', 'v1', '2028-01-01', '', '', ''],
  )
  assert.deepEqual(dates.find((row) => row[0] === 'model-1')?.slice(-3), ['model-1', 'v1', '2027-01-01'])
  assert.equal(listings[0].at(-1), 'model0')
  assert.equal(currentCatalog().asOf, '2025-01-01')
})

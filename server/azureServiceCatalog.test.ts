import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { fetchAzureServices, readAzureServices } from './azureServiceCatalog.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { preparePreset } from './presetWork.ts'
import type { Assignment } from './schema.ts'

const source = 'https://learn.microsoft.com/en-us/azure/ai-services/what-are-ai-services'
const table = (rows: string[]) =>
  '<table><tr><th>Service</th><th>Description</th></tr>' +
  rows.map((row) => '<tr><td>' + row + '</td><td>Example</td></tr>').join('') +
  '</table>'
const available =
  '<h2>Available Foundry Tools</h2>' +
  table(['<img src="/speech.svg"><a href="speech-service/">Speech</a>', '<a href="new/">New Tool</a>'])
const retired =
  '<p>These services are scheduled for retirement.</p>' +
  table(['<a href="/en-us/azure/old/">Legacy</a>', '<a href="discontinued/">Old</a> (retired)'])
const page = available + retired + '<h2>Pricing</h2>' + table(['Ignored'])

function fixture(t: TestContext, response: (url: string) => string) {
  const seen: string[] = []
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(url)
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /')
    return new Response(response(url), { headers: { 'Content-Type': 'text/html' } })
  })
  return seen
}

test('サービスだけの収集は公開一覧だけを読み、新規サービスも廃止予定も接続設定なしで取り込む', async (t) => {
  const seen = fixture(t, () => page)
  const result = await fetchAzureServices(t.signal)
  assert.deepEqual(seen, ['https://learn.microsoft.com/robots.txt', source])
  assert.equal(result.serviceSource, source)
  assert.match(result.servicesAsOf, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(
    result.services.map((s) => [s.id, s.state]),
    [
      ['speech', 'available'],
      ['new-tool', 'available'],
      ['legacy', 'retiring'],
      ['old', 'retired'],
    ],
  )
  assert.deepEqual(result.services[1], {
    id: 'new-tool',
    name: 'New Tool',
    state: 'available',
    url: new URL('new/', source).href,
  })
})

test('掲載見出し・廃止情報・公式URL・重複・利用指定を検査し、欠落時は掲載扱いにしない', async () => {
  for (const text of [
    available,
    retired,
    page.replace('New Tool', 'Speech'),
    page.replace('new/', 'https://x.demo.com/new/'),
    '<meta name="robots" content="noindex">' + page,
    page.replace('Description', 'Other'),
  ])
    await assert.rejects(readAzureServices({ get: async () => ({ text, nofollow: false, fetchedAt: '' }) }))
})

const task: Assignment = {
  id: 'catalog',
  presetId: 'catalog',
  approved: true,
  model: 'test',
  brief: '台帳更新',
  outcome: '',
  rules: '',
  steps: [],
  sources: [],
  discussion: [],
  results: [],
}
function modelTable(label: string, value: string) {
  return (
    '<table><tr><th>Model</th><th>Version</th><th>' +
    label +
    '</th></tr>' +
    '<tr><td>sample</td><td>v1</td><td>' +
    value +
    '</td></tr></table>'
  )
}
test('公式モデル3表に続いてサービスを取得し、サービスだけ失敗した場合は履歴も取得日も維持する', async (t) => {
  const old = currentCatalog()
  t.after(() => publishCatalog(old))
  let servicePage = page
  const seen = fixture(t, (url) => {
    if (url === source) return servicePage
    if (url.includes('availability'))
      return (
        '<h2 id="global-standard">Global Standard</h2>' +
        '<h4 id="availability-for-azure-openai-in-foundry-models">OpenAI</h4>' +
        modelTable('japaneast', '✅') +
        '<h4 id="availability-for-other-foundry-models-sold-by-azure">Other</h4>' +
        modelTable('westus', '✅')
      )
    return (
      (url.endsWith('retired-models') ? '<h2>Azure OpenAI</h2>' : '<h3>Azure OpenAI</h3>') +
      modelTable('Retirement date', '2024-01-01')
    )
  })
  async function collect() {
    const packet = await preparePreset({ assignments: [], chat: [] }, task, t.signal)
    const feed = packet.publication!.feed
    assert.equal(feed.id, 'catalog')
    assert.equal(feed.data.source.split('\n').length, 3)
    assert.equal(feed.data.models[0].id, 'sample')
    return { data: feed.data, evidence: JSON.parse(packet.text) }
  }
  const first = await collect()
  assert.equal(seen.filter((url) => !url.endsWith('/robots.txt'))[3], source)
  assert.equal(first.evidence.サービス出典, source)
  assert.equal(first.evidence.サービス一覧.提供中, 2)
  assert.equal(first.evidence.サービス一覧.廃止予定, 1)
  assert.equal(first.evidence.サービス一覧.廃止済み, 1)
  assert.equal(first.data.servicesWarning, undefined)
  publishCatalog({ ...first.data, servicesAsOf: '2020-05-06' })
  servicePage = '<p>Unexpected page</p>'
  const second = await collect()
  assert.deepEqual(second.data.services, first.data.services)
  assert.equal(second.data.servicesAsOf, '2020-05-06')
  assert.equal(second.data.serviceSource, source)
  assert.equal(second.evidence.サービス一覧, undefined)
  assert.equal(second.evidence.サービス一覧の扱い, '前回一覧を維持')
  assert.equal(second.evidence.サービス前回取得日, undefined)
  assert.match(second.data.servicesWarning!, /見送り/)
})

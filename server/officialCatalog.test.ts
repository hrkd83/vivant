import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import timers from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { catalogEvidence, fetchOfficialCatalog, offeringKey } from './officialCatalog.ts'

function table(head: string[], ...rows: string[][]) {
  return (
    '<table><thead><tr><th>' +
    head.join('</th><th>') +
    '</th></tr></thead><tbody>' +
    rows.map((row) => '<tr><td>' + row.join('</td><td>') + '</td></tr>').join('') +
    '</tbody></table>'
  )
}
const format = ['Model', 'Version', 'eastus2', 'japaneast']
const open = '<h4 id="availability-for-azure-openai-in-foundry-models">OpenAI</h4>'
const other = '<h4 id="availability-for-other-foundry-models-sold-by-azure">Other</h4>'
const availability =
  '<h2 id="global-standard">Global Standard</h2>' +
  open +
  table(
    format,
    ['gpt-6-luna', 'v2', '-', '✅'],
    ['missing', '1', '-', ''],
    ['no-date', '2', '✅', '-'],
    ['versions', 'v1', '✅', '-'],
    ['versions', 'v2', '✅', '-'],
  ) +
  table(['Model', 'Version', 'francecentral'], ['gpt-6-luna', 'v2', '✅']) +
  '<h4 id="flex-processing-for-global-standard-preview">Flex</h4>' +
  table(format, ['flex', '1', '✅', '-']) +
  other +
  table(format, ['Microsoft-Decision-1.1', '1', '✅', '-']) +
  '<h2 id="standardregional">Standard/Regional</h2>' +
  open.replace('models"', 'models-2"') +
  table(format, ['regional', 'v1', '-', '✅']) +
  '<h2 id="global-provisioned-managed">Global Provisioned Managed</h2>' +
  other +
  table(format, ['provisioned', '1', '✅', '-'])
const schedule =
  '<h3>Azure OpenAI</h3>' +
  table(
    ['Model', 'Version', 'Lifecycle', 'Retirement date'],
    ['gpt-6-luna', 'v2', 'GA', '2028-02-29<sup>3</sup>'],
    ['no-date', '1', 'Deprecated', '2024-09-10'],
    ['no-date', '2', 'GA', 'No earlier than 2028-08-08'],
    ['versions', 'v1', 'Deprecated', '2027-04-14'],
    ['versions', 'v2', 'GA', '2028-04-14'],
    ['broken', 'v1', 'GA', '2027-02-29'],
  ) +
  '<h4 id="fine-tuned-models">Fine-tuned models</h4>' +
  table(
    ['Model', 'Version', 'Training retirement date', 'Deployment retirement date'],
    ['gpt-6-luna', 'v2', '2027-08-01', '2027-08-10'],
  )
const retired =
  '<h2>Azure OpenAI</h2>' +
  table(
    ['Model', 'Version', 'Deprecation date', 'Retirement date'],
    ['<code>gpt-6-luna</code>', 'v1', '2024-01-10', 'January 15, 2025'],
    ['old-1<br>old-2', 'v1', '—', 'April  30, 2025'],
  ) +
  '<h2>Microsoft</h2>' +
  table(['Model', 'Retirement date'], ['Old', 'March 1, 2025'])

function stub(t: TestContext, pages = [availability, schedule, retired]) {
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  const paths = [
    'models-sold-directly-by-azure-region-availability',
    'model-retirement-schedule',
    'retired-models',
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const parsed = new URL(url)
    assert.equal(parsed.origin, 'https://learn.microsoft.com')
    assert.equal(parsed.search, '')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.method ?? 'GET', 'GET')
    const headers = new Headers(init.headers)
    assert.match(headers.get('User-Agent')!, /VivantBot/)
    assert.equal(headers.has('authorization'), false)
    if (parsed.pathname === '/robots.txt')
      return new Response('User-agent: *\nAllow: /', { headers: { 'content-type': 'text/plain' } })
    assert.equal(headers.get('accept'), 'text/html')
    const page = pages[paths.indexOf(parsed.pathname.split('/').at(-1)!)]
    return new Response(page, {
      status: page ? 200 : 404,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  })
}
test('explicit Global Standard availability across regions is independent of deployment', async (t) => {
  stub(t)
  const data = await fetchOfficialCatalog(new AbortController().signal)
  assert.match(data.asOf, /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(data.region, 'global')
  assert.equal(data.source.split('\n').length, 3)
  const model = (name: string) => data.models.find((m) => m.id === name)
  assert.deepEqual(model('gpt-6-luna')?.regions, ['francecentral', 'japaneast'])
  assert.equal(model('gpt-6-luna')?.globalStandard, true)
  assert.equal(model('Microsoft-Decision-1.1')?.purpose, '意思決定・分類')
  assert.equal(model('Microsoft-Decision-1.1')?.globalStandard, true)
  assert.ok(data.models.every((m) => m.deployed === undefined))
  for (const id of ['missing', 'flex', 'regional', 'provisioned', 'old-1'])
    assert.equal(model(id)?.globalStandard, undefined)
  assert.deepEqual(model('gpt-6-luna')?.offerings, [
    { type: 'Global Standard', version: 'v2', regions: ['francecentral', 'japaneast'] },
  ])
  assert.equal(model('missing')?.offerings, undefined)
  assert.equal(model('old-1')?.offerings, undefined)
  assert.equal(model('flex')?.offerings?.[0].type, 'Flex')
  assert.equal(model('regional')?.provider, 'OpenAI')
  assert.deepEqual(model('regional')?.offerings, [
    { type: 'Standard/Regional', version: 'v1', regions: ['japaneast'] },
  ])
  assert.equal(model('provisioned')?.offerings?.[0].type, 'Global Provisioned Managed')
})
test('複数の提供形態ごとに地域と版を保持し、別形態の旧版で一括廃止しない', async (t) => {
  const zonal =
    '<h2 id="data-zone-standard">Data Zone Standard</h2>' +
    open.replace('models"', 'models-1"') +
    table(format, ['gpt-6-luna', 'v3', '✅', '-'], ['zonal', '1', '-', '✅']) +
    '<h2 id="data-zone-provisioned-managed">Data Zone Provisioned Managed</h2>' +
    other.replace('azure"', 'azure-1"') +
    table(format, ['zonal', '1', '✅', '-'])
  stub(t, [availability + zonal, schedule, retired])
  const data = await fetchOfficialCatalog(t.signal)
  const model = data.models.find((m) => m.id === 'gpt-6-luna')!
  assert.deepEqual(model.regions, ['eastus2', 'francecentral', 'japaneast'])
  assert.equal(model.version, undefined)
  assert.equal(model.retirement, undefined)
  assert.deepEqual(model.offerings?.[1], {
    type: 'Data Zone Standard',
    version: 'v3',
    regions: ['eastus2'],
  })
  const proof = catalogEvidence(data)!.availability.get(model.id)!
  assert.deepEqual(proof.get(offeringKey('Data Zone Standard', 'v3', 'eastus2')), [
    'A7.1',
    'gpt-6-luna',
    'v3',
    'eastus2',
    '✅',
  ])
  const z = data.models.find((m) => m.id === 'zonal')!
  assert.equal(z.globalStandard, undefined)
  assert.equal(z.version, '1')
  assert.deepEqual(z.offerings, [
    { type: 'Data Zone Standard', version: '1', regions: ['japaneast'] },
    { type: 'Data Zone Provisioned Managed', version: '1', regions: ['eastus2'] },
  ])
})
test('Global Standard の掲載がない場合も提供表の原本からモデルを取得できる', async (t) => {
  stub(t, [availability.slice(availability.indexOf('<h2 id="standardregional">')), schedule, retired])
  const data = await fetchOfficialCatalog(t.signal)
  assert.deepEqual(
    data.models.filter((m) => m.offerings).map((m) => m.id),
    ['provisioned', 'regional'],
  )
})
test('Global Standard の新しい判定モデルも同じ台帳に収集し、接続や許可は作らない', async (t) => {
  stub(t, [availability.replace('Microsoft-Decision-1.1', 'Microsoft-Decision-9.9'), schedule, retired])
  const data = await fetchOfficialCatalog(t.signal)
  const next = data.models.find((m) => m.id === 'Microsoft-Decision-9.9')!
  assert.equal(next.globalStandard, true)
  assert.equal(next.interfaces, undefined)
  for (const key of ['deployment', 'connection', 'enabled', 'endpoint']) assert.ok(!(key in next))
})
test('lifecycle uses base-model dates, exact versions and historical retirements', async (t) => {
  stub(t)
  const data = await fetchOfficialCatalog(new AbortController().signal)
  const model = (name: string) => data.models.find((m) => m.id === name)!
  assert.equal(model('gpt-6-luna').retirement, '2028-02-29')
  assert.deepEqual(model('gpt-6-luna').retirements, [
    { version: 'v1', date: '2025-01-15' },
    { version: 'v2', date: '2028-02-29' },
  ])
  assert.equal(model('versions').retirements?.length, 2)
  assert.equal(model('versions').retirement, undefined)
  assert.equal(model('no-date').retirement, undefined)
  assert.equal(model('broken').retirement, undefined)
  assert.equal(model('old-1').retirement, '2025-04-30')
  assert.equal(model('old-2').retirement, '2025-04-30')
  assert.equal(model('Old').retirement, '2025-03-01')
  assert.equal(model('Old').version, undefined)
})
test('missing sections and malformed tables cannot replace the prior catalog', async (t) => {
  const partialTabs = availability
    .replace(other, other + '<div class="tabGroup"><a role="tab">one</a><a role="tab">two</a><section>')
    .replace('<h2 id="standardregional">', '</section></div><h2 id="standardregional">')
  for (const pages of [
    [partialTabs, schedule, retired],
    [availability, schedule, retired.replace('v1', 'v2')],
    [availability.replace(other, ''), schedule, retired],
    [availability.replace('✅', '?'), schedule, retired],
    [
      availability.replace('provisioned</td><td>1</td><td>✅', 'provisioned</td><td>1</td><td>?'),
      schedule,
      retired,
    ],
    [availability, '<html></html>', retired],
    [availability, schedule, '<meta name="robots" content="noindex">' + retired],
    [availability, schedule, ''],
  ]) {
    stub(t, pages)
    await assert.rejects(fetchOfficialCatalog(new AbortController().signal), /Microsoft Learn/)
    t.mock.restoreAll()
  }
})
test('提供対象外と明記された地域タブと欠落した地域タブを区別する', async (t) => {
  const tabs =
    availability +
    '<h2 id="data-zone-batch">Data Zone Batch</h2>' +
    open +
    '<div class="tabGroup"><a role="tab">one</a><a role="tab">two</a>' +
    '<section>' +
    table(format, ['batch', 'v2', '-', '✅']) +
    '</section>' +
    '<section><p>Not available</p></section></div>'
  stub(t, [tabs, schedule, retired])
  const data = await fetchOfficialCatalog(t.signal)
  assert.deepEqual(data.models.find((m) => m.id === 'batch')?.offerings, [
    { type: 'Data Zone Batch', version: 'v2', regions: ['japaneast'] },
  ])
  t.mock.restoreAll()
  stub(t, [tabs.replace('Not available', ''), schedule, retired])
  await assert.rejects(fetchOfficialCatalog(t.signal), /Microsoft Learn/)
})
test('cancellation stops before any request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch')
  await assert.rejects(fetchOfficialCatalog(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 0)
})

import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { fetchOfficialRates } from './officialRates.ts'
import { reviewPrices } from './priceReview.ts'
import type { MatchOptions, PriceInference } from './priceMatching.ts'
import type { OfficialRate } from './schema.ts'

const published = (id: string) => ({
  id,
  globalStandard: true,
  provider: 'OpenAI',
  purpose: '',
  regions: ['eastus2'],
})
const catalog = {
  models: [
    published('gpt-image-2.6-flare'),
    published('gpt-image-2.6-sunburst'),
    published('gpt-5.6-sol'),
    published('gpt-transcribe'),
  ],
}
function meter(skuName: string, productName = 'Azure OpenAI Media') {
  return {
    skuName,
    productName,
    meterId: crypto.randomUUID(),
    currencyCode: 'JPY',
    serviceName: 'Foundry Models',
    armRegionName: 'eastus2',
    type: 'Consumption',
    unitOfMeasure: '1M',
    meterName: skuName + ' 1M Tokens',
    retailPrice: 456.789123,
    effectiveStartDate: '2025-04-03T00:00:00Z',
    tierMinimumUnits: 0,
  }
}
const known = meter('6-luna ShortCo Inp Std Gl', 'Azure OpenAI GPT6')
const image = meter('Image-2.6-flare img inp Gl')
const abbrev = meter('Image26 sunbst txt inp Gl')
function priceAPI(t: TestContext, rows: unknown[]) {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ Items: [known, ...rows], NextPageLink: null }),
  )
}
const yes = { group: 1, model: 1, evidence: 1 }
const reply = (...matches: unknown[]) => JSON.stringify({ matches })
async function run(
  owner: AbortSignal,
  infer?: PriceInference,
  prior: OfficialRate[] = [],
  source = catalog,
) {
  const report: MatchOptions['report'] = { accepted: 0, reused: 0, pending: [] }
  const rates = await fetchOfficialRates(owner, source, { prior, report, infer, owner })
  return { rates, report }
}

test('候補は東部の最新適用額に絞り、同日同地域で値が衝突したら推論前に停止する', async (t) => {
  const rows = [
    { ...image, armRegionName: 'Global', retailPrice: 100 },
    { ...image, effectiveStartDate: '2024-01-01', retailPrice: 200 },
    image,
    image,
  ]
  priceAPI(t, rows)
  const infer = t.mock.fn(async () => reply(yes))
  const { rates, report } = await run(t.signal, infer)
  assert.equal(report.accepted, 1)
  assert.equal(rates.find((r) => r.match)?.yen, image.retailPrice)
  rows.push({ ...image, retailPrice: 300 })
  await assert.rejects(run(t.signal, infer), /Azure/)
  assert.equal(infer.mock.callCount(), 1)
})

test('候補だけを1回で突合し、同じSKU群の金額は各原本から別々に取得する', async (t) => {
  const output = { ...meter('Image-2.6-flare img opt Gl'), retailPrice: 901.2 }
  const text = meter('5.6 sol ShortCo Cd Inp Std Gl', 'Azure OpenAI GPT5')
  const long = meter('5.6 sol LongCo Inp Std Gl', 'Azure OpenAI GPT5')
  const audio = {
    ...meter('gpt-transcribe Gl'),
    meterName: 'gpt-transcribe Gl Unit',
    unitOfMeasure: '1 Hour',
  }
  priceAPI(t, [image, output, text, long, audio, abbrev])
  const calls: string[] = []
  const { rates, report } = await run(t.signal, async (_, input) => {
    calls.push(input)
    const { models, groups } = JSON.parse(input)
    return reply(
      ...groups.map((group: { group: number; name: string }) => ({
        group: group.group,
        model: models.find(
          (m: { id: string }) =>
            m.id ===
            {
              'Image-2.6-flare': 'gpt-image-2.6-flare',
              '5.6 sol': 'gpt-5.6-sol',
              'gpt-transcribe': 'gpt-transcribe',
              'Image26 sunbst': 'gpt-image-2.6-sunburst',
            }[group.name],
        )?.model,
        evidence: 1,
      })),
    )
  })
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0]).groups.length, 4)
  for (const row of [known, image, output, text, long, audio, abbrev])
    for (const value of [row.meterId, row.effectiveStartDate, String(row.retailPrice), known.meterName])
      assert.ok(!calls[0].includes(value))
  assert.equal(report.accepted, 5)
  assert.equal(report.pending[0].name, 'Image26 sunbst')
  assert.equal(rates.length, 6)
  assert.equal(rates.find((r) => r.meterId === output.meterId)?.yen, 901.2)
  assert.equal(rates.find((r) => r.meterId === text.meterId)?.kind, 'cacheRead')
  assert.equal(rates.find((r) => r.meterId === long.meterId)?.kind, 'other')
  assert.equal(rates.find((r) => r.meterId === audio.meterId)?.perMillion, undefined)
  assert.ok(!rates.find((r) => r.meterId === abbrev.meterId))
})

test('隔離試行と初期設定は推論を行わず、承認済み対応だけを最新価格で再検証する', async (t) => {
  const current = { ...image }
  priceAPI(t, [current])
  assert.equal((await run(t.signal)).rates.length, 1)
  const { rates: prior } = await run(t.signal, async () => reply(yes))
  current.retailPrice = 7
  const { rates, report } = await run(t.signal, undefined, prior)
  assert.equal(report.reused, 1)
  assert.equal(rates.find((r) => r.match)?.yen, 7)
  current.meterId = crypto.randomUUID()
  const changed = await run(t.signal, undefined, prior)
  assert.equal(changed.report.reused, 0)
  assert.throws(() => reviewPrices(changed.rates, prior, new Date().toISOString()), /欠落/)
})

test('制約外の価格、廃止済み、地域外、異なる提供元を送信しない', async (t) => {
  const rows: unknown[] = [
    meter('Image-2.6-flare img Batch inp Gl'),
    meter('Image-2.6-flare img inp DZ'),
    meter('Image-2.6-flare img Flex inp Gl'),
    meter('Image-2.6-flare img pp inp Gl'),
    ...[
      { currencyCode: 'USD' },
      { type: 'Reservation' },
      { serviceName: 'Foundry Tools' },
      { armRegionName: 'japaneast' },
      { effectiveStartDate: '2999-01-01' },
      { tierMinimumUnits: 1 },
      { retailPrice: 0 },
      { unitOfMeasure: '1K' },
      { skuName: abbrev.skuName },
      { meterName: 'unrelated' },
      { meterId: 'unknown' },
    ].map((v) => ({ ...image, ...v })),
  ]
  priceAPI(t, rows)
  const calls = t.mock.fn(async () => reply(yes))
  await run(t.signal, calls)
  rows.push(image)
  for (const change of [
    { globalStandard: false },
    { regions: ['japaneast'] },
    { provider: 'Other' },
    { retirement: '2025-01-01' },
  ]) {
    await run(t.signal, calls, [], { models: [{ ...catalog.models[0], ...change }] })
  }
  assert.equal(calls.mock.callCount(), 0)
})

test('誤提案、保留、応答不正や障害は既存単価に影響させず、呼出元の中止は伝播する', async (t) => {
  priceAPI(t, [image])
  for (const value of [
    reply({ ...yes, model: 2 }),
    reply({ ...yes, evidence: 2 }),
    reply({ group: 1, model: 0, evidence: 0 }),
    reply({ ...yes, model: 99 }),
    reply({ ...yes, model: '1' }),
    reply({ ...yes, yen: 1 }),
    reply({ ...yes, group: 2 }),
    reply(yes, yes),
    reply(),
    '{',
  ]) {
    const { rates, report } = await run(t.signal, async () => value)
    assert.deepEqual(
      rates.map((r) => r.meterId),
      [known.meterId],
    )
    assert.equal(report.pending.length, 1)
  }
  const fail = await run(t.signal, async () => {
    throw Error('private')
  })
  assert.ok(fail.report.failed)
  assert.ok(!JSON.stringify(fail).includes('private'))
  const controller = new AbortController()
  await assert.rejects(
    run(controller.signal, async () => {
      controller.abort()
      return reply(yes)
    }),
    { name: 'AbortError' },
  )
})

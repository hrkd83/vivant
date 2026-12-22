import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fetchOfficialRates } from './officialRates.ts'
import { serviceMeter } from './serviceRates.ts'
import { reviewPrices } from './priceReview.ts'
import type { OfficialRate } from './schema.ts'

function meter(skuName: string, productName = 'Azure OpenAI GPT6', retailPrice = 15.9095) {
  return {
    currencyCode: 'JPY',
    tierMinimumUnits: 0,
    retailPrice,
    armRegionName: 'eastus2',
    effectiveStartDate: '2024-06-01T00:00:00Z',
    meterId: crypto.randomUUID(),
    meterName: skuName + ' 1M Tokens',
    productName,
    skuName,
    serviceName: 'Foundry Models',
    unitOfMeasure: '1M',
    type: 'Consumption',
  }
}
const input = meter('6-luna ShortCo Inp Std Gl')
const decision = meter('Decision 1.1 Gl', 'Microsoft Decision Models', 6.682)
const documentRead = {
  ...meter('S0', 'Azure Document Intelligence', 225),
  serviceName: 'Foundry Tools',
  meterName: 'S0 Read Pages',
  unitOfMeasure: '1K',
}
const page = (Items: unknown[], NextPageLink: string | null = null) =>
  Response.json({ Items, NextPageLink, Count: Items.length })

test('世代追加時も公開SKUとメーターが一致する版の単価だけを採用する', async (t) => {
  const live = {
    ...meter('Live 9.9 Gl', 'Azure OpenAI Media'),
    meterName: 'Live 9.9 Gl Unit',
    unitOfMeasure: '1 Hour',
  }
  const next = meter('Decision 9.9 Gl', 'Microsoft Decision Models')
  t.mock.method(globalThis, 'fetch', async () =>
    page([live, next, { ...next, meterName: decision.meterName }]),
  )
  assert.deepEqual(
    (await fetchOfficialRates(t.signal)).map((r) => r.model),
    ['gpt-live-9.9', 'microsoft-decision-9.9'],
  )
})

test('同じ課金IDの表記変更だけを許し、版や課金区分の変更は反映しない', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => page([input]))
  const rates = await fetchOfficialRates(t.signal)
  const check = (name: string) =>
    reviewPrices([{ ...rates[0], meter: name }], rates, new Date().toISOString())
  assert.equal(check('GPT 6 Luna ShCo Inp Std Gl 1M Tokens').priceReview.rows[0].change, 'unchanged')
  assert.throws(() => check('6-luna LongCo Inp Std Gl 1M Tokens'), /矛盾/)
  assert.throws(() => check('6.1-luna ShortCo Inp Std Gl 1M Tokens'), /矛盾/)
  assert.throws(() => check('6-luna ShortCo Inp Flex Gl 1M Tokens'), /矛盾/)
})

test('公開料金に認証なしで問い合わせ、ページを跨いで最新の適用済みJPY従量料金を採用する', async (t) => {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    const parsed = new URL(url)
    assert.equal(parsed.origin + parsed.pathname, 'https://prices.azure.com/api/retail/prices')
    assert.equal(init.method, 'GET')
    assert.deepEqual(init.headers, { Accept: 'application/json' })
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.signal, t.signal)
    assert.equal(parsed.searchParams.get('currencyCode'), "'JPY'")
    const filter = parsed.searchParams.get('$filter')!
    for (const name of [
      'eastus2',
      'global',
      'Consumption',
      'Azure OpenAI GPT6',
      'Microsoft Decision Models',
      'Azure OpenAI Media',
      'Azure OpenAI',
      'Azure Speech',
      'Azure Document Intelligence',
      'Microsoft Web IQ',
      'Azure Translator',
      'Azure Language',
      'Azure Content Understanding',
      'Azure Vision',
      'Azure AI Search',
      'Content Safety',
      'Azure Custom Vision',
      'Immersive Reader',
    ])
      assert.ok(filter.includes(name))
    if (calls.length === 1) {
      parsed.searchParams.set('$skip', '1000')
      return page(
        [input, { ...decision, armRegionName: 'global', retailPrice: 8 }],
        parsed.href.replace('prices.azure.com/', 'prices.azure.com:443/'),
      )
    }
    assert.equal(parsed.searchParams.get('$skip'), '1000')
    return page(
      [
        { ...input, retailPrice: 16, effectiveStartDate: '2025-01-01T00:00:00Z' },
        { ...input, retailPrice: 99, effectiveStartDate: '2999-01-01T00:00:00Z' },
        input,
        decision,
        decision,
      ],
      '',
    )
  })
  const rates = await fetchOfficialRates(t.signal)
  assert.equal(calls.length, 2)
  assert.deepEqual(rates, [
    {
      model: 'gpt-6-luna',
      meterId: input.meterId,
      meter: input.meterName,
      region: 'eastus2',
      kind: 'input',
      unit: '1M',
      yen: 16,
      perMillion: 16,
      effective: '2025-01-01T00:00:00Z',
    },
    {
      model: 'microsoft-decision-1.1',
      meterId: decision.meterId,
      meter: decision.meterName,
      region: 'eastus2',
      kind: 'input',
      unit: '1M',
      yen: 6.682,
      perMillion: 6.682,
      effective: decision.effectiveStartDate,
    },
  ])
})

test('台帳に掲載された新しい標準モデルは販売名の区切りや大文字が違っても版を保つ', async (t) => {
  const next = meter('GPT 6.7-Astra ShCo Inp Std Gl')
  const live = {
    ...meter('GPT Live-2.5 Gl', 'Azure OpenAI Media'),
    meterName: 'GPT Live-2.5 Gl Unit',
    unitOfMeasure: '1 Hour',
  }
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      next,
      live,
      meter('6.7-astra ShCo Opt Flex Gl'),
      meter('6.8-astra ShCo Inp Std Gl'),
      meter('6.9-astra ShCo Inp Std Gl'),
      meter('6.70-astra ShCo Inp Std Gl'),
    ]),
  )
  const entry = {
    id: 'gpt-6.7-astra',
    provider: 'OpenAI',
    purpose: '',
    regions: ['eastus2'],
    globalStandard: true,
  }
  const rates = await fetchOfficialRates(t.signal, {
    models: [
      entry,
      { ...entry, id: 'gpt-6.8-astra', globalStandard: false },
      { ...entry, id: 'gpt-6.9-astra', provider: 'Other' },
    ],
  })
  assert.deepEqual(
    rates.map((r) => [r.model, r.kind]),
    [
      ['gpt-6.7-astra', 'input'],
      ['gpt-live-2.5', 'other'],
    ],
  )
})

test('Azureサービスの製品・地域・課金単位を照合して明細と表示に同じ次元を使う', async (t) => {
  const cases = [
    ['Azure Language', 'Standard', 'Standard Text Records', '1K', 'azure:language', '1,000レコード'],
    [
      'Content Safety',
      'Standard',
      'Standard Text Records',
      '1K',
      'azure:catalog:content-safety',
      '1,000レコード',
    ],
    ['Content Safety', 'Standard', 'Standard Images', '1K', 'azure:catalog:content-safety', '1,000画像'],
    [
      'Azure Translator',
      'S1 Standard',
      'S1 Standard Characters',
      '1M',
      'azure:catalog:translator',
      '100万文字',
    ],
    [
      'Azure Vision',
      'Image Analysis Group 2',
      'Image Analysis Group 2 Transactions',
      '1K',
      'azure:catalog:vision',
      '1,000件',
    ],
    [
      'Azure Content Understanding',
      'Doc Content Extraction Basic',
      'Doc Content Extraction Basic Pages',
      '1K',
      'azure:catalog:content-understanding',
      '1,000ページ',
    ],
    [
      'Azure AI Search',
      'Agentic Retrieval Low Reasoning',
      'Agentic Retrieval Low Reasoning Tokens',
      '1K',
      'azure:catalog:foundry-iq',
      '1,000トークン',
    ],
    ['Azure AI Search', 'Basic', 'Basic Unit', '1 Hour', 'azure:catalog:foundry-iq', '1検索ユニット・時間'],
    ['Azure Custom Vision', 'S0', 'S0 Image Storage', '1K', 'azure:catalog:custom-vision', '1,000画像・月'],
    [
      'Immersive Reader',
      'Commercial',
      'Commercial Characters',
      '1M',
      'azure:catalog:immersive-reader',
      '100万文字',
    ],
  ]
  const rows = cases.map(([product, sku, meterName, unitOfMeasure]) => ({
    ...meter(sku, product),
    meterName,
    unitOfMeasure,
    serviceName: product === 'Azure AI Search' ? 'Azure Cognitive Search' : 'Foundry Tools',
    armRegionName: ['Azure Translator', 'Immersive Reader'].includes(product) ? 'Global' : 'eastus2',
    tierMinimumUnits: product === 'Immersive Reader' ? 3 : 0,
  }))
  const invalid = rows.flatMap((row) =>
    [
      { tierMinimumUnits: 1 },
      { skuName: 'Free' },
      { armRegionName: row.armRegionName === 'Global' ? 'eastus2' : 'Global' },
      { serviceName: 'Other' },
      { unitOfMeasure: '1' },
      { meterName: row.meterName + ' - Free' },
    ].map((overrides) => ({ ...row, ...overrides, meterId: crypto.randomUUID() })),
  )
  const reader = rows.at(-1)!
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      ...rows,
      ...invalid,
      { ...reader, tierMinimumUnits: 0, retailPrice: 0 },
      { ...reader, tierMinimumUnits: 0, retailPrice: 1, meterId: crypto.randomUUID() },
    ]),
  )
  const rates = await fetchOfficialRates(t.signal)
  assert.equal(rates.length, rows.length)
  const review = reviewPrices(rates, [], new Date().toISOString()).priceReview
  rows.forEach((row, i) => {
    const match = review.rows.find((r) => r.current.meterId === row.meterId)!
    assert.equal(match.current.model, cases[i][4])
    assert.equal(
      match.current.perMillion,
      row.meterName.endsWith(' Tokens') ? row.retailPrice * 1000 : undefined,
    )
    assert.equal(match.unitLabel, row.unitOfMeasure + '（' + cases[i][5] + '）')
    assert.equal(serviceMeter(match.current)?.quantity, cases[i][5])
  })
  assert.match(serviceMeter(rates.find((r) => r.meterId === reader.meterId)!)!.label, /300万文字超過分/)
})

test('Document IntelligenceのReadは別料金、LayoutとInvoiceは同じ千ページ単価を表示する', async (t) => {
  const prebuilt = {
    ...documentRead,
    meterName: 'S0 Pre-built Pages',
    meterId: crypto.randomUUID(),
    retailPrice: 1500,
  }
  t.mock.method(globalThis, 'fetch', async () => page([documentRead, prebuilt]))
  const rates = await fetchOfficialRates(t.signal)
  assert.match(serviceMeter(rates[0])!.label, /Layout.*Invoice/)
  assert.deepEqual(
    rates,
    [prebuilt, documentRead].map((row) => ({
      model: 'azure:document-read',
      meterId: row.meterId,
      meter: row.meterName,
      kind: 'other',
      unit: '1K',
      region: 'eastus2',
      effective: row.effectiveStartDate,
      yen: row.retailPrice,
    })),
  )
})

test('Document Intelligenceのバッチ・旧製品・別SKU・上位料金帯を除外する', async (t) => {
  const excluded = [
    { meterName: 'S0 Batch Read Pages' },
    { meterName: 'S0 Batch Pre-built Pages' },
    { productName: 'Azure Form Recognizer' },
    { serviceName: 'Foundry Models' },
    { skuName: 'S1' },
    { armRegionName: 'global' },
    { unitOfMeasure: '1M' },
    { tierMinimumUnits: 1000 },
  ].map((data) => ({ ...documentRead, ...data, meterId: crypto.randomUUID() }))
  t.mock.method(globalThis, 'fetch', async () => page([decision, ...excluded]))
  assert.deepEqual(
    (await fetchOfficialRates(t.signal)).map((r) => r.meterId),
    [decision.meterId],
  )
})

test('Web IQはGlobalのWeb Transactionsを検索千件単位で扱い、Bingや別のSKUと区別する', async (t) => {
  const web = {
    ...meter('Web', 'Microsoft Web IQ', 1200),
    serviceName: 'MS Bing Services',
    armRegionName: 'Global',
    meterName: 'Web Transactions',
    unitOfMeasure: '1K',
  }
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      web,
      { ...web, productName: 'Grounding with Bing', retailPrice: 2 },
      { ...web, skuName: 'Auto', retailPrice: 3 },
      { ...web, armRegionName: 'eastus2', retailPrice: 4 },
      { ...web, unitOfMeasure: '1M', retailPrice: 5 },
    ]),
  )
  const rates = await fetchOfficialRates(t.signal)
  assert.deepEqual(rates, [
    {
      model: 'web-iq:search',
      meterId: web.meterId,
      kind: 'other',
      meter: web.meterName,
      unit: '1K',
      region: 'global',
      effective: web.effectiveStartDate,
      yen: 1200,
    },
  ])
})

test('消費量に使う短文標準料金をモデル別に識別し、長文・キャッシュ読み書き・画像を区別する', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      { ...meter('6.1-sol ShortCo Cd Inp Std Gl'), armSkuName: '6-astraMI ShCo Cd Inp Std Gl' },
      meter('6.2-astra ShCo Cd Wr Std Gl'),
      meter('61 terra ShortCo Opt std Gl'),
      meter('6-luna LongCo Inp Std Gl'),
      meter('6.2-sol LoCo Opt Std Gl'),
      meter('Image-2.5-flare txt inp Gl', 'Azure OpenAI Media'),
      meter('Image-2.5-flare img inp Gl', 'Azure OpenAI Media'),
      meter('Image-2.5-sunburst img opt Gl', 'Azure OpenAI Media'),
    ]),
  )
  const rates = await fetchOfficialRates(t.signal)
  assert.deepEqual(
    rates.map((r) => r.model + '/' + r.kind).sort(),
    [
      'gpt-6.1-sol/cacheRead',
      'gpt-6.2-astra/cacheWrite',
      'gpt-6.1-terra/output',
      'gpt-6-luna/other',
      'gpt-6.2-sol/other',
      'gpt-image-2.5-flare/other',
      'gpt-image-2.5-flare/other',
      'gpt-image-2.5-sunburst/other',
    ].sort(),
  )
})

test('埋め込みの1Kトークンだけを100万換算し、TTS文字数・STT時間・Live時間は原単位のまま', async (t) => {
  const speech = {
    ...meter('S1', 'Azure Speech'),
    serviceName: 'Foundry Tools',
    isPrimaryMeterRegion: false,
  }
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      {
        ...meter('text-embedding-3-small-glbl', 'Azure OpenAI', 0.0032),
        meterName: 'text-embedding-3-small-glbl Tokens',
        unitOfMeasure: '1K',
      },
      { ...speech, meterName: 'S1 Neural Text To Speech Characters', retailPrice: 2386.425 },
      {
        ...speech,
        meterName: 'S1 Speech To Text',
        unitOfMeasure: '1 Hour',
        meterId: crypto.randomUUID(),
        retailPrice: 159.095,
      },
      {
        ...meter('Live 1 Gl', 'Azure OpenAI Media', 477.285),
        meterName: 'Live 1 Gl Unit',
        unitOfMeasure: '1 Hour',
      },
    ]),
  )
  const rates = await fetchOfficialRates(t.signal)
  assert.deepEqual(
    rates.map((r) => [r.model, r.unit, r.yen, r.perMillion]),
    [
      ['gpt-live-1', '1 Hour', 477.285, undefined],
      ['speech:stt', '1 Hour', 159.095, undefined],
      ['speech:tts', '1M', 2386.425, undefined],
      ['text-embedding-3-small', '1K', 0.0032, 3.2],
    ],
  )
})

test('対象外の通貨・地域・単位・SKU・割引枠を取り込まず、利用不可モデルを類似名で埋めない', async (t) => {
  const excluded = [
    { currencyCode: 'USD' },
    { armRegionName: 'japaneast' },
    { unitOfMeasure: '1K' },
    { tierMinimumUnits: 1 },
    { type: 'DevTestConsumption' },
    { productName: 'Azure OpenAI GPT5' },
    { serviceName: 'Unknown' },
    { skuName: '6-sol ShortCo Inp Std Gl' },
    { meterId: 'invalid' },
    { effectiveStartDate: 'unknown' },
    { retailPrice: '11' },
    { retailPrice: -10 },
  ].map((data) => ({ ...input, ...data, meterId: data.meterId ?? crypto.randomUUID() }))
  t.mock.method(globalThis, 'fetch', async () =>
    page([
      ...excluded,
      meter('6-luna ShortCo Inp Std DZ'),
      meter('6-luna ShortCo Inp Flex Gl'),
      meter('6-luna ShortCo Inp PP Gl'),
      meter('6luna ShCo Cd Wr 12hr Gl'),
      meter('6.5-sol ShortCo Inp Std Gl'),
      meter('Decision 1.1 DZ', 'Microsoft Decision Models'),
      meter('Microsoft Decision 1', 'Microsoft Decision Models'),
      {
        ...meter('text-embedding-3-large-grader', 'Azure OpenAI'),
        meterName: 'text-embedding-3-large-grader Tokens',
        unitOfMeasure: '1K',
      },
      {
        ...meter('S1', 'Azure Speech'),
        serviceName: 'Foundry Tools',
        meterName: 'S1 Custom Speech To Text',
        unitOfMeasure: '1 Hour',
      },
      decision,
    ]),
  )
  const rates = await fetchOfficialRates(t.signal)
  assert.deepEqual(
    rates.map((r) => r.meterId),
    [decision.meterId],
  )
})

test('ページングで別ホストや別条件に進まず、ループ、矛盾、途中失敗、空データは成功にしない', async (t) => {
  const replies = [
    (next: URL) => page([input], next.href.replace('prices.azure.com', 'other.invalid')),
    (next: URL) => page([input], next.href.replace('JPY', 'USD')),
    (next: URL) => page([input], next.href.replace('eastus2', 'other')),
    (next: URL) => page([input], next.href.replace('1000', '0')),
    () => page([input, { ...input, retailPrice: 50 }]),
    () => page([input, { ...decision, meterId: input.meterId }]),
    () => Response.json({ Items: [input], Count: 2, NextPageLink: null }),
    () => new Response('private body', { status: 503 }),
    () => page([]),
    () => Response.json({ Items: [input] }),
    () => page([{ ...input, currencyCode: 'USD' }]),
  ]
  const calls = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const next = new URL(url)
    next.searchParams.set('$skip', '1000')
    return replies.shift()!(next)
  })
  const count = replies.length
  for (let n = 0; n < count; n++) await assert.rejects(fetchOfficialRates(t.signal), /Azure/)
  assert.equal(calls.mock.callCount(), count)
})

test('中断時に既存の単価を上書きする部分結果を返さない', async (t) => {
  const controller = new AbortController()
  const calls = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    return page([input])
  })
  await assert.rejects(fetchOfficialRates(AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(fetchOfficialRates(controller.signal), { name: 'AbortError' })
  assert.equal(calls.mock.callCount(), 1)
})

test('配布用の公開価格スナップショットは課金メーターと適用日を保持し、トークン以外は換算しない', () => {
  const rows: OfficialRate[] = JSON.parse(
    readFileSync(new URL('./officialRatesSnapshot.json', import.meta.url), 'utf8'),
  )
  assert.ok(rows.length > 0)
  assert.equal(new Set(rows.map((r) => r.meterId)).size, rows.length)
  for (const row of rows) {
    assert.ok(
      row.meterId && row.meter && row.model && row.yen > 0 && Number.isFinite(Date.parse(row.effective)),
    )
    assert.ok(['global', 'eastus2'].includes(row.region))
    assert.equal(
      row.perMillion,
      row.meter.endsWith(' Tokens') ? row.yen * (row.unit === '1K' ? 1000 : 1) : undefined,
    )
  }
})

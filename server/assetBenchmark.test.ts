import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { initAIConfig, installLocalFoundry } from './ai-config.ts'
import { benchmarkTool } from './assetBenchmark.ts'
import { assetCharge } from './assetCharge.ts'
import { acceptInventory, currentRates, pricedAt, publishRates } from './modelRegistry.ts'
import type { OfficialRate, WorkTool } from './schema.ts'

const route = { resource: 'local-evaluation', keyResourceGroup: 'test' }
const embedding: WorkTool = { kind: 'embedding', model: 'text-embedding-3-small', reason: '検索' }
const image: WorkTool = { kind: 'image', model: 'gpt-image-2.5-flare', reason: '案内画像' }
const all = [embedding.model, 'text-embedding-3-large', image.model, 'gpt-image-2.5-sunburst']
const signal = new AbortController().signal
const task = { role: '調査', instruction: '社外秘の職務指示', private: '未承認の資料' }
const prompt = '青い空の下、白い塔の右に赤い花畑'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const samples = [
  { passage: '白い塔は朝9時に開きます。', question: '塔は何時から見学できますか？' },
  { passage: '海辺の公園には桜があります。', question: '春の花を楽しめるのはどこですか？' },
  { passage: '街の公会堂に駐車場があります。', question: '車はどこに置けますか？' },
]
function response(result: unknown) {
  return Response.json({
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: JSON.stringify(result) }],
      },
    ],
  })
}
function setup(
  t: TestContext,
  send: (url: string, body: Record<string, unknown>) => Response,
  assetModels = all,
) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  t.after(() => initAIConfig())
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: { text: 'local-evaluation/gpt-6-luna', voice: 'local-evaluation/gpt-live-1' },
      assetModels,
      speech: true,
    }),
    'not-a-real-azure-key-for-testing',
  )
  const calls: { url: string; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    calls.push({ url, body })
    return send(url, body)
  })
  return calls
}

test('同種が一つ、対象外、未接続の指定では架空データも生成しない', async (t) => {
  const calls = setup(t, () => assert.fail('外部送信'), [embedding.model, image.model])
  assert.equal(await benchmarkTool(embedding, task, signal), undefined)
  assert.equal(await benchmarkTool(image, task, signal), undefined)
  assert.equal(await benchmarkTool({ ...image, model: all[3] }, task, signal), undefined)
  assert.equal(
    await benchmarkTool({ kind: 'stt', model: 'speech:stt', reason: '文字起こし' }, task, signal),
    undefined,
  )
  assert.equal(calls.length, 0)
})
test('同じ架空資料と3つの質問で上位1件の一致数を比較し、元の業務情報を照合先には送らない', async (t) => {
  const calls = setup(t, (url, body) => {
    if (url.endsWith('/responses')) return response({ samples })
    const [question] = body.input as string[]
    const index = samples.findIndex((s) => s.question === question)
    const expected = body.model === embedding.model ? 0 : index
    const ids = [expected, 0, 1, 2]
    return Response.json({
      data: ids.map((id, index) => ({ index, embedding: [0, 1, 2].map((n) => Number(n === id)) })),
    })
  })
  const result = await benchmarkTool(embedding, task, signal)
  assert.equal(result?.winner, all[1])
  assert.equal(result?.cases, 3)
  assert.deepEqual(
    result?.scores.map((s) => s.correct),
    [1, 3],
  )
  assert.equal(
    result?.scores.some((s) => 'estimatedYen' in s),
    false,
  )
  assert.equal(calls.length, 7)
  assert.equal(calls[0].body.store, false)
  assert.deepEqual(JSON.parse(String(calls[0].body.input)), {
    role: task.role,
    instruction: task.instruction,
  })
  assert.doesNotMatch(JSON.stringify(calls.slice(1)), /社外秘|未承認/)
  assert.doesNotMatch(JSON.stringify(result), /白い塔|海辺|公会堂|社外秘/)
})

test('合成した画像はモデル名を伏せ、判定にPNGと架空の依頼のみを渡す', async (t) => {
  const calls = setup(t, (url, body) => {
    if (url.endsWith('/images/generations')) return Response.json({ data: [{ b64_json: png }] })
    if (typeof body.input === 'string') return response({ prompt })
    return response({
      image1: { subject: true, composition: false, clarity: true },
      image2: { subject: true, composition: true, clarity: true },
    })
  })
  const result = await benchmarkTool(image, task, signal)
  assert.equal(result?.winner, all[3])
  assert.equal(result?.cases, 4)
  assert.deepEqual(
    result?.scores.map((s) => s.correct),
    [3, 4],
  )
  assert.match(result!.basis, /1×1/)
  assert.equal(calls.length, 4)
  assert.equal(calls[1].body.prompt, prompt)
  assert.equal(calls[2].body.prompt, prompt)
  const judge = calls[3].body
  assert.equal(judge.store, false)
  assert.deepEqual(judge.input, [
    {
      role: 'user',
      content: [
        { type: 'input_text', text: prompt },
        { type: 'input_image', image_url: 'data:image/png;base64,' + png },
        { type: 'input_image', image_url: 'data:image/png;base64,' + png },
      ],
    },
  ])
  assert.doesNotMatch(JSON.stringify(judge), /gpt-image|社外秘|未承認/)
  assert.doesNotMatch(JSON.stringify(result), /iVBOR|社外秘|花畑/)
})

test('視覚確認が使えないときは画質未評価と明記し、失敗した画像は勝者にしない', async (t) => {
  setup(t, (url, body) => {
    if (url.endsWith('/images/generations'))
      return body.model === image.model
        ? Response.json({ data: [{ b64_json: png }] })
        : new Response(null, { status: 429 })
    if (typeof body.input === 'string') return response({ prompt })
    return new Response(null, { status: 400 })
  })
  const result = await benchmarkTool(image, task, signal)
  assert.equal(result?.winner, image.model)
  assert.equal(result?.cases, 1)
  assert.deepEqual(
    result?.scores.map((s) => s.correct),
    [1, 0],
  )
  assert.match(result!.basis, /画質は未評価/)
  assert.match(result!.basis, /生成失敗/)
})

test('生成データが業務の指示をそのまま含む場合と、全候補が失敗した場合は勝者を記録しない', async (t) => {
  let valid = false
  const calls = setup(t, (url) =>
    url.endsWith('/responses')
      ? response({ prompt: valid ? prompt : task.instruction })
      : new Response(null, { status: 503 }),
  )
  await assert.rejects(benchmarkTool(image, task, signal), /架空データ/)
  assert.equal(calls.length, 1)
  valid = true
  await assert.rejects(benchmarkTool(image, task, signal), /PNG/)
  assert.equal(calls.length, 4)
})
test('視覚評価時の中断を、画像生成の成功だけで代用しない', async (t) => {
  const controller = new AbortController()
  setup(t, (url, body) => {
    if (url.endsWith('/images/generations')) return Response.json({ data: [{ b64_json: png }] })
    if (typeof body.input === 'string') return response({ prompt })
    controller.abort()
    return new Response(null, { status: 400 })
  })
  await assert.rejects(benchmarkTool(image, task, controller.signal), { name: 'AbortError' })
})

function pricing(t: TestContext) {
  const saved = currentRates()
  const asOf = pricedAt()
  t.after(() => publishRates(saved, asOf))
  const row = (model: string, perMillion: number, part?: string): OfficialRate => ({
    model,
    kind: part ? 'other' : 'input',
    meterId: crypto.randomUUID(),
    region: 'eastus2',
    effective: '2024-01-01T00:00:00Z',
    unit: part ? '1M' : '1K',
    yen: part ? perMillion : perMillion / 1000,
    perMillion,
    meter: part
      ? model.replace('gpt-image-', 'Image-') + ' ' + part + ' Gl 1M Tokens'
      : model + '-glbl Tokens',
  })
  const rates = [
    row(embedding.model, 10),
    row(all[1], 5),
    ...all
      .slice(2)
      .flatMap((model, i) => [
        row(model, 100, 'txt inp'),
        row(model, 10, 'txt cd inp'),
        row(model, 200, 'img inp'),
        row(model, 20, 'img cd inp'),
        row(model, i === 0 ? 400 : 300, 'img opt'),
      ]),
  ]
  publishRates(rates, '2025-01-02')
  return rates
}

test('埋め込みは全3問の実測トークンを合算し、同点なら安い候補を採用。一部しか計測できなければ未算出', async (t) => {
  pricing(t)
  let omit = false
  setup(t, (url, body) => {
    if (url.endsWith('/responses')) return response({ samples })
    const [question] = body.input as string[]
    const expected = samples.findIndex((s) => s.question === question)
    return Response.json({
      usage:
        omit && body.model === all[1] && expected === 1
          ? undefined
          : { prompt_tokens: 100, total_tokens: 100 },
      data: [expected, 0, 1, 2].map((id, index) => ({
        index,
        embedding: [0, 1, 2].map((x) => Number(id === x)),
      })),
    })
  })
  const priced = await benchmarkTool(embedding, task, signal)
  assert.equal(priced?.winner, all[1])
  assert.deepEqual(
    priced?.scores.map((s) => s.estimatedYen),
    [0.003, 0.0015],
  )
  assert.match(priced!.basis, /2025-01-02/)
  assert.doesNotMatch(JSON.stringify(priced), /prompt_tokens|usage/)
  omit = true
  const partial = await benchmarkTool(embedding, task, signal)
  assert.deepEqual(
    partial?.scores.map((s) => s.estimatedYen),
    [0.003, undefined],
  )
  assert.match(partial!.basis, /揃わない/)
})

const imageUsage = {
  input_tokens: 50,
  input_tokens_details: { text_tokens: 30, image_tokens: 20 },
  output_tokens: 100,
  output_tokens_details: { image_tokens: 100, text_tokens: 0 },
  total_tokens: 150,
}

test('画像の略称は照合済みの同じ単価群だけで換算し、別の提供形態には転用しない', (t) => {
  const rates = pricing(t)
  t.after(() => acceptInventory(undefined))
  const expected = assetCharge(image.model, imageUsage)
  assert.ok(expected)
  const id = 'gpt-image-2.6-sunburst'
  const prices = rates
    .filter((r) => r.model === image.model)
    .map((r) => {
      const meter = r.meter.replace('Image-2.5-flare', 'Image26 sunbst')
      const match = {
        sku: meter.replace(' 1M Tokens', ''),
        product: 'Azure OpenAI Media',
        reason: '照合済み',
      }
      return { ...r, model: id, meter, match }
    })
  publishRates(prices, '2025-01-02')
  assert.equal(assetCharge(id, imageUsage), expected)
  publishRates(
    prices.map((r) => ({ ...r, match: undefined })),
    '2025-01-02',
  )
  assert.equal(assetCharge(id, imageUsage), undefined)
  publishRates(
    prices.map((r) => (r.meter.includes(' img opt ') ? { ...r, region: 'other' } : r)),
    '2025-01-02',
  )
  assert.equal(assetCharge(id, imageUsage), undefined)
  publishRates(prices, '2025-01-02')
  for (const sku of ['Standard', 'DataZoneStandard', 'GlobalProvisionedManaged']) {
    acceptInventory([{ id, name: id, version: '2.6', state: 'Succeeded', sku }])
    assert.equal(assetCharge(id, imageUsage), undefined)
  }
})
test('画像比較は生成の入力・出力別の単価を使い、視覚評価が同点の場合だけ費用を優先する', async (t) => {
  pricing(t)
  let same = true
  setup(t, (url, body) => {
    if (url.endsWith('/images/generations'))
      return Response.json({ data: [{ b64_json: png }], usage: imageUsage })
    if (typeof body.input === 'string') return response({ prompt })
    return response({
      image1: { subject: true, composition: true, clarity: true },
      image2: { subject: true, composition: same, clarity: true },
    })
  })
  const tied = await benchmarkTool(image, task, signal)
  assert.equal(tied?.winner, all[3])
  assert.deepEqual(
    tied?.scores.map((s) => s.estimatedYen),
    [0.047, 0.037],
  )
  same = false
  const different = await benchmarkTool(image, task, signal)
  assert.equal(different?.winner, image.model)
  assert.doesNotMatch(JSON.stringify(different), /input_tokens|usage/)
})

test('キャッシュ内訳の判明分だけを換算し、未登録の単価や矛盾した利用量をゼロ円扱いしない', (t) => {
  const rates = pricing(t)
  const cached = (text_tokens: number, image_tokens: number) => ({
    ...imageUsage,
    input_tokens_details: { text_tokens, image_tokens, cached_tokens: 10 },
  })
  assert.equal(assetCharge(image.model, cached(50, 0)), 0.0441)
  assert.equal(assetCharge(image.model, cached(0, 50)), 0.0482)
  for (const invalid of [
    undefined,
    {},
    cached(30, 20),
    cached(30, 50),
    { ...imageUsage, output_tokens_details: { image_tokens: 90, text_tokens: 10 } },
    { ...imageUsage, input_tokens_details: undefined },
    { ...imageUsage, total_tokens: 90 },
    { ...imageUsage, output_tokens: -5 },
  ])
    assert.equal(assetCharge(image.model, invalid), undefined)
  assert.equal(assetCharge(embedding.model, { prompt_tokens: 23, total_tokens: 19 }), undefined)
  assert.equal(assetCharge(embedding.model, { prompt_tokens: -1 }), undefined)
  assert.equal(assetCharge('gpt-6-luna', { prompt_tokens: 10 }), undefined)
  publishRates(
    rates.filter((r) => r.model !== embedding.model && !r.meter.includes(' img opt ')),
    '2025-01-03',
  )
  assert.equal(assetCharge(image.model, imageUsage), undefined)
  assert.equal(assetCharge(embedding.model, { prompt_tokens: 10 }), undefined)
})

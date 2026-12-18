import priceFixture from './officialRatesSnapshot.json' with { type: 'json' }
import * as meterFixture from './modelRegistry.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { initAIConfig, installLocalFoundry } from './ai-config.ts'
import type { WorkTool } from './schema.ts'
import { flushCharges, recordCharges } from './usage.ts'
import { availableTools, prepareWork, produceWork, rankPassages } from './workTools.ts'

const route = { resource: 'local-work', keyResourceGroup: 'test' }
const profile = {
  text: { ...route, deployment: 'gpt-6-luna' },
  voice: { ...route, deployment: 'gpt-live-1' },
  organization: { text: 'local-work/gpt-6-luna', voice: 'local-work/gpt-live-1' },
}
const embedding: WorkTool = { kind: 'embedding', model: 'text-embedding-3-small', reason: '検索' }
const image: WorkTool = { kind: 'image', model: 'gpt-image-2.5-flare', reason: '図解' }
const stt: WorkTool = { kind: 'stt', model: 'speech:stt', reason: '文字起こし' }
const tts: WorkTool = { kind: 'tts', model: 'speech:tts', reason: '読み上げ' }
const signal = new AbortController().signal
const input = {
  instruction: '期間を確認',
  text: '申請の期限は？',
  previous: '前の工程の記録',
  references: [{ source: '申請手引き', text: '窓口\n\n期限は来週です。' }],
}
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
// Minimal Ogg page framing for checking headers and transport, without playing or generating speech.
function page(packet: Buffer) {
  const head = Buffer.alloc(28)
  head.write('OggS')
  head[26] = 1
  head[27] = packet.length
  return Buffer.concat([head, packet])
}
const audio = Buffer.concat([
  page(Buffer.from('OpusHead\x01\x01' + '\0'.repeat(9))),
  page(Buffer.from([0xf8, 0xff, 0xfe])),
])
const base64 = audio.toString('base64')
function setup(
  t: TestContext,
  send: (url: string, options: RequestInit) => Response = () => assert.fail('送信対象外'),
) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  t.after(() => initAIConfig())
  const install = (data: object) =>
    installLocalFoundry(JSON.stringify({ ...profile, ...data }), 'not-a-real-azure-key-for-testing')
  install({
    assetModels: [embedding.model, image.model],
    speech: true,
    unavailableModels: ['text-embedding-3-large'],
  })
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    assert.ok(init.signal)
    return send(url, init)
  })
  return { install, fetch }
}

test('ready のみ公開し、未許可・用途違い・重複や計画後の切断は送信前に止める', async (t) => {
  const { install, fetch } = setup(t)
  assert.deepEqual(
    availableTools()
      .map((t) => t.model)
      .sort(),
    [embedding.model, image.model, stt.model, tts.model].sort(),
  )
  await assert.rejects(
    prepareWork([stt, { ...embedding, model: image.model }], { ...input, audio: base64 }, signal),
    /接続/,
  )
  await assert.rejects(produceWork([image, image], 'image', signal), /接続/)
  await assert.rejects(
    prepareWork([{ ...embedding, model: 'text-embedding-3-large' }], input, signal),
    /接続/,
  )
  install({})
  assert.deepEqual(availableTools(), [])
  await assert.rejects(produceWork([tts], 'test', signal), /接続/)
  assert.deepEqual(await prepareWork([], input, signal), { text: input.text, references: input.references })
  assert.deepEqual(await produceWork([], '', signal), [])
  assert.equal(fetch.mock.callCount(), 0)
})

test('STTを先に実行し、検索した抜粋と元の参照資料を分ける。ベクトルはindexで対応付けて類似度順に並べる', async (t) => {
  const { fetch } = setup(t, (url, init) => {
    if (url.includes('/stt/')) {
      assert.deepEqual(Buffer.from(init.body as Uint8Array), audio)
      return Response.json({ RecognitionStatus: 'Success', DisplayText: '期限について聞きたいです。' })
    }
    assert.equal(url, 'https://local-work.openai.azure.com/openai/v1/embeddings')
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, embedding.model)
    assert.deepEqual(body.input, [
      '期間を確認\n申請の期限は？',
      input.text,
      '期限について聞きたいです。',
      '窓口',
      '期限は来週です。',
      input.previous,
    ])
    return Response.json({
      data: [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
        [1, 0],
        [30, 40],
      ]
        .map((embedding, index) => ({ embedding, index }))
        .reverse(),
    })
  })
  const result = await prepareWork([embedding, stt], { ...input, audio: base64 }, signal)
  assert.equal(result.transcript, '期限について聞きたいです。')
  assert.ok(result.text.startsWith(input.text))
  assert.ok(result.text.includes(result.transcript))
  assert.equal(input.references.length, 1)
  assert.deepEqual(result.references[0], input.references[0])
  assert.match(result.references[1].source, /検索結果/)
  const snippets = JSON.parse(result.references[1].text)
  assert.deepEqual(snippets[0], { source: '参照資料1「申請手引き」', section: 2, text: '期限は来週です。' })
  assert.equal(snippets[1].source, '前工程')
  assert.doesNotMatch(result.references[1].text, /申請の期限は？/)
  assert.equal(fetch.mock.callCount(), 2)
})

test('長い原文とバッチをまたぐ検索で末尾の根拠を残す', async (t) => {
  const { fetch } = setup(t, (_url, init) => {
    const body = JSON.parse(String(init.body))
    return Response.json({
      data: body.input.map((part: string, index: number) => ({
        index,
        embedding: part === '目的' || part === '末尾' ? [1, 0] : [0, 1],
      })),
    })
  })
  const text = '🧭'.repeat(1800 * 33) + '末尾'
  const result = await prepareWork(
    [embedding],
    { text, previous: '', instruction: '目的', references: [] },
    signal,
  )
  assert.equal(result.text, text)
  assert.equal(JSON.parse(result.references[0].text)[0].text, '末尾')
  assert.equal(fetch.mock.callCount(), 2)
})

test('件数違い、重複、範囲外、次元違い、非数値、ゼロベクトルは検索成功としない', async (t) => {
  const first = { index: 0, embedding: [1, 0] }
  const second = { index: 1, embedding: [0, 1] }
  const cases = [
    [first],
    [first, first],
    [first, { ...second, index: 2 }],
    [first, { index: 1, embedding: [1] }],
    [first, { index: 1, embedding: [null, 0] }],
    [first, { index: 1, embedding: [0, 0] }],
  ]
  const { fetch } = setup(t, () => Response.json({ data: cases.shift() }))
  for (let index = 0; index < 6; index++)
    await assert.rejects(
      prepareWork([embedding], { ...input, previous: '', references: [] }, signal),
      /ベクトル/,
    )
  assert.equal(fetch.mock.callCount(), 6)
})

test('画像と読み上げには担当の出力だけを送り、PNGとOgg Opusを返す', async (t) => {
  const output = '海と空 & <海鳥>'
  const { fetch } = setup(t, (url, init) => {
    if (url.includes('/tts/')) {
      assert.match(String(init.body), /海と空 &amp; &lt;海鳥&gt;/)
      return new Response(new Uint8Array(audio))
    }
    assert.equal(url, 'https://local-work.openai.azure.com/openai/v1/images/generations')
    assert.deepEqual(JSON.parse(String(init.body)), {
      model: image.model,
      prompt: output,
      quality: 'low',
      n: 1,
    })
    return Response.json({ data: [{ b64_json: png }] })
  })
  assert.deepEqual(await produceWork([embedding, image, tts], output, signal), [
    { kind: 'image', model: image.model, mime: 'image/png', base64: png },
    { kind: 'tts', model: tts.model, mime: 'audio/ogg', base64 },
  ])
  assert.equal(fetch.mock.callCount(), 2)
})

test('空入力・形式違いを送信せず、画像破損、認識失敗、音声の欠落、HTTPエラーは再送しない', async (t) => {
  const replies = [
    Response.json({ data: [{ b64_json: png.slice(0, -8) }] }),
    Response.json({ data: [{ url: 'https://invalid.invalid' }] }),
    Response.json({ RecognitionStatus: 'NoMatch' }),
    new Response('OggS'),
    new Response('private data', { status: 429 }),
  ]
  const { fetch } = setup(t, () => replies.shift()!)
  await assert.rejects(produceWork([image], ' ', signal))
  for (const audio of [undefined, 'abc$', png, base64 + '!'])
    await assert.rejects(prepareWork([stt], { ...input, audio }, signal))
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(produceWork([image, tts], 'draw', signal), /PNG/)
  await assert.rejects(produceWork([image], 'draw', signal), /Base64/)
  await assert.rejects(prepareWork([stt], { ...input, audio: base64 }, signal), /認識/)
  await assert.rejects(produceWork([tts], 'speak', signal), /Opus/)
  await assert.rejects(produceWork([image], 'draw', signal), /^Error: gpt-image-2\.5-flare HTTP 429$/)
  assert.equal(fetch.mock.callCount(), 5)
})

test('開始前と応答中の中断を尊重し、後続ツールを実行しない', async (t) => {
  const controller = new AbortController()
  const { fetch } = setup(t, () => {
    controller.abort()
    return Response.json({ data: [{ b64_json: png }] })
  })
  await assert.rejects(prepareWork([embedding], input, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(produceWork([image, tts], 'draw', controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('埋め込みはバッチごと、画像は生成ごとに利用量を受け取り、欠損も通知する', async (t) => {
  const priorRates = meterFixture.currentRates(),
    priorDate = meterFixture.pricedAt()
  t.after(() => meterFixture.publishRates(priorRates, priorDate))
  meterFixture.publishRates(priceFixture as import('./schema.ts').OfficialRate[], '2026-12-18')
  const log: unknown[] = []
  const records: [string, number, number, boolean][] = []
  recordCharges(async (entry) => {
    records.push([entry.model, entry.input, entry.output, entry.yen !== undefined])
  })
  t.after(() => recordCharges())
  let batch = 0
  setup(t, (url, init) => {
    if (url.endsWith('/images/generations'))
      return Response.json({ data: [{ b64_json: png }], usage: { output_tokens: 125 } })
    const { input } = JSON.parse(String(init.body))
    return Response.json({
      data: input.map((_: string, index: number) => ({ index, embedding: [1] })),
      usage: batch++ === 0 ? { prompt_tokens: 165 } : undefined,
    })
  })
  await rankPassages(embedding.model, '検索', Array(33).fill('資料'), signal, (u) => log.push(u))
  await produceWork([image], '挿絵', signal, (u) => log.push(u))
  await flushCharges()
  assert.deepEqual(log, [{ prompt_tokens: 165 }, undefined, { output_tokens: 125 }])
  assert.deepEqual(records, [
    [embedding.model, 165, 0, true],
    [embedding.model, 0, 0, false],
    [image.model, 0, 125, false],
  ])
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeTextService, probeTextService } from './azureTextServices.ts'

const key = crypto.randomUUID()
const endpoint = `https://test-${crypto.randomUUID()}.cognitiveservices.azure.com`
const headers = { 'Ocp-Apim-Subscription-Key': key }
const translation = {
  url: endpoint + '/translator/text/v3.0/translate?api-version=3.0',
  headers: { ...headers, 'Ocp-Apim-Subscription-Region': 'japaneast' },
}
const safety = { url: endpoint + '/contentsafety/text:analyze?api-version=2024-09-01', headers }
const knowledge = {
  url: "https://sample.search.windows.net/knowledgebases('products')/retrieve?api-version=2026-10-01",
  headers: { Authorization: 'Bearer ' + key },
}
const scores = [
  { category: 'Violence', severity: 4 },
  { category: 'Sexual', severity: 2 },
  { category: 'Hate', severity: 0 },
  { category: 'SelfHarm', severity: 6 },
]
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR4nO3MQREAAAwCIPuX1hD77SAA6VEEAoFAIBAIBAKBQCAQfA8Gpwvw4pr3blgAAAAASUVORK5CYII='
const signal = new AbortController().signal

function mock(reply: unknown) {
  const calls: { url: string; headers: Headers; body: unknown }[] = []
  const send: typeof fetch = async (url, init) => {
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.equal(init?.signal, signal)
    assert.ok(!String(init?.body).includes(key))
    calls.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    })
    return Response.json(reply)
  }
  return { calls, send }
}

test('Translator は翻訳元を自動検出し、翻訳先とリージョンをそれぞれ指定する', async () => {
  const { calls, send } = mock([{ translations: [{ text: '早上好', to: 'zh-Hans' }] }])
  const input = { text: 'おはよう', to: 'zh-Hans' }
  assert.equal(await analyzeTextService('translator', translation, input, signal, send), '早上好')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, translation.url + '&to=zh-Hans')
  assert.equal(calls[0].headers.get('Ocp-Apim-Subscription-Region'), 'japaneast')
  assert.equal(calls[0].headers.get('Ocp-Apim-Subscription-Key'), key)
  assert.deepEqual(calls[0].body, [{ Text: input.text }])
})

test('Content Safety はテキストと画像を別の操作に送り、4分類の深刻度を表示する', async () => {
  const { calls, send } = mock({ categoriesAnalysis: scores })
  const text = '😀'.repeat(10_000)
  const result = await analyzeTextService('contentSafety', safety, { text }, signal, send)
  assert.match(result, /ヘイト・差別.*安全.*自傷.*高.*性的な内容.*低.*暴力.*中/s)
  assert.equal(calls[0].url, safety.url)
  assert.deepEqual(calls[0].body, { text, outputType: 'FourSeverityLevels' })
  const image = { base64: png, mime: 'image/png' }
  assert.equal(await analyzeTextService('contentSafety', safety, image, signal, send), result)
  assert.equal(calls[1].url, endpoint + '/contentsafety/image:analyze?api-version=2024-09-01')
  assert.deepEqual(calls[1].body, { image: { content: png }, outputType: 'FourSeverityLevels' })
})

test('Foundry IQ はナレッジベースの抽出結果から参照番号と資料本文を取得する', async () => {
  const text = JSON.stringify([{ ref_id: '0', title: '返品規程', content: '到着後7日以内' }])
  const { calls, send } = mock({
    response: [{ role: 'assistant', content: [{ type: 'text', text }] }],
    activity: [{ message: key }],
  })
  const query = { text: '返品期限は？' }
  const result = await analyzeTextService('foundryIQ', knowledge, query, signal, send)
  assert.equal(result, '［参照 0］\n返品規程\n到着後7日以内')
  assert.equal(calls[0].url, knowledge.url)
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer ' + key)
  assert.deepEqual(calls[0].body, {
    intents: [{ type: 'semantic', search: query.text }],
    retrievalReasoningEffort: { kind: 'minimal' },
    outputMode: 'extractiveData',
    maxOutputDocuments: 3,
    maxOutputSizeInTokens: 5000,
  })
  const empty = await analyzeTextService('foundryIQ', knowledge, query, signal, mock({ response: [] }).send)
  assert.match(empty, /該当する資料はありません/)
})

test('操作外の項目、URL、サイズ超過、壊れた画像、送信前の中断ではリクエストを送らない', async () => {
  const { calls, send } = mock({})
  for (const input of [
    { text: 'hello', to: 'ja&to=en' },
    { text: 'あ'.repeat(50_001), to: 'en' },
    { text: 'hello', to: 'ja', url: 'https://example.org/' },
  ])
    await assert.rejects(analyzeTextService('translator', translation, input, signal, send))
  for (const input of [
    { text: 'あ'.repeat(10_001) },
    { text: ' ', base64: png, mime: 'image/png' },
    { base64: png, mime: 'image/jpeg' },
    { base64: png + '!', mime: 'image/png' },
    { base64: png.slice(0, 8) + 'A'.repeat(5_333_336), mime: 'image/png' },
  ])
    await assert.rejects(analyzeTextService('contentSafety', safety, input, signal, send))
  await assert.rejects(analyzeTextService('foundryIQ', knowledge, { text: 'a'.repeat(4001) }, signal, send))
  await assert.rejects(probeTextService('foundryIQ', knowledge, AbortSignal.abort(), send))
  assert.equal(calls.length, 0)
})

test('接続確認は固定入力を1回送り、誤った言語や分類の欠落を検出する', async () => {
  for (const [op, auth, reply] of [
    ['translator', translation, [{ translations: [{ text: 'Blue sky.', to: 'en' }] }]],
    ['contentSafety', safety, { categoriesAnalysis: scores }],
    ['foundryIQ', knowledge, { response: [] }],
  ] as const) {
    const { calls, send } = mock(reply)
    assert.equal(await probeTextService(op, auth, signal, send), undefined)
    assert.equal(calls.length, 1)
  }
  const wrong = mock([{ translations: [{ text: key, to: 'fr' }] }])
  await assert.rejects(probeTextService('translator', translation, signal, wrong.send), /応答形式/)
  const missing = mock({ categoriesAnalysis: scores.slice(1) })
  await assert.rejects(probeTextService('contentSafety', safety, signal, missing.send), /応答形式/)
})

test('異常応答、上限超過、通信障害で外部の本文や認証情報をエラーに含めない', async () => {
  const input = { text: 'test', to: 'ja' }
  for (const send of [
    async () => new Response(key, { status: 403 }),
    async () => Response.json({ error: { message: key } }),
    async () => Response.json([{ translations: [{ text: key, to: 'ja' }] }]),
    async () => Response.json([{ translations: [{ text: 'X'.repeat(1024 * 1024), to: 'ja' }] }]),
    async () => {
      throw Error(key)
    },
  ]) {
    await assert.rejects(
      analyzeTextService('translator', translation, input, signal, send),
      (error) => error instanceof Error && !error.message.includes(key),
    )
  }
})

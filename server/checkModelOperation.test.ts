import assert from 'node:assert/strict'
import test from 'node:test'
import { checkModelOperation, ModelCheckHttpError } from './checkModelOperation.ts'
import { wavDuration } from './speech.ts'
import type { PluginOperation } from './pluginRoute.ts'

const url = 'https://models.example.org/models/openai/v1/responses'
const key = crypto.randomUUID()
const auth = { url, model: 'test-deployment', headers: { 'api-key': key }, gateway: true } as const

async function verify(operation: PluginOperation, reply: (init: RequestInit) => Response, gateway = true) {
  const calls: RequestInit[] = []
  const credential = {
    ...auth,
    url: operation === 'read' ? url + ':analyze' : url,
    gateway: gateway ? (true as const) : undefined,
  }
  await checkModelOperation(operation, credential, AbortSignal.timeout(5000), async (input, init) => {
    assert.equal(input, credential.url)
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.ok(init?.signal)
    assert.equal(new Headers(init.headers).get('api-key'), key)
    assert.ok(!String(init.body).includes(key))
    calls.push(init)
    return reply(init)
  })
  assert.equal(calls.length, 1)
  return calls[0]
}
const json = (request: RequestInit) => JSON.parse(String(request.body))

test('テキストは入力・出力を絞った1回だけの合成問い合わせ。APIエラーと空の応答は失敗', async () => {
  const response = {
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
  }
  const sent = await verify('text', () => Response.json(response))
  assert.deepEqual(json(sent), {
    model: auth.model,
    input: 'Reply with OK.',
    store: false,
    max_output_tokens: 128,
  })
  for (const invalid of [
    { ...response, error: { message: key } },
    { ...response, status: 'incomplete' },
  ]) {
    await assert.rejects(
      verify('text', () => Response.json(invalid)),
      /応答形式/,
    )
  }
  await assert.rejects(
    verify('text', () => Response.json({ output: [] })),
    /最終回答/,
  )
})

test('外部エラーの本文や接続情報を戻さずHTTP状態だけを区別。中断後の送信なし', async () => {
  const hidden = (error: unknown) => error instanceof Error && !error.message.includes(key)
  for (const status of [302, 401, 403, 404, 429, 500]) {
    await assert.rejects(
      verify('text', () => new Response(key, { status })),
      (e) => hidden(e) && e instanceof ModelCheckHttpError && e.status === status,
    )
  }
  await assert.rejects(
    verify('voice', () => {
      throw Error(key)
    }),
    hidden,
  )
  await assert.rejects(
    verify('text', () => new Response(key, { headers: { 'Content-Type': 'application/json' } })),
    hidden,
  )
  let sent = false
  await assert.rejects(
    checkModelOperation('text', auth, AbortSignal.abort(), async () => {
      sent = true
      return new Response()
    }),
  )
  assert.equal(sent, false)
})

test('埋め込み、判定、言語解析、画像生成の応答を用途ごとに検査', async () => {
  const embedded = await verify('embedding', () =>
    Response.json({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
  )
  assert.equal(json(embedded).input.length, 1)
  await verify('decision', () =>
    Response.json({ model: 'microsoft-decision-1.1', answers: { route: { choice: 'one' } } }),
  )
  await verify('language', () =>
    Response.json({ results: { documents: [{ id: '0', keyPhrases: ['空'] }] } }),
  )
  const png = json(
    await verify(
      'read',
      () =>
        new Response(null, {
          status: 202,
          headers: { 'operation-location': url + '/analyzeResults/' + crypto.randomUUID() },
        }),
      false,
    ),
  ).base64Source
  const image = await verify('image', () => Response.json({ data: [{ b64_json: png }] }))
  assert.equal(json(image).quality, 'low')
  assert.equal(json(image).n, 1)
  for (const op of ['embedding', 'decision', 'language', 'image', 'stt', 'tts'] as const) {
    await assert.rejects(
      verify(op, () => Response.json({ data: [{}] })),
      /応答形式/,
    )
  }
})

test('OCRは同一リソースでの受付のみを確認し、返却されたURLへ接続しない', async () => {
  const endpoint = 'https://models.example.org/documentModels/prebuilt-read:analyze?api-version=1'
  const location = endpoint.split(':analyze')[0] + '/analyzeResults/' + crypto.randomUUID()
  let calls = 0
  const read = (target: string) =>
    checkModelOperation(
      'read',
      { ...auth, url: endpoint, gateway: undefined },
      AbortSignal.timeout(5000),
      async (input) => {
        calls++
        assert.equal(input, endpoint)
        return new Response(null, { status: 202, headers: { 'operation-location': target } })
      },
    )
  await read(location)
  await assert.rejects(read(location.replace('models.', 'other.')), /応答形式/)
  assert.equal(calls, 2)
})

test('合成した無音WAVで認識を確認し、短いSSMLで指定の音声形式を検査', async () => {
  const stt = await verify('stt', () => Response.json({ RecognitionStatus: 'NoMatch' }))
  assert.equal(wavDuration(Buffer.from(stt.body as Uint8Array)), 0.5)
  const tts = await verify('tts', () => new Response(stt.body))
  assert.equal(new Headers(tts.headers).get('X-Microsoft-OutputFormat'), 'riff-16khz-16bit-mono-pcm')
  assert.match(String(tts.body), /<speak .*はい。<\/voice>/)
  await assert.rejects(
    verify('tts', () => new Response(stt.body), false),
    /応答形式/,
  )
})

test('Liveはマイクを使わず、APIMとFoundryで同じWebRTC接続条件を確認', async () => {
  for (const gateway of [true, false]) {
    await verify(
      'voice',
      (init) => {
        const req = json(init)
        const offer = gateway ? req.sdp : req.transport.sdp
        assert.doesNotMatch(offer, /a=candidate:/)
        const sdp = offer.replaceAll('setup:actpass', 'setup:active')
        return Response.json(gateway ? { sessionId: 'test', sdp } : { transport: { type: 'webrtc', sdp } })
      },
      gateway,
    )
  }
  await assert.rejects(
    verify('voice', (init) => Response.json({ sessionId: 'test', sdp: json(init).sdp })),
    /応答形式/,
  )
})

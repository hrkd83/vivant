import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { aiCredential, aiTextId, applyGrants, initAIConfig, voiceConfigured } from './ai-config.ts'
import { chooseDecision } from './decision.ts'
import { complete, completeExecution, consultModel, prepareVoiceJudge } from './gateway.ts'
import { currentRates, pricedAt, publishRates } from './modelRegistry.ts'
import { decisionId, liveId, routeHash, textId } from './pluginBindings.ts'
import type { ModelGrant, OfficialRate } from './schema.ts'
import { synthesizeJapanese, transcribeJapanese } from './speech.ts'
import { flushCharges, recordCharges } from './usage.ts'
import { createVoiceService } from './voice.ts'
import { readWebSearch } from './webSearch.ts'
import { produceWork, rankPassages } from './workTools.ts'
import rates from './officialRatesSnapshot.json' with { type: 'json' }

const sol = 'gpt-6.1-sol',
  image = 'gpt-image-2.5-flare',
  vector = 'text-embedding-3-small'
const channels = [textId, sol, decisionId, liveId, image, vector, 'speech:tts', 'speech:stt']
// The same deployment name can point at different models in different accounts.
const alias = 'internal-prod'
function grant(id: string, account = 'demo' + channels.indexOf(id)): ModelGrant {
  const deployment = id.startsWith('speech:') ? id : alias
  const connection = {
    deployment,
    endpoint: 'https://' + account + '.openai.azure.com',
    auth: 'key' as const,
    keyEnv: 'VIVANT_MODEL_KEY_' + channels.indexOf(id),
  }
  return { id, connection, binding: routeHash(id, connection), deployment, enabled: true }
}

function fixture(t: TestContext) {
  const settings = Object.fromEntries(
    channels.map((_, i) => ['VIVANT_MODEL_KEY_' + i, 'mock-credential-' + i]),
  )
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', ...settings })
  initAIConfig()
  applyGrants(channels.map((id) => grant(id)))
  const saved: Parameters<NonNullable<Parameters<typeof recordCharges>[0]>>[0][] = []
  const prior = currentRates(),
    date = pricedAt()
  publishRates(rates as OfficialRate[], '2026-12-18')
  recordCharges(async (row) => {
    saved.push(row)
  })
  t.after(async () => {
    await flushCharges()
    recordCharges()
    publishRates(prior, date)
    applyGrants([])
    initAIConfig()
  })
  const send = (id: string, respond: Response) => {
    const index = channels.indexOf(id)
    const speech = id.startsWith('speech:')
    const host = speech ? 'cognitiveservices' : id === decisionId ? 'services.ai' : 'openai'
    return async (url: string | URL | Request, init: RequestInit = {}) => {
      assert.equal(new URL(String(url)).hostname, 'demo' + index + '.' + host + '.azure.com')
      assert.equal(init.redirect, 'error')
      const headers = new Headers(init.headers)
      const field = speech ? 'Ocp-Apim-Subscription-Key' : id === liveId ? 'Authorization' : 'api-key'
      const token = 'mock-credential-' + index
      assert.equal(headers.get(field), (id === liveId ? 'Bearer ' : '') + token)
      assert.ok(!Array.from(headers.keys()).some((k) => k.startsWith('x-vivant')))
      if (!speech) {
        const body = JSON.parse(String(init.body))
        assert.equal(id === liveId ? body.session.model : body.model, alias)
      }
      assert.ok(!String(init.body).includes(token))
      return respond
    }
  }
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('想定外の呼び出し'))
  const reply = (id: string, response: Response) => request.mock.mockImplementationOnce(send(id, response))
  const check = async (sequence: string[]) => {
    await flushCharges()
    assert.equal(request.mock.callCount(), sequence.length)
    assert.deepEqual(
      saved.map((x) => x.model),
      sequence,
    )
    assert.ok(saved.every((x) => x.yen !== undefined && x.yen > 0))
    assert.doesNotMatch(JSON.stringify(saved), /internal-prod|mock-credential|azure\.com/)
  }
  return { reply, check, saved }
}

const usage = { input_tokens: 500, output_tokens: 40 }
const answer = {
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [
    {
      type: 'output_text',
      text: '結果',
      annotations: [{ type: 'url_citation', title: '公開情報', url: 'https://learn.microsoft.com/news' }],
    },
  ],
}
const options = { effort: 'high' as const, maxOutputTokens: 2048 }
test('会話・専門検討・業務実行・Web検索・Decisionは各配備へ送り、利用額は公式モデル単位で記録する', async (t) => {
  const { reply, check, saved } = fixture(t)
  const text = () => Response.json({ status: 'completed', output: [answer], usage })
  reply(textId, text())
  await complete(aiTextId, '指示', '入力')
  reply(sol, text())
  await consultModel('sol', '指示', '検討', options)
  reply(sol, text())
  await completeExecution(
    { model: sol, name: 'GPT-6.1 Sol', effort: 'high', reason: '検討' },
    '指示',
    '実行',
    {
      signal: t.signal,
      schema: {},
    },
  )
  reply(
    textId,
    Response.json({
      status: 'completed',
      output: [{ type: 'web_search_call', status: 'completed', action: { type: 'search' } }, answer],
      tool_usage: { web_search: { num_requests: 1 } },
      usage,
    }),
  )
  await readWebSearch('公開ニュース', t.signal)
  assert.equal(saved[3].webRequests, 1)
  assert.ok(saved[3].webYen)
  // Foundry returns the underlying model ID in the response even when the
  // request used the operator's deployment alias.
  reply(decisionId, Response.json({ model: decisionId, answers: { route: { choice: 'first' } }, usage }))
  await chooseDecision(
    { task: '分類' },
    { route: { instructions: '選ぶ', criteria: { first: '第一', other: 'その他' } } },
    t.signal,
  )
  await check([textId, sol, sol, textId, decisionId])
})

test('画像・埋め込み・音声合成と認識で接続先と料金の照合を分離する', async (t) => {
  const { reply, check } = fixture(t)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  reply(
    image,
    Response.json({
      data: [{ b64_json: png }],
      usage: { ...usage, input_tokens_details: { text_tokens: usage.input_tokens, image_tokens: 0 } },
    }),
  )
  const assets = await produceWork([{ kind: 'image', model: image, reason: '作図' }], '作図', t.signal)
  assert.equal(assets[0].model, image)
  reply(
    vector,
    Response.json({
      data: [
        { index: 0, embedding: [1] },
        { index: 1, embedding: [1] },
      ],
      usage: { prompt_tokens: 120 },
    }),
  )
  await rankPassages(vector, '質問', ['資料'], t.signal)
  // Minimal framing for the duration meter. No device or synthesized audio.
  const audio = Buffer.alloc(47)
  audio.write('OggS')
  audio[5] = 4
  audio.writeBigInt64LE(48000n, 6)
  audio[26] = 1
  audio[27] = 19
  audio.write('OpusHead', 28)
  reply('speech:tts', new Response(audio))
  await synthesizeJapanese('こんにちは', t.signal)
  reply('speech:stt', Response.json({ RecognitionStatus: 'Success', DisplayText: 'こんにちは' }))
  await transcribeJapanese(audio, t.signal)
  await check([image, vector, 'speech:tts', 'speech:stt'])
})

test('Liveの配備別名で通話しても、発行済みの計測IDで元モデルの秒単価を使う', async (t) => {
  const { reply, check, saved } = fixture(t)
  let now = 0
  const voice = createVoiceService({
    configured: voiceConfigured,
    credential: () => aiCredential('voice'),
    now: () => now,
  })
  const headers = {
    host: 'localhost:4317',
    origin: 'http://localhost:4317',
    'content-type': 'application/json',
    'x-vivant': 'local',
    'x-vivant-voice-meter': 'duration',
    'x-vivant-external': 'confirmed',
  }
  const sdp =
    'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  reply(liveId, Response.json({ transport: { type: 'webrtc', sdp } }))
  async function* offer() {
    yield Buffer.from(JSON.stringify({ sdp }))
  }
  const result = await voice.connect(headers, offer(), t.signal)
  assert.ok('sdp' in result && result.measurement)
  applyGrants([])
  now = 2100
  assert.ok(await voice.duration(headers, { measurement: result.measurement, seconds: 2 }))
  await check([liveId])
  assert.equal(saved[0].seconds, 2)
})

test('音声用に先読みした資格情報は接続定義の更新後には使用しない', async (t) => {
  const { check } = fixture(t)
  const judge = prepareVoiceJudge(t.signal)
  await setImmediate()
  applyGrants([grant(textId, 'changed'), grant(liveId)])
  await assert.rejects(judge('判定', '発話', options, {}, 'hayato_voice_turn'), /接続/)
  await check([])
})

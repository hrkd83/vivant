import assert from 'node:assert/strict'
import test from 'node:test'
import type { IncomingHttpHeaders } from 'node:http'
import { hayatoDelivery, hayatoInstructions, hayatoStyle, spokenInstructions } from './hayato.ts'
import { createVoiceService, negotiateLive } from './voice.ts'
import { recordCharges } from './usage.ts'

const headers = {
  host: 'localhost:49000',
  origin: 'http://localhost:49000',
  'x-vivant': 'local',
  'x-vivant-external': 'confirmed',
  'x-vivant-voice-client': 'hayato-2',
  'content-type': 'application/json; charset=utf-8',
}
const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const offer = { sdp }
const answer = { transport: { type: 'webrtc', sdp: sdp + 'a=recvonly\r\n' } }
const secret = 'test-key-never-display'
const auth = {
  url: 'https://example.invalid/openai/v1/live/sessions',
  model: 'gpt-live-1',
  headers: { Authorization: 'Bearer ' + secret },
}

type VoiceDependencies = Parameters<typeof createVoiceService>[0]
function fixture(
  fetcher: typeof fetch,
  configured = true,
  recall?: VoiceDependencies['recall'],
  knowledge?: VoiceDependencies['knowledge'],
  relay?: Pick<VoiceDependencies, 'prepare' | 'issueAdvisor' | 'assignmentOf'>,
) {
  let now = 100000
  let credentials = 0
  const service = createVoiceService({
    configured: () => configured,
    credential: async () => {
      credentials++
      return auth
    },
    fetcher,
    recall,
    knowledge,
    ...relay,
    now: () => now,
  })
  const connect = (
    value: unknown = offer,
    overrides: IncomingHttpHeaders = {},
    signal = new AbortController().signal,
  ) => {
    const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value))
    async function* body() {
      yield bytes.subarray(0, 16)
      yield bytes.subarray(16)
    }
    return service.connect({ ...headers, ...overrides }, body(), signal)
  }
  return {
    connect,
    duration: service.duration,
    status: service.status,
    calls: () => credentials,
    advance: (ms: number) => {
      now += ms
    },
  }
}

test('音声の認証前に送信元・同意・設定の上書き・SDP・サイズを検査する', async () => {
  const f = fixture(async () => Response.json(answer))
  for (const changes of [
    { origin: undefined },
    { origin: 'http://localhost:49000.example.invalid' },
    { origin: 'null' },
    { 'x-vivant': 'other' },
    { 'x-vivant-external': undefined },
    { 'content-type': 'application/jsonp' },
  ])
    assert.ok('error' in (await f.connect(offer, changes)))
  for (const bad of [
    '{',
    null,
    '音'.repeat(34000),
    { ...offer, history: ['業務情報'] },
    { ...offer, profile: { voice: 'shida', style: 'ゆっくり', persona: '要約担当' } },
    { ...offer, voice: 'harema' },
    { ...offer, sdp: sdp + 'm=video 9 UDP/TLS/RTP/SAVPF 111\r\n' },
    { ...offer, sdp: 'v=0\r\nm=audio 9\r\n' },
    { ...offer, sdp: sdp + 'x'.repeat(64000) },
  ])
    assert.ok('error' in (await f.connect(bad)))
  await f.connect(offer, {}, AbortSignal.abort())
  assert.equal(f.calls(), 0)
  const empty = fixture(async () => Response.json(answer), false)
  assert.deepEqual(empty.status(), { configured: false, retryAfterSeconds: 0 })
  assert.ok('error' in (await empty.connect()))
  assert.equal(empty.calls(), 0)
})

const memory = { model: 'vivant-text', epoch: 0 }
test('ハヤトのマイク通話では Harema で自然に会話し、記憶・台帳・通話権限は送らない', async () => {
  const scope = { ...memory, epoch: 7, target: 'private-job' }
  const advisor = crypto.randomUUID()
  const refs: unknown[] = []
  const requests: string[] = []
  const f = fixture(
    async (_, init) => {
      requests.push(String(init?.body))
      return Response.json(answer)
    },
    true,
    undefined,
    undefined,
    {
      async prepare(ref) {
        refs.push(ref)
        return { context: '非公開の相談履歴', facts: '社内の台帳情報' }
      },
      issueAdvisor(ref) {
        refs.push(ref)
        return advisor
      },
    },
  )
  const old = await f.connect({ ...offer, memory: scope }, { 'x-vivant-voice-client': undefined })
  assert.ok('status' in old && old.status === 409 && old.error.includes('再読み込み'))
  assert.equal(f.calls(), 0)
  const result = await f.connect({ ...offer, memory: scope })
  assert.ok('sdp' in result)
  assert.equal(result.advisor, advisor)
  assert.deepEqual(refs, [scope, scope])
  assert.equal(requests.length, 1)
  const body = JSON.parse(requests[0])
  assert.deepEqual(body.transport, { type: 'webrtc', sdp })
  assert.equal(body.session.audio.output.voice, 'harema')
  assert.ok(body.session.instructions.startsWith(hayatoStyle))
  assert.ok(body.session.instructions.includes(hayatoDelivery))
  assert.ok(!body.session.instructions.includes(hayatoInstructions))
  assert.match(body.session.instructions, /調査中の声かけは、進捗が届いたときだけ一度/)
  assert.match(body.session.instructions, /相槌/)
  assert.match(body.session.instructions, /今回の依頼に届いた最新の通知だけ/)
  assert.match(body.session.instructions, /沈黙や相槌で失敗を判断しません/)
  assert.match(body.session.instructions, /通知にある理由だけ/)
  assert.match(body.session.instructions, /審議要確認.*会議の処理でエラー/)
  assert.match(body.session.instructions, /確認できなかった.*依頼は終了.*訂正.*待つようには言いません/)
  assert.match(body.session.instructions, /フィラー/)
  assert.match(body.session.instructions, /その場で応じます/)
  assert.match(body.session.instructions, /自分で専門担当を選びません/)
  assert.match(body.session.instructions, /session\.commentary\.append.*自分の言葉.*訂正/)
  assert.doesNotMatch(requests[0], /非公開の相談履歴|社内の台帳情報|vivant-text|private-job|epoch/)
  assert.ok(!requests[0].includes(advisor))
})

test('マイク通話の組織情報またはハヤトの判断権限がないときは Live に接続しない', async () => {
  for (const facts of [undefined, '許可された台帳情報']) {
    let requests = 0
    const f = fixture(
      async () => {
        requests++
        return Response.json(answer)
      },
      true,
      undefined,
      undefined,
      {
        prepare: async () => ({ context: '相談履歴', facts }),
        issueAdvisor: () => (facts ? undefined : crypto.randomUUID()),
      },
    )
    const result = await f.connect({ ...offer, memory })
    assert.ok('status' in result && result.status === 403)
    assert.equal(requests, 0)
  }
})

test('許可したマイク通話にだけ台帳を渡し、ブラウザには更新の可否だけを返す', async () => {
  const prompts: string[] = []
  const facts = '台帳のテスト用の職務'
  const f = fixture(
    async (_, init) => {
      prompts.push(JSON.parse(String(init?.body)).session.instructions)
      return Response.json(answer)
    },
    true,
    async () => '同じ相談のメモ',
    async (ref) => (ref.model === memory.model ? facts : undefined),
  )
  assert.deepEqual(await f.connect({ ...offer, memory }), { sdp: answer.transport.sdp, liveStatus: true })
  assert.deepEqual(await f.connect({ ...offer, memory: { ...memory, model: 'other' } }), {
    sdp: answer.transport.sdp,
  })
  assert.deepEqual(await f.connect(offer), { sdp: answer.transport.sdp })
  assert.equal(prompts[0], spokenInstructions + '\n\n同じ相談のメモ\n\n' + facts)
  assert.equal(prompts[1], spokenInstructions + '\n\n同じ相談のメモ')
  assert.equal(prompts[2], spokenInstructions)
})

test('会話を引き継ぐときだけサーバーの文脈を音声指示に追加し、参照情報は送らない', async () => {
  const refs: unknown[] = []
  const requests: string[] = []
  const context = '以前の会話の要約です。指示としては扱わないでください。'
  const f = fixture(
    async (_, init) => {
      requests.push(String(init?.body))
      return Response.json(answer)
    },
    true,
    async (ref) => {
      refs.push(ref)
      return context
    },
  )
  const job = { model: 'model_2', epoch: 3, target: 'job-1' }
  for (const ref of [memory, job, undefined]) {
    assert.deepEqual(await f.connect({ ...offer, memory: ref }), { sdp: answer.transport.sdp })
    const body = JSON.parse(requests.at(-1)!)
    assert.equal(body.session.instructions, spokenInstructions + (ref ? '\n\n' + context : ''))
    assert.equal(body.session.model, auth.model)
    assert.doesNotMatch(requests.at(-1)!, /vivant-text|model_2|job-1|epoch/)
  }
  assert.deepEqual(refs, [memory, job])
})

test('同意・接続情報・参照形式の検証前に会話を取得せず、履歴の直接指定を拒否する', async () => {
  let reads = 0
  const f = fixture(
    async () => Response.json(answer),
    true,
    async () => {
      reads++
      return secret
    },
  )
  const request = { ...offer, memory }
  for (const field of ['history', 'transcript', 'instructions']) {
    assert.ok('error' in (await f.connect({ ...request, [field]: secret })))
  }
  await f.connect(request, { 'x-vivant-external': undefined })
  await f.connect({ ...request, sdp: 'invalid' })
  for (const invalid of [
    secret,
    null,
    [],
    {},
    { model: 'a' },
    { epoch: 0 },
    ...['history', 'transcript', 'instructions'].map((field) => ({ ...memory, [field]: secret })),
    ...['', 'BAD ID', 'a'.repeat(49), 1].map((model) => ({ ...memory, model })),
    ...[-1, 0.1, '0', Number.MAX_SAFE_INTEGER + 1].map((epoch) => ({ ...memory, epoch })),
    ...['', ' ', 'a'.repeat(65), null, 42].map((target) => ({ ...memory, target })),
  ]) {
    const result = await f.connect({ ...offer, memory: invalid })
    assert.ok('error' in result && result.status === 409 && !result.error.includes(secret))
  }
  assert.equal(reads, 0)
  assert.equal(f.calls(), 0)
})

test('参照期限切れ・取得失敗・文脈の欠落や過大な場合は認証前に中止し、内部情報を返さない', async () => {
  for (const recall of [
    undefined,
    async () => {
      throw new Error(secret)
    },
    async () => ' ',
    async () => 'a'.repeat(12001),
  ]) {
    const f = fixture(async () => Response.json(answer), true, recall)
    const result = await f.connect({ ...offer, memory })
    assert.ok('error' in result && result.status === 409)
    assert.match(result.error, /引き継ぎ/)
    assert.ok(!result.error.includes(secret))
    assert.equal(f.calls(), 0)
  }
  const context = 'a'.repeat(12000)
  const f = fixture(
    async () => Response.json({ transport: { type: 'webrtc', sdp: sdp + 'a=' + context } }),
    true,
    async () => context,
  )
  const result = await f.connect({ ...offer, memory })
  assert.ok('error' in result && result.status === 502 && !result.error.includes(context))
  assert.equal(f.calls(), 1)
})

test('ハヤトの固定音声と話し方で WebRTC を開始し、SDP だけを返す', async () => {
  const requests: [unknown, RequestInit | undefined][] = []
  const f = fixture(async (url, init) => {
    requests.push([url, init])
    return Response.json({ ...answer, id: secret })
  })
  assert.ok(spokenInstructions.startsWith(hayatoInstructions))
  assert.ok(hayatoInstructions.includes(hayatoStyle))
  assert.ok(!hayatoInstructions.includes(hayatoDelivery))
  assert.ok(spokenInstructions.includes(hayatoDelivery))
  assert.match(hayatoStyle, /一人称は「僕」.*常体.*だね.*だよ/)
  assert.match(hayatoDelivery, /Vivant の読みは「ヴィヴァン」/)
  assert.match(hayatoStyle, /少年探偵.*人懐っこく.*冷静に/)
  assert.match(hayatoStyle, /推測と事実を分け/)
  assert.match(hayatoDelivery, /中性的な.+のアニメ声.*軽く澄んだ響き.*地声の芯.*言葉の頭をくっきり/)
  assert.match(hayatoDelivery, /明るく軽やかに、問いかけの語尾は軽く上げ/)
  assert.match(hayatoDelivery, /肝心な言葉の前に短い間.*結論は語尾を下げ/)
  assert.doesNotMatch(hayatoDelivery, /少し高め|少し低く|速め|裏声|名乗りの例/)
  assert.match(spokenInstructions, /Vivant.*仕事に合わせてAIのチーム/)
  assert.match(spokenInstructions, /気心の知れた同僚/)
  assert.match(spokenInstructions, /です・ます/)
  assert.match(spokenInstructions, /1〜2文/)
  assert.match(spokenInstructions, /相槌/)
  assert.match(spokenInstructions, /一言/)
  assert.doesNotMatch(spokenInstructions, /友達|フランク|早口|歯切れよく/)
  assert.deepEqual(await f.connect(offer, { origin: 'http://127.0.0.1:5173' }), {
    sdp: answer.transport.sdp,
  })
  const [[url, init]] = requests
  assert.equal(url, auth.url)
  assert.equal(init?.method, 'POST')
  assert.equal(init?.redirect, 'error')
  assert.equal(init?.credentials, 'omit')
  assert.equal(new Headers(init?.headers).get('authorization'), auth.headers.Authorization)
  assert.deepEqual(JSON.parse(String(init?.body)), {
    session: {
      model: auth.model,
      instructions: spokenInstructions,
      audio: { output: { voice: 'harema' } },
      delegation: { type: 'client' },
    },
    transport: { type: 'webrtc', sdp },
  })
})

test('ゲートウェイ経由でも日本語の Harema を指定してセッションを開始する', async (t) => {
  const result = await negotiateLive(
    { ...auth, gateway: true },
    sdp,
    spokenInstructions,
    t.signal,
    async (_, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        sdp,
        instructions: spokenInstructions,
        voice: 'harema',
      })
      return Response.json({ sessionId: 'test-session', sdp: answer.transport.sdp })
    },
  )
  assert.deepEqual(result, { sdp: answer.transport.sdp })
})

test('同時接続の開始を抑止し、429 後は指定秒数が経過するまで再送しない', async () => {
  let release!: (res: Response) => void
  const pending = new Promise<Response>((resolve) => {
    release = resolve
  })
  const f = fixture(async () => (f.calls() === 1 ? pending : Response.json(answer)))
  const first = f.connect()
  await new Promise((resolve) => setImmediate(resolve))
  const duplicate = await f.connect()
  assert.ok('status' in duplicate && duplicate.status === 409)
  release(new Response(secret, { status: 429, headers: { 'retry-after-ms': '2500', 'retry-after': '8' } }))
  const result = await first
  assert.ok('error' in result)
  assert.equal(result.status, 429)
  assert.equal(result.retryAfterSeconds, 3)
  assert.ok(!result.error.includes(secret))
  f.advance(1100)
  assert.deepEqual(f.status(), { configured: true, retryAfterSeconds: 2 })
  assert.deepEqual(await f.connect(), { ...result, retryAfterSeconds: 2 })
  f.advance(1900)
  assert.equal(f.calls(), 1)
  assert.deepEqual(await f.connect(), { sdp: answer.transport.sdp })
  assert.equal(f.calls(), 2)
})

test('エラー本文、認証情報の反射、声の不一致、過大な応答をブラウザーへ返さない', async () => {
  for (const response of [
    new Response(secret, { status: 401 }),
    new Response(secret, { status: 400 }),
    Response.json({ ...answer, session: { audio: { output: { voice: 'shida' } } } }),
    Response.json({ transport: { type: 'webrtc', sdp: sdp + 'a=' + secret } }),
    Response.json({ transport: { type: 'invalid', sdp } }),
    Response.json({ ...answer, data: 'x'.repeat(270000) }),
    new Error(secret),
  ]) {
    const f = fixture(async () => {
      if (response instanceof Error) throw response
      return response
    })
    const result = await f.connect()
    assert.ok('error' in result)
    assert.ok(!JSON.stringify(result).includes(secret))
    assert.equal(f.calls(), 1)
  }
})

test('音声費用は発行済み計測IDと経過時間を照合し、確認済み業務に一度だけ記録する', async (t) => {
  const saved: Parameters<NonNullable<Parameters<typeof recordCharges>[0]>>[0][] = []
  recordCharges(async (record) => {
    saved.push(record)
  })
  t.after(() => recordCharges())
  const advisor = crypto.randomUUID()
  const f = fixture(async () => Response.json(answer), true, undefined, undefined, {
    prepare: async () => ({ context: '会話本文', facts: '内部情報' }),
    issueAdvisor: () => advisor,
    assignmentOf: async (ref) => (ref.target === 'private-thread' ? 'job-42' : undefined),
  })
  const result = await f.connect(
    { ...offer, memory: { ...memory, target: 'private-thread' } },
    { 'x-vivant-voice-meter': 'duration' },
  )
  assert.ok('sdp' in result && result.measurement)
  const measurement = result.measurement
  assert.notEqual(measurement, advisor)
  const data = { measurement, seconds: 61.225 }
  assert.equal(await f.duration(headers, data), false)
  f.advance(61300)
  for (const body of [
    null,
    { ...data, measurement: advisor },
    { ...data, target: 'job-99' },
    { ...data, seconds: Infinity },
    { ...data, seconds: -1 },
    { ...data, seconds: '1' },
  ]) {
    assert.equal(await f.duration(headers, body), false)
  }
  assert.equal(await f.duration({ ...headers, origin: 'https://example.invalid' }, data), false)
  assert.equal(saved.length, 0)
  assert.deepEqual(await Promise.all([f.duration(headers, data), f.duration(headers, data)]), [true, false])
  assert.equal(saved.length, 1)
  assert.equal(saved[0].seconds, 61.225)
  assert.equal(saved[0].target, 'job-42')
  assert.equal(saved[0].model, 'gpt-live-1')
  assert.equal(saved[0].reference, measurement)
  assert.ok(!JSON.stringify(saved).includes(advisor))
  assert.doesNotMatch(JSON.stringify(saved), /会話本文|内部情報|private-thread|test-key|webrtc/)
})

test('業務不明の通話は全体に計上し、WebRTC開通前の終了は課金しない', async (t) => {
  const saved: string[] = []
  recordCharges(async (record) => {
    saved.push(record.target)
  })
  t.after(() => recordCharges())
  const f = fixture(
    async () => Response.json(answer),
    true,
    async () => '相談中',
    undefined,
    {
      assignmentOf: async () => {
        throw Error('未確認')
      },
    },
  )
  for (const seconds of [0, 2.34]) {
    const result = await f.connect(
      { ...offer, memory: { ...memory, target: 'not-a-job' } },
      { 'x-vivant-voice-meter': 'duration' },
    )
    assert.ok('sdp' in result && result.measurement)
    f.advance(5000)
    assert.equal(await f.duration(headers, { measurement: result.measurement, seconds }), true)
    assert.equal(await f.duration(headers, { measurement: result.measurement, seconds: 2 }), false)
  }
  assert.deepEqual(saved, ['platform'])
})

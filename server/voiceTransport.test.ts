import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { VoiceMemoryOptions } from '../src/voiceMemory.ts'
import { createVoiceSession, type VoiceMode, type VoiceState } from '../src/voiceTransport.ts'

function fixture(
  t: TestContext,
  mode: VoiceMode,
  answer = new Response('answer'),
  memory?: VoiceMemoryOptions,
) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1 })
  t.mock.method(performance, 'now', Date.now)
  const track = { kind: 'audio', stop: t.mock.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const getUserMedia = t.mock.fn(async () => stream)
  const advice = t.mock.fn(async (_options?: RequestInit) => Response.json({}))
  const fetch = t.mock.fn(async (path: string, _options?: RequestInit) => {
    if (path === '/preview.wav') return new Response('sample')
    if (path === '/api/memory') return Response.json({ ok: true })
    if (path === '/api/voice/prepare') return Response.json({ ok: true })
    if (path === '/api/voice/advice') return advice(_options)
    return answer
  })
  const channel = {
    readyState: 'connecting',
    onmessage: (_event: { data: string }) => {},
    onopen() {},
    send: t.mock.fn(),
    close() {},
  }
  const output = { signal: 0, played: false, muted: false, volume: 1, speaker: {} }
  const input = {
    type: 'media-source',
    id: 'mic',
    kind: 'audio',
    audioLevel: undefined as number | undefined,
    totalAudioEnergy: 0,
    totalSamplesDuration: 0,
  }
  class Peer {
    iceGatheringState = 'complete'
    localDescription = { sdp: 'offer' }
    addTransceiver() {}
    createDataChannel = () => channel
    createOffer() {}
    setLocalDescription() {}
    ontrack(_event: unknown) {}
    setRemoteDescription() {
      this.ontrack({ track })
      channel.readyState = 'open'
      channel.onopen()
    }
    getStats = () => [
      input,
      { type: 'media-source', kind: 'video', audioLevel: 1 },
      { type: 'outbound-rtp', kind: 'audio', audioLevel: 1 },
      { type: 'inbound-rtp', kind: 'audio', audioLevel: output.signal },
    ]
    close() {}
  }

  const connect = (target: unknown) => {
    if (target === output.speaker) output.played = true
    return target
  }
  const node = { connect, disconnect() {} }
  class Context {
    destination = output.speaker
    currentTime = 0
    resume() {}
    decodeAudioData = () => ({})
    createBufferSource = () => {
      const source = { ...node, onended() {}, start: () => source.onended() }
      return source
    }
    createMediaStreamDestination = () => ({ stream })
    createMediaStreamSource = () => node
    createAnalyser = () => ({ ...node, getFloatTimeDomainData() {} })
    async close() {}
  }
  class Player {
    get muted() {
      return output.muted
    }
    set muted(value: boolean) {
      output.muted = value
    }
    get volume() {
      return output.volume
    }
    set volume(value: number) {
      output.volume = value
    }
    async play() {
      if (!this.muted) output.played = true
    }
    pause() {}
  }

  const globals = {
    window: globalThis,
    navigator: { mediaDevices: { getUserMedia } },
    fetch,
    MediaStream: class {},
    RTCPeerConnection: Peer,
    Audio: Player,
    AudioContext: Context,
  }
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else Reflect.deleteProperty(globalThis, name)
    })
  }

  const state: Partial<VoiceState> = {}
  const throttle = t.mock.fn()
  const release = t.mock.fn()
  const update = (patch: Partial<VoiceState>) => Object.assign(state, patch)
  const session = createVoiceSession(mode, update, throttle, release, memory)
  const message = (type: string, delta?: string) =>
    channel.onmessage({ data: JSON.stringify({ type, delta }) })
  const delegate = (id: string, target = 'client') =>
    channel.onmessage({
      data: JSON.stringify({ type: 'session.delegation.created', delegation: { id, target } }),
    })
  async function advance(ms: number) {
    t.mock.timers.tick(ms)
    await Promise.resolve() // Let the pending getStats() reading complete.
  }
  const calls = { getUserMedia, track, fetch, channel, throttle, release }
  return { session, state, message, advance, input, output, delegate, advice, ...calls }
}

const scope = { model: 'text', target: 'job', epoch: 3 }
const statusAnswer = () => new Response('answer', { headers: { 'X-Vivant-Voice-Status': 'enabled' } })
const callId = crypto.randomUUID()
const advisorAnswer = (id: string = callId, status = 'enabled') =>
  new Response('answer', { headers: { 'X-Vivant-Voice-Advisor': id, 'X-Vivant-Voice-Status': status } })
const drain = () => new Promise<void>((resolve) => setImmediate(resolve))

const micSession = (t: TestContext, answer = advisorAnswer()) =>
  fixture(t, 'mic', answer, { ...scope, onChange: t.mock.fn() })

test('全二重通話でマイクと応答の強さを分け、終了後の計測結果は反映しない', async (t) => {
  const f = micSession(t)
  f.input.audioLevel = 0.125
  await f.session.connect()
  assert.equal(f.state.inputLevel, 0.125)
  assert.equal(f.state.level, 0)
  assert.equal(f.state.status, '通話中')
  f.output.signal = 0.3
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0.125)
  assert.equal(f.state.level, 0.3)
  f.input.audioLevel = 0
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0)
  assert.equal(f.state.level, 0.3)
  f.input.audioLevel = 0.6
  t.mock.timers.tick(120)
  f.session.stop(true)
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0)
  assert.equal(f.state.level, 0)
  assert.equal(f.getUserMedia.mock.callCount(), 1)
  assert.equal(f.fetch.mock.callCount(), 1)
})

test('マイク通話の開始時はSDPと相談範囲だけを送り、指定と異なる声が通知されたら終了する', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  assert.deepEqual(JSON.parse(String(f.fetch.mock.calls[0].arguments[1]?.body)), {
    sdp: 'offer',
    memory: scope,
  })
  const announce = (voice: string) =>
    f.channel.onmessage({
      data: JSON.stringify({ type: 'session.started', session: { audio: { output: { voice } } } }),
    })
  announce('harema')
  assert.equal(f.track.stop.mock.callCount(), 0)
  announce('shida')
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.match(f.state.status ?? '', /声が設定と異なる/)
})

test('マイクの瞬時値がないときは同じソースの累積音量の差分から実効値を求める', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  f.input.totalSamplesDuration = 0.25
  f.input.totalAudioEnergy = 0.0625
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0.5)
  assert.equal(f.state.status, '通話中')
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0)
  f.input.id = 'replacement'
  f.input.totalSamplesDuration = 8
  f.input.totalAudioEnergy = 4
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0)
  f.input.audioLevel = 1.5
  await f.advance(120)
  assert.equal(f.state.inputLevel, 1)
  f.input.audioLevel = Number.NaN
  f.input.totalAudioEnergy = 0
  f.input.totalSamplesDuration = 8.25
  await f.advance(120)
  assert.equal(f.state.inputLevel, 0)
  f.session.stop(true)
})

test('マイク許可待ちで中止した場合、後から届いたトラックを停止して接続しない', async (t) => {
  const f = micSession(t)
  const pending = f.session.connect()
  f.session.stop()
  await pending
  assert.equal(f.getUserMedia.mock.callCount(), 1)
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.equal(f.fetch.mock.callCount(), 0)
  assert.equal(f.release.mock.callCount(), 1)
})

test('マイク通話は60秒を超えても同じ接続で字幕を受け取り、手動停止で解放する', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '次の応答。' }))
  await f.advance(75_000)
  assert.equal(f.state.elapsed, 75)
  assert.equal(f.channel.send.mock.callCount(), 0)
  assert.equal(f.track.stop.mock.callCount(), 0)
  assert.equal(f.release.mock.callCount(), 0)
  f.message('session.input_transcript.delta', '次の質問')
  f.message('session.output_transcript.delta', 'ええ。')
  await f.advance(600)
  await drain()
  f.message('session.output_transcript.delta', '次の応答。')
  assert.equal(f.state.heard, '次の質問')
  assert.equal(f.state.said, 'ええ。次の応答。')
  assert.deepEqual(
    f.fetch.mock.calls.map((c) => c.arguments[0]),
    ['/api/voice', '/api/voice/prepare', '/api/voice/advice'],
  )

  f.session.stop()
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.deepEqual(
    f.channel.send.mock.calls.map((c) => JSON.parse(String(c.arguments[0])).type),
    ['session.commentary.append', 'session.close'],
  )
  f.message('session.closed')
  await f.advance(5000)
  assert.equal(f.state.elapsed, 75)
  assert.equal(f.release.mock.callCount(), 1)
})

test('通話がフィルターで止まったときは理由を表示し、自動で再送しない', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  f.channel.onmessage({
    data: JSON.stringify({ type: 'error', error: { code: 'content_filter', message: '非公開の詳細' } }),
  })
  await f.advance(3000)
  assert.match(f.state.status!, /コンテンツフィルター/)
  assert.doesNotMatch(f.state.status!, /非公開/)
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.equal(f.advice.mock.callCount(), 0)
  assert.equal(f.fetch.mock.callCount(), 1)
})

test('Liveが自然に間をつなぎ、ハヤトの回答を言い換えても、音声を止めず実際の字幕を保存する', async (t) => {
  const f = micSession(t)
  let resolve!: (r: Response) => void
  f.advice.mock.mockImplementationOnce(() => new Promise<Response>((done) => (resolve = done)))
  await f.session.connect()
  assert.equal(f.output.played, true)
  assert.equal(f.output.muted, false)
  f.message('session.input_transcript.delta', '企画会議は何時ですか？')
  await f.advance(600)
  assert.equal(f.output.muted, false)
  f.message('session.output_transcript.delta', 'はい。')
  assert.equal(f.output.muted, false)
  await f.advance(200)
  f.message('session.output_transcript.delta', 'ちょっと待ってくださいね。')
  assert.equal(f.output.muted, false)
  assert.equal(f.state.said, 'はい。ちょっと待ってくださいね。')
  resolve(Response.json({ answer: '午前十時です。' }))
  await drain()
  f.message('session.output_transcript.delta', '企画会議は朝の')
  f.message('session.output_transcript.delta', '10時からですよ。')
  assert.equal(f.output.muted, false)
  assert.equal(f.state.said, 'はい。ちょっと待ってくださいね。企画会議は朝の10時からですよ。')
  f.session.stop(true)
  const saved = f.fetch.mock.calls.find(({ arguments: [path] }) => path === '/api/memory')
  const entries = JSON.parse(String(saved?.arguments[1]?.body)).entries
  assert.deepEqual(entries, [
    { index: 0, role: 'user', text: '企画会議は何時ですか？' },
    { index: 1, role: 'assistant', text: 'はい。ちょっと待ってくださいね。企画会議は朝の10時からですよ。' },
  ])
})

test('Liveの委任は判断を開始せず、利用者の字幕が途切れたら一度だけハヤトへ渡す', async (t) => {
  const f = micSession(t)
  const result = '検討案です。' + '専門担当🎙'.repeat(44)
  f.advice.mock.mockImplementationOnce(async () =>
    Response.json({ answer: result, label: '組織デザイナー' }),
  )
  await f.session.connect()
  f.message('session.input_transcript.delta', '業務と')
  f.delegate('item_1')
  f.message('session.output_transcript.delta', 'はい。')
  await f.advance(450)
  f.message('session.input_transcript.delta', '組織を再設計して')
  f.delegate('item_1')
  f.delegate('item_2')
  await f.advance(599)
  assert.equal(f.advice.mock.callCount(), 0)
  await f.advance(1)
  assert.equal(f.state.advisorStatus, 'ハヤトが検討中')
  await drain()
  assert.equal(f.advice.mock.callCount(), 1)
  const options = f.advice.mock.calls[0].arguments[0]
  assert.equal(options?.method, 'POST')
  assert.equal(options?.redirect, 'error')
  assert.equal(options?.credentials, 'omit')
  assert.deepEqual(options?.headers, {
    Accept: 'application/x-ndjson',
    'X-Vivant-Voice-Flow': 'turn-v1',
    'Content-Type': 'application/json',
    'X-Vivant': 'local',
    'X-Vivant-External': 'confirmed',
    'X-Vivant-Voice-Advisor': callId,
  })
  const { requestId, ...body } = JSON.parse(String(options?.body))
  assert.match(requestId, /^[\da-f-]{36}$/i)
  assert.deepEqual(body, { ...scope, query: '業務と組織を再設計して', turn: 1 })
  assert.equal(f.state.advisorStatus, '組織デザイナー　ハヤトの回答　' + result)
  const sent = f.channel.send.mock.calls.map((call) => JSON.parse(String(call.arguments[0])))
  assert.ok(sent.length > 1)
  for (const event of sent) {
    assert.equal(event.type, 'session.commentary.append')
    assert.ok([null, 'item_1', 'item_2'].includes(event.delegation_id))
    assert.ok(Buffer.byteLength(event.content) <= 450)
    assert.doesNotMatch(JSON.stringify(event), new RegExp(callId))
  }
  assert.equal(sent.map((event) => event.content).join(''), result)
  assert.equal(f.state.said, 'はい。')
  f.channel.onmessage({
    data: JSON.stringify({ type: 'error', error: { client_event_id: sent[0].event_id } }),
  })
  assert.ok(String(f.state.advisorStatus).includes(result))
  assert.equal(f.output.muted, false)
  assert.equal(f.track.stop.mock.callCount(), 0)
  f.delegate('item_1')
  f.delegate('other', 'responses')
  await f.advance(700)
  assert.equal(f.advice.mock.callCount(), 1)
  f.session.stop(true)
  assert.equal(f.state.advisorStatus, undefined)
})

test('相談範囲を指定していないマイク通話はマイクを取得する前に終了する', async (t) => {
  const f = fixture(t, 'mic', advisorAnswer())
  await f.session.connect()
  assert.equal(f.getUserMedia.mock.callCount(), 0)
  assert.equal(f.fetch.mock.callCount(), 0)
  assert.equal(f.output.played, false)
  assert.equal(f.release.mock.callCount(), 1)
  assert.notEqual(f.state.status, '通話中')
})

for (const [reason, response] of [
  ['組織共有なし', advisorAnswer(callId, 'disabled')],
  ['通話IDなし', statusAnswer()],
  ['通話ID不正', advisorAnswer('enabled')],
  ['承認ヘッダーなし', new Response('answer')],
] as const) {
  test(reason + 'のマイク通話はLive単独で続けず、WebRTCの応答を適用する前に終了する', async (t) => {
    const f = micSession(t, response)
    await f.session.connect()
    assert.equal(f.track.stop.mock.callCount(), 1)
    assert.equal(f.release.mock.callCount(), 1)
    assert.notEqual(f.channel.readyState, 'open')
    assert.notEqual(f.state.status, '通話中')
    f.message('session.input_transcript.delta', '業務を設計して')
    f.message('session.output_transcript.delta', '独自の回答')
    f.delegate('item_1')
    await f.advance(3100)
    assert.equal(f.output.played, false)
    assert.equal(f.state.said, undefined)
    assert.equal(f.advice.mock.callCount(), 0)
    assert.equal(f.channel.send.mock.callCount(), 0)
    assert.deepEqual(
      f.fetch.mock.calls.map((c) => c.arguments[0]),
      ['/api/voice'],
    )
  })
}

test('委任や空白だけでは判断を始めず、通話中の判断は切断で中止して遅れた結果を破棄する', async (t) => {
  const f = micSession(t)
  let resolve!: (r: Response) => void
  f.advice.mock.mockImplementationOnce(() => new Promise<Response>((done) => (resolve = done)))
  await f.session.connect()
  f.delegate('item_1')
  f.message('session.input_transcript.delta', '　 ')
  f.message('session.output_transcript.delta', '応答中')
  await f.advance(3000)
  assert.equal(f.advice.mock.callCount(), 0)
  f.delegate('item_2')
  await f.advance(1100)
  f.message('session.input_transcript.delta', '遅延の原因を分析して')
  await f.advance(600)
  assert.equal(f.advice.mock.callCount(), 1)
  const signal = f.advice.mock.calls[0].arguments[0]?.signal
  assert.equal(signal?.aborted, false)
  f.session.stop(false)
  assert.equal(signal?.aborted, true)
  resolve(Response.json({ answer: '遅れて届いた結果' }))
  await drain()
  assert.equal(f.state.advisorStatus, undefined)
  assert.deepEqual(
    f.channel.send.mock.calls.map((c) => JSON.parse(String(c.arguments[0])).type),
    ['session.close'],
  )
})

test('ハヤトが待つと判断したら続きをまとめて送り、応答後の短い依頼は別の発話として送る', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () => Response.json({ speak: false }))
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '担当を決めますか？' }), 1)
  await f.session.connect()
  f.message('session.input_transcript.delta', '毎月の締めは、')
  await f.advance(2300)
  await drain()
  assert.equal(f.advice.mock.callCount(), 1)
  assert.equal(f.channel.send.mock.callCount(), 0)
  f.message('session.input_transcript.delta', '最終営業日です')
  await f.advance(600)
  await drain()
  f.message('session.output_transcript.delta', '担当を決めますか？')
  await f.advance(1600)
  f.message('session.input_transcript.delta', 'それで進めて')
  await f.advance(600)
  await drain()
  assert.deepEqual(
    f.advice.mock.calls.map((call) => {
      const { turn, query } = JSON.parse(String(call.arguments[0]?.body))
      return [turn, query]
    }),
    [
      [1, '毎月の締めは、'],
      [2, '毎月の締めは、最終営業日です'],
      [3, 'それで進めて'],
    ],
  )
  f.session.stop(true)
})

test('判断中に訂正が入れば先の依頼を即時中断し、後から出た古い結論を読まない', async (t) => {
  const f = micSession(t)
  let resolve!: (r: Response) => void
  f.advice.mock.mockImplementationOnce(() => new Promise<Response>((done) => (resolve = done)))
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '木曜日ですね。' }), 1)
  await f.session.connect()
  f.message('session.input_transcript.delta', '会議は火曜です。')
  await f.advance(600)
  const signal = f.advice.mock.calls[0].arguments[0]?.signal
  assert.equal(signal?.aborted, false)
  f.message('session.input_transcript.delta', 'ごめん、')
  assert.equal(signal?.aborted, true)
  await f.advance(350)
  f.message('session.input_transcript.delta', '木曜です。')
  await f.advance(600)
  await drain()
  assert.equal(f.advice.mock.callCount(), 2)
  const second = JSON.parse(String(f.advice.mock.calls[1].arguments[0]?.body))
  assert.equal(second.turn, 2)
  assert.equal(second.query, '会議は火曜です。ごめん、木曜です。')
  assert.notEqual(second.requestId, JSON.parse(String(f.advice.mock.calls[0].arguments[0]?.body)).requestId)
  resolve(Response.json({ answer: '火曜日ですね。', label: '古い結果' }))
  await drain()
  const comments = f.channel.send.mock.calls
    .map((c) => JSON.parse(String(c.arguments[0])))
    .filter((e) => e.type === 'session.commentary.append')
  assert.deepEqual(
    comments.map((c) => [c.delegation_id, c.content]),
    [[null, '木曜日ですね。']],
  )
  assert.notEqual(f.state.advisorStatus, '古い結果')
  f.session.stop(true)
})

test('HTTPエラーの本文を待つ間に依頼を訂正したら古い失敗を通話に送らない', async (t) => {
  const f = micSession(t)
  let finish!: () => void
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      finish = () => {
        controller.enqueue(new TextEncoder().encode('{"issue":"runtime","error":"内部情報"}'))
        controller.close()
      }
    },
  })
  f.advice.mock.mockImplementationOnce(
    async () =>
      new Response(body, { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' } }),
  )
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '完了は3件だよ。' }), 1)
  await f.session.connect()
  f.message('session.input_transcript.delta', '稼働中は何件？')
  await f.advance(600)
  await drain()
  f.message('session.input_transcript.delta', '訂正、完了した件数を教えて')
  assert.equal(f.advice.mock.calls[0].arguments[0]?.signal?.aborted, true)
  finish()
  await drain()
  assert.equal(f.channel.send.mock.callCount(), 0)
  await f.advance(600)
  await drain()
  assert.equal(f.state.advisorStatus, 'ハヤトの回答　完了は3件だよ。')
  assert.deepEqual(
    f.channel.send.mock.calls.map((call) => JSON.parse(String(call.arguments[0])).content),
    ['完了は3件だよ。'],
  )
  f.session.stop(true)
})

test('回答の途中で話しかけてもWebRTCは開いたまま、実際に聞こえた字幕は話者ごとに残す', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '最初に予定を調べます。' }))
  await f.session.connect()
  f.message('session.input_transcript.delta', '何から始める？')
  await f.advance(600)
  await drain()
  f.message('session.output_transcript.delta', '最初に')
  assert.equal(f.output.muted, false)
  f.message('session.input_transcript.delta', '待って')
  assert.equal(f.output.muted, false)
  f.message('session.output_transcript.delta', '予定を調べます。')
  assert.equal(f.output.muted, false)
  assert.equal(f.state.said, '最初に予定を調べます。')
  assert.equal(f.track.stop.mock.callCount(), 0)
  await f.advance(600)
  assert.equal(f.advice.mock.callCount(), 2)
  assert.equal(JSON.parse(String(f.advice.mock.calls[1].arguments[0]?.body)).query, '待って')
  f.session.stop(true)
  const saved = f.fetch.mock.calls.find(({ arguments: [path] }) => path === '/api/memory')
  assert.deepEqual(JSON.parse(String(saved?.arguments[1]?.body)).entries, [
    { index: 0, role: 'user', text: '何から始める？' },
    { index: 1, role: 'assistant', text: '最初に' },
    { index: 2, role: 'user', text: '待って' },
    { index: 3, role: 'assistant', text: '予定を調べます。' },
  ])
})

test('大きなマイク入力では一時的に音量だけを下げ、訂正の字幕が届いてもミュートしない', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '会議は火曜日です。' }))
  await f.session.connect()
  f.message('session.input_transcript.delta', '会議はいつ？')
  await f.advance(600)
  await drain()
  f.message('session.output_transcript.delta', '会議は')
  assert.equal(f.output.muted, false)
  assert.equal(f.output.volume, 1)
  f.input.audioLevel = 0.15
  await f.advance(120)
  assert.equal(f.output.muted, false)
  assert.ok(f.output.volume > 0 && f.output.volume < 1)
  f.input.audioLevel = 0
  for (let i = 0; i < 8; i++) await f.advance(120)
  assert.equal(f.output.volume, 1)
  assert.equal(f.output.muted, false)
  f.message('session.output_transcript.delta', '火曜')
  assert.equal(f.state.said, '会議は火曜')
  f.input.audioLevel = 0.15
  await f.advance(120)
  f.message('session.input_transcript.delta', '待って')
  assert.equal(f.output.muted, false)
  f.message('session.output_transcript.delta', '日です。')
  assert.equal(f.state.said, '会議は火曜日です。')
  assert.equal(f.track.stop.mock.callCount(), 0)
  assert.equal(f.advice.mock.callCount(), 1)
  f.session.stop(true)
})

test('調査中も字幕のない受信音声とマイク入力を待ち、双方が2.5秒静かになったら一度だけ声をかける', async (t) => {
  const f = micSession(t)
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      stream = controller
    },
  })
  f.advice.mock.mockImplementationOnce(
    async () => new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } }),
  )
  const sample = async (count: number) => {
    for (let i = 0; i < count; i++) await f.advance(120)
  }
  const comments = () =>
    f.channel.send.mock.calls.map((call) => {
      const event = JSON.parse(String(call.arguments[0]))
      assert.equal(event.type, 'session.commentary.append')
      return event.content
    })
  await f.session.connect()
  await sample(25)
  assert.deepEqual(comments(), [])
  f.message('session.input_transcript.delta', '遅れの原因を調べて')
  await f.advance(600)
  stream.enqueue(new TextEncoder().encode('{"progress":"分析担当に確認中です。"}\n'))
  await drain()

  f.output.signal = 0.3
  await sample(25)
  assert.deepEqual(comments(), [])
  f.output.signal = 0
  f.input.audioLevel = 0.15
  await sample(25)
  assert.deepEqual(comments(), [])
  f.input.audioLevel = 0
  await sample(20)
  assert.deepEqual(comments(), [])
  await sample(1)
  const reminder = '今調べてるから、ちょっと待ってね。'
  assert.deepEqual(comments(), [reminder])
  await sample(25)
  assert.deepEqual(comments(), [reminder])

  stream.enqueue(new TextEncoder().encode('{"answer":"資料の到着が遅れていたよ。"}\n'))
  stream.close()
  await drain()
  assert.deepEqual(comments(), [reminder, '資料の到着が遅れていたよ。'])
  assert.equal(f.advice.mock.callCount(), 1)
  assert.equal(f.state.said, undefined)
  f.session.stop(true)
})

test('環境音が続いても相槌の後にハヤトの回答を送信し、最後まで再生する', async (t) => {
  const f = micSession(t)
  f.input.audioLevel = 0.03
  f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '会議は火曜日です。' }))
  await f.session.connect()
  f.message('session.input_transcript.delta', '会議はいつ？')
  f.message('session.output_transcript.delta', 'はい。')
  for (let i = 0; i < 17; i++) await f.advance(120)
  await drain()
  assert.equal(f.state.inputLevel, 0.03)
  assert.equal(f.advice.mock.callCount(), 1)
  assert.deepEqual(
    f.channel.send.mock.calls.map((c) => JSON.parse(String(c.arguments[0])).content),
    ['会議は火曜日です。'],
  )
  for (const part of ['会議は', '火曜日', 'です。']) {
    f.message('session.output_transcript.delta', part)
    await f.advance(120)
    assert.equal(f.output.muted, false)
    assert.equal(f.output.volume, 1)
  }
  assert.equal(f.state.said, 'はい。会議は火曜日です。')
  f.session.stop(true)
})

test('遅れて届く句読点や空白で判断中の照会と読み上げを中断せず、新しい照会も作らない', async (t) => {
  const f = micSession(t)
  let resolve!: (r: Response) => void
  f.advice.mock.mockImplementationOnce(() => new Promise<Response>((done) => (resolve = done)))
  await f.session.connect()
  f.message('session.input_transcript.delta', '今日は何曜日ですか')
  await f.advance(600)
  const signal = f.advice.mock.calls[0].arguments[0]?.signal
  f.message('session.input_transcript.delta', '？')
  f.message('session.input_transcript.delta', '  ')
  assert.equal(signal?.aborted, false)
  resolve(Response.json({ answer: '火曜日です。' }))
  await drain()
  f.message('session.output_transcript.delta', '火曜日')
  f.message('session.input_transcript.delta', '。')
  f.message('session.input_transcript.delta', '　')
  assert.equal(f.output.muted, false)
  f.message('session.output_transcript.delta', 'です。')
  await f.advance(800)
  assert.equal(f.state.said, '火曜日です。')
  assert.equal(f.advice.mock.callCount(), 1)
  assert.equal(f.fetch.mock.calls.filter((c) => c.arguments[0] === '/api/voice/prepare').length, 1)
  f.session.stop(true)
})

test('判断の保留や失敗時は音声を継続し、ハヤトへの照会を自動再送しない', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () => Response.json({ speak: false }))
  await f.session.connect()
  f.message('session.input_transcript.delta', 'こんにちは')
  await f.advance(600)
  await drain()
  assert.equal(f.state.advisorStatus, undefined)
  f.advice.mock.mockImplementationOnce(async () =>
    Response.json({ label: '専門検討を完了できませんでした' }),
  )
  f.message('session.input_transcript.delta', '原因を分析して')
  await f.advance(600)
  await drain()
  assert.equal(f.state.advisorStatus, '専門検討を完了できませんでした')
  f.advice.mock.mockImplementationOnce(async () => new Response('非公開のエラー詳細', { status: 429 }))
  f.message('session.input_transcript.delta', '比較して')
  await f.advance(600)
  await drain()
  await f.advance(4000)
  assert.equal(f.state.advisorStatus, '検討を完了できませんでした')
  assert.equal(f.advice.mock.callCount(), 3)
  assert.equal(f.track.stop.mock.callCount(), 0)
  assert.equal(f.channel.send.mock.callCount(), 1)
  const event = JSON.parse(String(f.channel.send.mock.calls[0].arguments[0]))
  assert.equal(event.type, 'session.commentary.append')
  assert.equal(event.content, 'ごめん、今回は確認できなかったよ。')
  assert.equal(f.state.said, undefined)
  f.session.stop(true)
  const entries = f.fetch.mock.calls
    .filter(({ arguments: [path] }) => path === '/api/memory')
    .flatMap(({ arguments: [, options] }) => JSON.parse(String(options?.body)).entries)
  assert.ok(entries.length > 0)
  assert.ok(entries.every((entry) => entry.role === 'user'))
})

test('全発話をハヤトに渡し、遅れて届いた委任と通話終了直前の未確定字幕では呼び出さない', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  f.message('session.input_transcript.delta', 'はい')
  await f.advance(6000)
  await drain()
  assert.equal(f.advice.mock.callCount(), 1)
  assert.equal(JSON.parse(String(f.advice.mock.calls[0].arguments[0]?.body)).query, 'はい')
  f.delegate('stale')
  await f.advance(3100)
  assert.equal(f.advice.mock.callCount(), 1)
  f.message('session.input_transcript.delta', '要件を整理して')
  f.delegate('pending')
  f.session.stop(false)
  await f.advance(3100)
  assert.equal(f.advice.mock.callCount(), 1)
})

test('通話中は台帳やテキスト履歴を Live に追加送信せず、発話が始まっても認証準備は相談範囲と番号だけ', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  await f.advance(10_000)
  assert.equal('shareStatus' in f.session, false)
  assert.equal('shareText' in f.session, false)
  assert.equal('statusReady' in f.state, false)
  assert.equal(f.fetch.mock.callCount(), 1)
  f.message('session.input_transcript.delta', '業務の')
  f.message('session.input_transcript.delta', '現在の状況を教えて')
  assert.equal(f.fetch.mock.callCount(), 2)
  const [path, options] = f.fetch.mock.calls[1].arguments
  assert.equal(path, '/api/voice/prepare')
  assert.deepEqual(JSON.parse(String(options?.body)), { ...scope, turn: 1 })
  assert.equal(new Headers(options?.headers).get('X-Vivant-Voice-Advisor'), callId)
  assert.equal(f.channel.send.mock.callCount(), 0)
  f.session.stop(true)
})

for (const state of ['closing', 'open'] as const) {
  test(`回答の転送失敗時（${state}）は原文を表示し、通話を保ったまま自動再送を避ける`, async (t) => {
    const f = micSession(t)
    f.advice.mock.mockImplementationOnce(async () => Response.json({ answer: '午前です。' }))
    await f.session.connect()
    f.channel.readyState = state
    f.channel.send.mock.mockImplementationOnce(() => {
      throw new Error('mock send error')
    })
    f.message('session.input_transcript.delta', '何時ですか？')
    await f.advance(600)
    await drain()
    assert.match(f.state.advisorStatus ?? '', /午前です。/)
    assert.equal(f.state.said, undefined)
    f.message('session.output_transcript.delta', '少し待ってくださいね。')
    await f.advance(5000)
    assert.equal(f.output.muted, false)
    assert.equal(f.state.said, '少し待ってくださいね。')
    assert.equal(f.advice.mock.callCount(), 1)
    assert.equal(f.channel.send.mock.callCount(), state === 'closing' ? 0 : 1)
    assert.equal(f.track.stop.mock.callCount(), 0)
    f.message('session.input_transcript.delta', 'なんで？')
    await f.advance(600)
    await drain()
    const next = JSON.parse(String(f.advice.mock.calls[1].arguments[0]?.body))
    assert.deepEqual(next.previous, { turn: 1, delivery: 'rejected' })
    f.session.stop(true)
  })
}

test('確認失敗をLiveが受け付けても発話済みとせず、次の相談に元の番号と受付状況だけを渡す', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () =>
    Response.json({ error: '内部情報', issue: 'connection' }, { status: 500 }),
  )
  await f.session.connect()
  f.message('session.input_transcript.delta', '業務は何件？')
  await f.advance(600)
  await drain()
  const notice = JSON.parse(String(f.channel.send.mock.calls[0].arguments[0]))
  assert.equal(notice.content, 'ごめん、通信がうまくいかなくて、確認できなかったよ。')
  f.channel.onmessage({
    data: JSON.stringify({ type: 'session.commentary.appended', client_event_id: notice.event_id }),
  })
  assert.equal(f.state.said, undefined)
  f.message('session.input_transcript.delta', 'なんで？')
  await f.advance(600)
  await drain()
  const { requestId, ...body } = JSON.parse(String(f.advice.mock.calls[1].arguments[0]?.body))
  assert.ok(requestId)
  assert.deepEqual(body, {
    ...scope,
    turn: 2,
    query: 'なんで？',
    previous: { turn: 1, delivery: 'accepted' },
  })
  assert.equal(f.state.said, undefined)
  f.session.stop(true)
})

test('ハヤトの回答だけを Live に送り、切断時には実際の音声字幕だけを保存する', async (t) => {
  const f = micSession(t)
  f.advice.mock.mockImplementationOnce(async () =>
    Response.json({ answer: '声の回答です。', label: '分析担当', notes: '内部メモ' }),
  )
  await f.session.connect()
  f.message('session.input_transcript.delta', '声の質問')
  await f.advance(600)
  await drain()
  assert.equal(f.channel.send.mock.callCount(), 1)
  const event = JSON.parse(String(f.channel.send.mock.calls[0].arguments[0]))
  assert.deepEqual(event, {
    type: 'session.commentary.append',
    event_id: event.event_id,
    delegation_id: null,
    content: '声の回答です。',
  })
  assert.match(event.event_id, /^[a-f0-9-]{36}$/i)
  f.message('session.output_transcript.delta', '声の回答')
  f.message('session.closed')
  const [path, options] = f.fetch.mock.calls.at(-1)!.arguments
  assert.equal(path, '/api/memory')
  assert.equal(options?.keepalive, true)
  assert.equal(options?.signal?.aborted, false)
  const saved = JSON.parse(String(options?.body))
  assert.equal(saved.final, true)
  assert.deepEqual(saved.entries, [
    { index: 0, role: 'user', text: '声の質問' },
    { index: 1, role: 'assistant', text: '声の回答' },
  ])
})

test('接続先の期限は表示にだけ使い、期限切れの終了通知で通話を解放する', async (t) => {
  const f = micSession(t)
  await f.session.connect()
  const expires = Math.floor(Date.now() / 1000) + 10
  f.channel.onmessage({
    data: JSON.stringify({ type: 'session.started', session: { expires_at: expires } }),
  })
  assert.equal(f.state.expiresAt, expires * 1000)
  await f.advance(12_000)
  assert.equal(f.state.elapsed, 12)
  assert.equal(f.release.mock.callCount(), 0)
  assert.equal(f.fetch.mock.callCount(), 1)
  f.channel.onmessage({ data: JSON.stringify({ type: 'session.closed', reason: 'expired' }) })
  assert.match(f.state.status ?? '', /接続先のセッション期限/)
  assert.equal(f.channel.send.mock.callCount(), 0)
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.equal(f.release.mock.callCount(), 1)
})

for (const mode of ['check', 'preview'] as const) {
  test(`${mode} は記憶設定を渡されても会話の読み書きやテキスト共有をしない`, async (t) => {
    const onChange = t.mock.fn()
    const f = fixture(t, mode, advisorAnswer(), { ...scope, onChange })
    await f.session.connect()
    assert.equal(f.getUserMedia.mock.callCount(), 0)
    assert.equal(f.output.played, mode === 'preview')
    f.delegate('item_1')
    f.message('session.input_transcript.delta', '試験')
    f.message('session.output_transcript.delta', '応答')
    await f.advance(2000)
    assert.equal(f.advice.mock.callCount(), 0)
    assert.equal(f.channel.send.mock.callCount(), 0)
    f.session.stop(true)
    assert.equal(onChange.mock.callCount(), 0)
    assert.deepEqual(
      f.fetch.mock.calls.map(({ arguments: [path] }) => path),
      ['/preview.wav', '/api/voice'],
    )
    assert.equal('memory' in JSON.parse(String(f.fetch.mock.calls[1].arguments[1]?.body)), false)
  })

  test(`${mode === 'check' ? '無音の疎通試験' : '試聴'}は応答がなくても18秒で終了する`, async (t) => {
    const f = fixture(t, mode)
    f.input.audioLevel = 0.9
    await f.session.connect()
    await f.advance(17_999)
    assert.equal(f.state.inputLevel ?? 0, 0)
    assert.equal(f.channel.send.mock.callCount(), 0)
    await f.advance(1)
    assert.equal(f.state.elapsed, 18)
    assert.deepEqual(f.channel.send.mock.calls[0].arguments, [JSON.stringify({ type: 'session.close' })])
    await f.advance(1000)
    assert.equal(f.release.mock.callCount(), 1)
  })
}

test('無音の疎通試験ではマイクもスピーカーも使わず、字幕だけで成功としない', async (t) => {
  const f = fixture(t, 'check')
  await f.session.connect()
  f.message('session.input_transcript.delta', '質問')
  f.message('session.output_transcript.delta', '返答')
  await f.advance(4000)
  assert.equal(f.channel.send.mock.callCount(), 0)
  f.output.signal = 0.25
  await f.advance(200)
  assert.equal(f.state.level, 0.25)
  f.output.signal = 0
  await f.advance(2200)
  assert.equal(f.getUserMedia.mock.callCount(), 0)
  assert.equal(f.output.played, false)
  assert.equal(f.channel.send.mock.callCount(), 1)
  f.message('session.closed')
  assert.equal(f.release.mock.callCount(), 1)
  assert.equal(f.state.heard, '質問')
  assert.equal(f.state.said, '返答')
})

test('応答音声を受信しても字幕と応答の終了を待つ', async (t) => {
  const f = fixture(t, 'check')
  await f.session.connect()
  f.output.signal = 0.25
  await f.advance(200)
  f.output.signal = 0
  f.message('session.input_transcript.delta', '質問')
  await f.advance(4000)
  assert.equal(f.channel.send.mock.callCount(), 0)
  f.message('session.output_transcript.delta', '返答')
  await f.advance(1800)
  assert.equal(f.channel.send.mock.callCount(), 0)
  await f.advance(400)
  assert.equal(f.channel.send.mock.callCount(), 1)
  f.message('session.closed')
})

test('短い返答でも試験音声の送信完了から3秒は接続を維持する', async (t) => {
  const f = fixture(t, 'check')
  await f.session.connect()
  f.message('session.input_transcript.delta', '質問')
  f.message('session.output_transcript.delta', '返答')
  f.output.signal = 0.25
  await f.advance(200)
  f.output.signal = 0
  await f.advance(2600)
  assert.equal(f.channel.send.mock.callCount(), 0)
  await f.advance(400)
  assert.deepEqual(f.channel.send.mock.calls[0].arguments, [JSON.stringify({ type: 'session.close' })])
  f.message('session.closed')
})

test('429 は待機秒数を通知し、マイクを解放して自動再送しない', async (t) => {
  const f = micSession(t, Response.json({ error: '制限中', retryAfterSeconds: 4 }, { status: 429 }))
  await f.session.connect()
  assert.deepEqual(f.throttle.mock.calls[0].arguments, [4])
  assert.equal(f.track.stop.mock.callCount(), 1)
  assert.equal(f.release.mock.callCount(), 1)
  await f.advance(5000)
  assert.equal(f.fetch.mock.callCount(), 1)
})

test('ページ離脱時もWebRTC開通後の秒数と計測専用IDだけを一度送る', async (t) => {
  const measurement = crypto.randomUUID()
  const answer = advisorAnswer()
  answer.headers.set('X-Vivant-Voice-Measurement', measurement)
  const f = micSession(t, answer)
  const connecting = f.session.connect()
  await f.advance(1234)
  await connecting
  assert.equal(
    new Headers(f.fetch.mock.calls[0].arguments[1]?.headers).get('X-Vivant-Voice-Meter'),
    'duration',
  )
  f.message('session.input_transcript.delta', '相談の本文')
  await f.advance(7834)
  f.session.stop(true)
  f.session.stop(true)
  f.message('session.closed')
  const reports = f.fetch.mock.calls.filter((c) => c.arguments[0] === '/api/voice/duration')
  assert.equal(reports.length, 1)
  const request = reports[0].arguments[1]!
  assert.equal(request.keepalive, true)
  assert.equal(request.signal, undefined)
  assert.equal(request.redirect, 'error')
  assert.deepEqual(JSON.parse(String(request.body)), { measurement, seconds: 7.834 })
  assert.deepEqual(request.headers, { 'Content-Type': 'application/json', 'X-Vivant': 'local' })
  assert.ok(!JSON.stringify(request).includes(callId))
})

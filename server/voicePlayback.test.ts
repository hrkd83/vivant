import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createVoiceAdvisor } from '../src/voiceAdvisor.ts'
import { createVoiceMemory } from '../src/voiceMemory.ts'

const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
function call(t: TestContext, ...responses: Response[]) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  t.mock.method(performance, 'now', Date.now)
  const controller = new AbortController()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true })
  t.after(() => {
    controller.abort()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const sent: { event_id: string; content: string; delegation_id: string | null }[] = []
  const state: { label?: string } = {}
  const requests: { query: string; turn: number; pendingTurn?: number }[] = []
  const operations: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/voice/prepare') return Response.json({ ok: true })
    operations.push(options)
    requests.push(JSON.parse(String(options.body)))
    return responses.shift()!
  })
  const memory = createVoiceMemory({ model: 'primary', epoch: 2, onChange: () => {} })
  const session = createVoiceAdvisor(
    memory,
    crypto.randomUUID(),
    controller.signal,
    (raw) => {
      sent.push(JSON.parse(raw))
      return true
    },
    (label) => {
      state.label = label
    },
    () => {},
  )
  const say = async (text: string, startMs?: number) => {
    session.input(text, startMs)
    t.mock.timers.tick(600)
    await drain()
  }
  return { ...session, say, state, sent, requests, operations, stop: () => controller.abort() }
}

test('語尾が遅れても質問全体で一度だけ判断する。発話中に届いた委任IDは結果の対応付けにだけ使う', async (t) => {
  const f = call(t, Response.json({ answer: '午前10時です。' }))
  f.input('何時から', 900)
  f.mic(0.08)
  t.mock.timers.tick(870)
  assert.equal(f.requests.length, 0)
  f.delegate('previous', 800)
  f.delegate('current', 1300)
  await f.say('でしたっけ', 1700)
  assert.deepEqual(
    f.requests.map((r) => r.query),
    ['何時からでしたっけ'],
  )
  assert.equal(f.sent[0].delegation_id, 'current')
  assert.equal(f.sent[0].content, '午前10時です。')
  f.output('ちょっと確認しますね。')
  f.output('あ、朝の10時からでした。')
  t.mock.timers.tick(6000)
  assert.equal(f.sent.length, 1)
})

test('Liveが社交的な応答をした後は、前の挨拶を次の質問に連結しない', async (t) => {
  const f = call(t, Response.json({ speak: false }), Response.json({ answer: '東京です。' }))
  await f.say('聞こえる？')
  f.output('聞こえてますよ。')
  t.mock.timers.tick(3000)
  await f.say('首都はどこ？')
  assert.equal(f.requests[1].query, '首都はどこ？')
  assert.equal(f.sent.length, 1)
})

function specialist() {
  let finish!: (answer: string) => void
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      finish = (answer) => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ answer })))
        controller.close()
      }
    },
  })
  const response = new Response(stream, {
    headers: { 'X-Vivant-Voice-Progress': encodeURIComponent('分析担当に確認中です。') },
  })
  return { response, finish }
}

function streamed() {
  let writer!: ReadableStreamDefaultController<Uint8Array>
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller
    },
    cancel() {
      cancelled = true
    },
  })
  return {
    response: new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } }),
    write: (line: string) => writer.enqueue(new TextEncoder().encode(line)),
    bytes: (data: Uint8Array) => writer.enqueue(data),
    end: () => writer.close(),
    cancelled: () => cancelled,
  }
}

test('音声相談で旧上限を超えても空行と分割された進捗を読み、相槌の後に一度だけ回答する', async (t) => {
  const work = streamed()
  const f = call(t, work.response, Response.json({ speak: false, keepPending: true }))
  const deadlines = t.mock.method(AbortSignal, 'timeout')
  await f.say('確認して')
  const first = f.operations[0]
  assert.equal(new Headers(first.headers).get('accept'), 'application/x-ndjson')
  assert.equal(deadlines.mock.callCount(), 0)
  work.write('\n  \n')
  t.mock.timers.tick(600_000)
  await drain()
  assert.equal(first.signal?.aborted, false)
  assert.equal(f.sent.length, 0)
  const progress = new TextEncoder().encode('{"progress":"分析担当に確認中です。"}\n')
  work.bytes(progress.slice(0, 15))
  await drain()
  work.bytes(progress.slice(15))
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['分析担当に確認中です。'],
  )
  await f.say('ありがとう')
  assert.equal(f.requests[1].pendingTurn, 1)
  work.write('\n{"answer":"調査を終えました。"}\n')
  work.end()
  await drain()
  assert.equal(f.requests.length, 2)
  assert.equal(work.cancelled(), false)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['分析担当に確認中です。', '調査を終えました。'],
  )
})

test('音声相談中の通話終了で進捗通知後のストリームも終了し、再送しない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('調査して')
  work.write('{"progress":"確認中です。"}\n')
  await drain()
  f.stop()
  await drain()
  assert.equal(f.operations[0].signal?.aborted, true)
  assert.equal(work.cancelled(), true)
  assert.equal(f.requests.length, 1)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['確認中です。'],
  )
})

test('進捗通知の後に応答が途切れたら失敗を示し、未確定の回答を流さない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('相談です')
  work.write('\n{"progress":"確認中です。"}\n{"answer":"未確定')
  work.end()
  await drain()
  assert.equal(f.requests.length, 1)
  assert.equal(f.state.label, '検討を完了できませんでした')
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['確認中です。'],
  )
})

for (const keep of [true, false]) {
  test(keep ? '相槌を挟んでも専門結果を一回だけ戻す' : '訂正中に届いた旧専門結果は流さない', async (t) => {
    const work = specialist()
    const f = call(
      t,
      work.response,
      Response.json(keep ? { speak: false, keepPending: true } : { answer: '取り消しました。' }),
    )
    await f.say('分析して', 2000)
    f.input(keep ? 'ありがとう' : '訂正します', 6000)
    work.finish('担当の回答')
    await drain()
    assert.equal(f.sent.length, 1)
    t.mock.timers.tick(600)
    await drain()
    assert.equal(f.requests[1].pendingTurn, 1)
    assert.deepEqual(
      f.sent.map((e) => e.content),
      ['分析担当に確認中です。', keep ? '担当の回答' : '取り消しました。'],
    )
  })
}
test('発言を挟んだ後に専門結果が届いた場合も、前の委任IDで戻す', async (t) => {
  const work = specialist()
  const f = call(t, work.response, Response.json({ speak: false, keepPending: true }))
  f.input('分析して', 1000)
  f.delegate('first', 1300)
  t.mock.timers.tick(600)
  await drain()
  await f.say('はい', 4000)
  work.finish('担当の回答')
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.delegation_id),
    ['first', 'first'],
  )
})
test('受理後に発声がなければ原文を表示。古い結果を自動再送しない', async (t) => {
  const f = call(t, Response.json({ answer: '東京です。' }))
  await f.say('首都は？')
  assert.ok(f.acknowledge(f.sent[0].event_id, false))
  t.mock.timers.tick(5600)
  assert.match(f.state.label ?? '', /東京です。/)
  assert.equal(f.sent.length, 1)
})

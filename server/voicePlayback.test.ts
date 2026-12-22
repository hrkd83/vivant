import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createVoiceAdvisor } from '../src/voiceAdvisor.ts'
import { createVoiceMemory } from '../src/voiceMemory.ts'
import { failureMessage } from './voiceFeedback.ts'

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
  const sent: { type: string; event_id: string; content: string; delegation_id: string | null }[] = []
  const state: { label?: string } = {}
  const requests: {
    requestId: string
    query: string
    turn: number
    pendingTurn?: number
    previous?: { turn: number; delivery: 'sent' | 'accepted' | 'rejected' }
  }[] = []
  const prepares: number[] = []
  const operations: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/voice/prepare') {
      prepares.push(JSON.parse(String(options.body)).turn)
      return Response.json({ ok: true })
    }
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
  return { ...session, say, state, sent, requests, prepares, operations, stop: () => controller.abort() }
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

test('言いかけに相槌を挟んだ業務照会と短い反応は一つの依頼にまとめる', async (t) => {
  const work = streamed()
  const f = call(t, work.response, Response.json({ answer: '依頼の続き' }))
  const first = 'ねえ、今このビヴァンの中'
  const rest = 'に定義されている業務、なんか委託を受けている業務って何があるか調べてくれる'
  await f.say(first, 800)
  f.output('うん。')
  t.mock.timers.tick(4800)
  assert.equal(f.requests.length, 0)
  f.input(rest, 6100)
  f.delegate('question', 6500)
  t.mock.timers.tick(600)
  await drain()
  assert.deepEqual(
    f.requests.map((r) => r.query),
    [first + rest],
  )
  f.input('え', 7400)
  f.delegate('reaction', 7550)
  work.write(JSON.stringify({ answer: '標準定例が6件、個別委託は0件だよ。' }) + '\n')
  work.end()
  await drain()
  assert.equal(f.sent.length, 0)
  t.mock.timers.tick(600)
  await drain()
  assert.deepEqual(
    f.sent.map((e) => [e.delegation_id, e.content]),
    [['question', '標準定例が6件、個別委託は0件だよ。']],
  )
  f.acknowledge(f.sent[0].event_id, false)
  await f.say('え？')
  await f.say('うん。')
  assert.equal(f.requests.length, 1)
  assert.equal(f.sent.length, 1)
  assert.match(f.state.label ?? '', /標準定例/)
  await f.say('個別の委託を増やすには？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'accepted' })
  assert.equal(f.requests[1].query, '個別の委託を増やすには？')
})

test('回答直後の反応が新しい質問に続いたら質問全体を判断に渡す', async (t) => {
  const f = call(t, Response.json({ answer: '6件だよ。' }), Response.json({ answer: '個別は0件だよ。' }))
  await f.say('何件？')
  f.input('え')
  t.mock.timers.tick(230)
  await f.say('、個別は？')
  assert.deepEqual(
    f.requests.map((r) => r.query),
    ['何件？', 'え、個別は？'],
  )
  assert.equal(f.sent.length, 2)
})

test('催促の字幕が回答より遅れて届いても、すぐに再照会したり次の質問を潰したりしない', async (t) => {
  const f = call(t, Response.json({ answer: '午後3時だよ。' }), Response.json({ answer: '会議室だよ。' }))
  await f.say('会議の時刻は？')
  f.input('ま')
  await f.say('だ？')
  assert.equal(f.requests.length, 1)
  assert.equal(f.sent.length, 1)
  assert.ok(f.acknowledge(f.sent[0].event_id, false))
  f.input('まだ')
  await f.say('会議室の名前を聞いてなかった。どこ？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'accepted' })
  assert.match(f.requests[1].query, /^まだ会議室/)
})

test('失敗後の短い反応では前の質問を再発注せず、理由の質問にだけ前の状態を渡す', async (t) => {
  const f = call(
    t,
    Response.json({ error: true, issue: 'response' }),
    Response.json({ answer: '説明だよ。' }),
  )
  await f.say('予定は？')
  await f.say('え')
  assert.equal(f.requests.length, 1)
  assert.equal(f.sent.length, 1)
  await f.say('なぜ？')
  assert.equal(f.requests[1].query, 'なぜ？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'sent' })
})

test('分割した相槌と言いよどみで進行中の確認を中断・再送しない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('会議は何時？')
  for (const text of ['うんうん', 'へえ', 'おっ', 'えっと', 'えーと', 'なんか']) {
    for (const delta of text) {
      f.input(delta)
      t.mock.timers.tick(60)
    }
    t.mock.timers.tick(600)
    await drain()
    assert.equal(f.operations[0].signal?.aborted, false, text)
    assert.equal(f.requests.length, 1)
  }
  work.write('{"answer":"午後3時半だよ。"}\n')
  work.end()
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['午後3時半だよ。'],
  )
})

test('催促の途中で回答直後の猶予が切れても、間を置いた「なん、なんで？」に失敗理由を残す', async (t) => {
  const f = call(t, Response.json({ error: true, issue: 'response' }), Response.json({ speak: false }))
  await f.say('会議は何時？')
  t.mock.timers.tick(2490)
  f.input('ま')
  t.mock.timers.tick(50)
  await f.say('だ？')
  f.input('う')
  await f.say('ん')
  await f.say('なん、')
  t.mock.timers.tick(1000)
  assert.equal(f.requests.length, 1)
  assert.ok(f.acknowledge(f.sent[0].event_id, false))
  await f.say('なんで？')
  assert.equal(f.requests[1].query, 'なん、なんで？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'accepted' })
})

test('「業務一覧を」で間を置いても後続の絞り込みを含めてから判断する', async (t) => {
  const f = call(t, Response.json({ answer: '実行中は0件だよ。' }))
  await f.say('登録業務一覧を')
  t.mock.timers.tick(4200)
  assert.equal(f.requests.length, 0)
  await f.say('実行中だけに絞って教えて')
  assert.deepEqual(
    f.requests.map((r) => r.query),
    ['登録業務一覧を実行中だけに絞って教えて'],
  )
})

test('途中の進捗に遅れて届いた委任を、同じ発話の回答に紐づける', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('計画を調べて', 1500)
  work.write('{"progress":"調査中"}\n')
  await drain()
  f.delegate('new', 2050)
  f.delegate('stale', 1850)
  work.write('{"answer":"完了だよ。"}\n')
  work.end()
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.delegation_id),
    ['new'],
  )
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

function streamed(tagged = false) {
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
    response: new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        ...(tagged && { 'X-Vivant-Voice-Flow': 'turn-v1' }),
      },
    }),
    frame: ({ turn, requestId }: { turn: number; requestId: string }, data: object) =>
      writer.enqueue(new TextEncoder().encode(JSON.stringify({ turn, requestId, ...data }) + '\n')),
    write: (line: string) => writer.enqueue(new TextEncoder().encode(line)),
    bytes: (data: Uint8Array) => writer.enqueue(data),
    end: () => writer.close(),
    cancelled: () => cancelled,
  }
}

const reminder = '今調べてるから、ちょっと待ってね。'
const failureNotice = 'ごめん、今回は確認できなかったよ。'

test('受付から最終回答まで同じ照会番号を使い、判断中の催促・専門相談・遅い委任をまたいでも通知は一度ずつ', async (t) => {
  const work = streamed(true)
  const f = call(t, work.response, Response.json({ speak: false }))
  await f.say('会議は何時？', 1000)
  const q = f.requests[0]
  assert.equal(new Headers(f.operations[0].headers).get('X-Vivant-Voice-Flow'), 'turn-v1')
  work.frame(q, { checking: true })
  await drain()
  assert.equal(f.sent[0].type, 'session.thinking.append')
  assert.ok(!JSON.stringify(f.sent).includes(q.requestId))
  f.delegate('question', 1800)
  t.mock.timers.tick(1899)
  assert.equal(f.sent.length, 1)
  t.mock.timers.tick(1)
  assert.equal(f.sent[1].content, reminder)
  work.frame(q, { progress: '担当が確認中' })
  await drain()
  t.mock.timers.tick(5000)
  f.input('まだ', 9000)
  f.delegate('check', 9300)
  work.frame(q, { answer: '午後3時だよ。' })
  work.end()
  await drain()
  assert.equal(f.sent.length, 2)
  t.mock.timers.tick(610)
  assert.deepEqual(
    f.sent.slice(1).map((e) => [e.type, e.delegation_id, e.content]),
    [
      ['session.commentary.append', 'question', reminder],
      ['session.commentary.append', 'question', '午後3時だよ。'],
    ],
  )
  f.acknowledge(f.sent[0].event_id, true)
  f.acknowledge(f.sent[2].event_id, false)
  await f.say('えっ。')
  assert.equal(f.requests.length, 1)
  await f.say('場所は？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'accepted' })
})

test('返答が先に確定した場合は進捗を発話せず、待機や訂正の場合は無言で確認を閉じる', async (t) => {
  const a = streamed(true),
    b = streamed(true),
    c = streamed(true)
  const f = call(t, a.response, b.response, c.response)
  await f.say('こんにちは')
  a.frame(f.requests[0], { checking: true })
  a.frame(f.requests[0], { speak: false })
  a.end()
  await drain()
  t.mock.timers.tick(5000)
  await f.say('日付は？')
  b.frame(f.requests[1], { checking: true })
  await drain()
  await f.say('違った、場所は？')
  assert.ok(b.cancelled())
  c.frame(f.requests[2], { checking: true })
  c.frame(f.requests[2], { answer: '会議室だよ。' })
  c.end()
  await drain()
  t.mock.timers.tick(8000)
  assert.deepEqual(
    f.sent.filter((e) => e.type === 'session.commentary.append').map((e) => e.content),
    ['会議室だよ。'],
  )
  assert.equal(
    f.sent.filter((e) => e.type === 'session.thinking.append' && /終了/.test(e.content)).length,
    2,
  )
})

for (const violation of [
  '別の発話',
  '古い照会',
  '二重終了',
  '状態の逆転',
  '複数の結果',
  '受付前の回答',
  '空の回答',
]) {
  test('照会の順序や識別子を検証して誤った回答を読み上げない　' + violation, async (t) => {
    const work = streamed(true)
    const f = call(t, work.response)
    await f.say('業務は？')
    const q = f.requests[0]
    if (violation !== '受付前の回答') work.frame(q, { checking: true })
    const answer = { answer: '誤った回答' }
    if (violation === '別の発話') work.frame(q, { ...answer, turn: 2 })
    else if (violation === '古い照会') work.frame(q, { ...answer, requestId: crypto.randomUUID() })
    else if (violation === '複数の結果') work.frame(q, { ...answer, error: true })
    else if (violation === '空の回答') work.frame(q, { answer: '' })
    else work.frame(q, answer)
    if (violation === '二重終了') work.frame(q, { error: true })
    if (violation === '状態の逆転') work.frame(q, { progress: '進捗' })
    work.end()
    await drain()
    t.mock.timers.tick(5000)
    assert.equal(f.requests.length, 1)
    assert.deepEqual(
      f.sent.filter((e) => e.type === 'session.commentary.append').map((e) => e.content),
      [failureNotice],
    )
  })
}

test('生存通知が続く間は調査を保ち、通信断は一度だけ通知して終了する', async (t) => {
  const work = streamed(true)
  const f = call(t, work.response)
  await f.say('調べて')
  work.frame(f.requests[0], { checking: true })
  await drain()
  for (let i = 0; i < 10; i++) {
    t.mock.timers.tick(20000)
    work.write('\n')
    await drain()
  }
  assert.equal(work.cancelled(), false)
  t.mock.timers.tick(75000)
  await drain()
  assert.ok(work.cancelled())
  assert.deepEqual(
    f.sent.filter((e) => e.type === 'session.commentary.append').map((e) => e.content),
    [reminder, failureMessage('connection')],
  )
  assert.equal(f.requests.length, 1)
})

test('確認失敗後の「なんで？」の字幕が分割されても、送信直前の受付状況だけを一度引き継ぐ', async (t) => {
  const f = call(
    t,
    Response.json({ error: true, issue: 'response', answer: '内部の応答' }),
    Response.json({ speak: false }),
    Response.json({ speak: false }),
  )
  await f.say('稼働状況は？')
  assert.equal(f.requests[0].previous, undefined)
  assert.equal(f.sent[0].content, 'ごめん、回答の形式が合わなくて、内容を確認できなかったよ。')
  f.input('なん')
  t.mock.timers.tick(200)
  assert.ok(f.acknowledge(f.sent[0].event_id, false))
  await f.say('で？')
  assert.equal(f.requests[1].query, 'なんで？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'accepted' })
  await f.say('もう一度')
  assert.equal(f.requests[2].previous, undefined)
  assert.equal(f.sent.length, 1)
})

for (const delivery of ['sent', 'accepted', 'rejected']) {
  test('分割した回答の全イベントの受付状況をまとめる ' + delivery, async (t) => {
    const f = call(t, Response.json({ answer: 'あ'.repeat(240) }), Response.json({ speak: false }))
    await f.say('説明して')
    assert.equal(f.sent.length, 2)
    assert.ok(f.acknowledge(f.sent[1].event_id, delivery === 'rejected'))
    if (delivery !== 'sent') assert.ok(f.acknowledge(f.sent[0].event_id, false))
    f.output('うん。')
    await f.say('なんで？')
    assert.deepEqual(f.requests[1].previous, { turn: 1, delivery })
  })
}

test('以前の回答への遅れた拒否通知は新しい結果の受付状況を変えない', async (t) => {
  const f = call(
    t,
    Response.json({ answer: '1件だよ。' }),
    Response.json({ answer: '2件だよ。' }),
    Response.json({ speak: false }),
  )
  await f.say('作業中は？')
  await f.say('完了は？')
  assert.deepEqual(f.requests[1].previous, { turn: 1, delivery: 'sent' })
  assert.ok(f.acknowledge(f.sent[1].event_id, false))
  assert.ok(f.acknowledge(f.sent[0].event_id, true))
  await f.say('内訳は？')
  assert.deepEqual(f.requests[2].previous, { turn: 2, delivery: 'accepted' })
})

for (const phase of ['進捗なし', '催促の途中で進捗', '進捗済み']) {
  test(phase + 'でも、分割された催促中に届いた回答は元の委任に一度だけ返す', async (t) => {
    const work = streamed()
    const f = call(t, work.response)
    f.input('稼働中の業務は何件？', 1000)
    f.delegate('original', 1100)
    t.mock.timers.tick(600)
    await drain()
    if (phase === '進捗なし') t.mock.timers.tick(16_000)
    if (phase === '進捗済み') {
      work.write('{"progress":"ハヤトが確認中"}\n')
      await drain()
    }
    f.input(phase === '進捗なし' ? 'ま' : '本当', 18000)
    f.delegate('check', 18100)
    t.mock.timers.tick(120)
    assert.equal(f.operations[0].signal?.aborted, false)
    if (phase === '催促の途中で進捗') work.write('{"progress":"ハヤトが確認中"}\n')
    work.write('{"answer":"2件だよ。"}\n')
    work.end()
    await drain()
    f.input(phase === '進捗なし' ? 'だ' : 'に調べてる', 18120)
    f.input('？')
    t.mock.timers.tick(599)
    assert.equal(f.sent.length, 0)
    t.mock.timers.tick(1)
    await drain()
    t.mock.timers.tick(5000)
    assert.deepEqual(f.prepares, [1])
    assert.equal(f.requests.length, 1)
    assert.deepEqual(
      f.sent.map((event) => [event.delegation_id, event.content]),
      [['original', '2件だよ。']],
    )
  })
}

test('進捗前に繰り返し催促しても照会を作り直さず、催促の委任に元の回答を送らない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  f.input('今の状況を調べて', 1000)
  f.delegate('original', 1100)
  t.mock.timers.tick(600)
  await drain()
  work.write('\n')
  t.mock.timers.tick(2000)
  await f.say('まだ？', 3600)
  await f.say('本当に調べてる？', 4300)
  await f.say('今って本当に調べてる？', 5000)
  await f.say('なんか確認にめっちゃ時間かかってない？', 5700)
  f.delegate('late-check', 5900)
  assert.equal(f.operations[0].signal?.aborted, false)
  assert.equal(work.cancelled(), false)
  assert.equal(f.requests.length, 1)
  work.write('{"answer":"稼働中は2件だよ。"}\n')
  work.end()
  await drain()
  assert.deepEqual(
    f.sent.map((event) => [event.delegation_id, event.content]),
    [['original', '稼働中は2件だよ。']],
  )
})

for (const confirmed of [false, true]) {
  test(
    (confirmed ? '進捗後' : '進捗前') + 'の催促が取り消しに変わったら保留中の回答を破棄する',
    async (t) => {
      const work = streamed()
      const f = call(t, work.response, Response.json({ answer: '取り消したよ。' }))
      await f.say('稼働状況を教えて', 1000)
      if (confirmed) {
        work.write('{"progress":"ハヤトが確認中"}\n')
        await drain()
      }
      f.input('まだ？', 2000)
      work.write('{"answer":"古い結果"}\n')
      work.end()
      await drain()
      t.mock.timers.tick(300)
      f.input('ごめん、取り消して', 2300)
      if (!confirmed) assert.equal(f.operations[0].signal?.aborted, true)
      f.delegate('cancel', 2400)
      t.mock.timers.tick(600)
      await drain()
      assert.equal(f.requests[1].pendingTurn, confirmed ? 1 : undefined)
      assert.match(f.requests[1].query, /まだ？ごめん、取り消して$/)
      assert.deepEqual(
        f.sent.map((event) => [event.delegation_id, event.content]),
        [['cancel', '取り消したよ。']],
      )
    },
  )
}

test('照会のない催促や、催促と一部だけ一致する発言は通常どおり判断に渡す', async (t) => {
  const work = streamed()
  const f = call(
    t,
    Response.json({ speak: false }),
    work.response,
    Response.json({ answer: '確認したよ。' }),
  )
  await f.say('まだ？')
  f.output('どうしたの？')
  t.mock.timers.tick(3000)
  await f.say('この件について')
  await f.say('調べて')
  assert.deepEqual(
    f.requests.map((request) => request.query),
    ['まだ？', 'この件について', 'この件について調べて'],
  )
  assert.equal(f.operations[1].signal?.aborted, true)
})

test('催促中に結果が届いても通話が終了したら送らない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('稼働状況を確認して')
  f.input('まだ？')
  work.write('{"answer":"結果"}\n')
  work.end()
  await drain()
  f.stop()
  t.mock.timers.tick(3000)
  assert.equal(f.sent.length, 0)
  assert.equal(f.requests.length, 1)
})

test('進捗は画面にすぐ表示し、双方の発話が2.5秒途切れたら一度だけ声をかける', async (t) => {
  const work = streamed()
  const f = call(
    t,
    work.response,
    Response.json({ speak: false, keepPending: true }),
    Response.json({ speak: false }),
  )
  await f.say('この件を調べて')
  work.write('{"progress":"ハヤトが確認中"}\n')
  await drain()
  assert.equal(f.state.label, 'ハヤトが確認中')
  t.mock.timers.tick(1899)
  assert.equal(f.sent.length, 0)
  f.output('うん。')
  t.mock.timers.tick(2499)
  assert.equal(f.sent.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [reminder],
  )
  await f.say('うん、待ってるよ')
  assert.equal(f.requests[1].previous, undefined)
  assert.equal(f.state.label, 'ハヤトが確認中')
  t.mock.timers.tick(10_000)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [reminder],
  )
  work.write('{"answer":"回答だよ。"}\n')
  work.end()
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [reminder, '回答だよ。'],
  )
  assert.ok(f.acknowledge(f.sent[0].event_id, true))
  assert.ok(f.acknowledge(f.sent[1].event_id, false))
  await f.say('なんで？')
  assert.deepEqual(f.requests[2].previous, { turn: 1, delivery: 'accepted' })
})

test('進捗より前の沈黙も含めて2.5秒。回答が先に届けば声かけを取り消す', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  await f.say('原因を調べて')
  t.mock.timers.tick(1600)
  work.write('{"progress":"確認中です。"}\n')
  await drain()
  t.mock.timers.tick(299)
  assert.equal(f.sent.length, 0)
  work.write('{"answer":"分かったよ。"}\n')
  work.end()
  await drain()
  t.mock.timers.tick(8000)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['分かったよ。'],
  )
  assert.match(f.state.label ?? '', /分かったよ/)
})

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
  t.mock.timers.tick(1)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [reminder],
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
    [reminder, '調査を終えました。'],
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
  t.mock.timers.tick(3000)
  assert.equal(f.sent.length, 0)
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
  t.mock.timers.tick(3000)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [failureNotice],
  )
})

test('回答待ちの検討に失敗したら元の通話に一度だけ終了を伝え、エラーの詳細を読み上げない', async (t) => {
  const work = streamed()
  const f = call(t, work.response)
  f.input('いま動いている業務を調べて', 1000)
  f.delegate('lookup', 1100)
  t.mock.timers.tick(600)
  await drain()
  work.write('{"progress":"ハヤトが確認中"}\n')
  await drain()
  t.mock.timers.tick(1900)
  work.write('{"error":true,"issue":"model","label":"内部情報","answer":"未確認の回答"}\n')
  work.end()
  await drain()
  assert.equal(f.state.label, '検討を完了できませんでした（AIモデルの処理エラー）')
  assert.ok(f.acknowledge(f.sent[1].event_id, true))
  t.mock.timers.tick(10_000)
  assert.deepEqual(
    f.sent.map((e) => [e.delegation_id, e.content]),
    [
      ['lookup', reminder],
      ['lookup', 'ごめん、回答を作る途中でエラーが起きて、確認できなかったよ。'],
    ],
  )
  assert.equal(f.state.label, '検討を完了できませんでした（AIモデルの処理エラー）')
  assert.equal(f.requests.length, 1)
})

test('不明な失敗理由や内部情報は表示せず、次の照会には失敗した質問を混ぜない', async (t) => {
  const f = call(
    t,
    Response.json({ error: true, issue: '内部情報', label: '内部ラベル' }),
    Response.json({ answer: '稼働中は2件だよ。' }),
  )
  await f.say('予定を教えて')
  assert.equal(f.state.label, '検討を完了できませんでした')
  await f.say('稼働中は何件？')
  assert.equal(f.requests[1].query, '稼働中は何件？')
  assert.deepEqual(
    f.sent.map((e) => e.content),
    [failureNotice, '稼働中は2件だよ。'],
  )
})

test('HTTPエラーは既知の理由だけを画面に補足し、古い形式や未知の理由でも固定文だけを送る', async (t) => {
  const cases = [
    ['request', '（接続先がリクエストを受け付けませんでした）'],
    ['connection', '（通信エラー）'],
    ['model', '（AIモデルの処理エラー）'],
    ['runtime', '（ハヤトの実行エラー）'],
    ['response', '（回答の形式エラー）'],
    ['非公開の理由', ''],
    [undefined, ''],
  ] as const
  const f = call(
    t,
    ...cases.map(([issue]) =>
      Response.json(
        { issue, error: '内部のエラー詳細', label: '内部ラベル', answer: '未確定の回答' },
        { status: 500 },
      ),
    ),
  )
  for (const [, suffix] of cases) {
    await f.say('稼働状況を確認して')
    assert.equal(f.state.label, '検討を完了できませんでした' + suffix)
  }
  assert.deepEqual(
    f.sent.map((event) => event.content),
    cases.map(([issue]) => failureMessage(issue)),
  )
})

test('相槌の判断中に失敗した照会は継続が確定したときだけ元の委任に一度通知する', async (t) => {
  const work = streamed()
  const followup = streamed()
  const f = call(t, work.response, followup.response)
  f.input('いま何件動いてる？', 1000)
  f.delegate('lookup', 1100)
  t.mock.timers.tick(600)
  await drain()
  work.write('{"progress":"ハヤトが確認中"}\n')
  await drain()
  f.input('うん、待ってるよ', 1800)
  f.delegate('followup', 1900)
  t.mock.timers.tick(600)
  await drain()
  assert.equal(f.requests[1].pendingTurn, 1)
  work.write('{"error":true,"issue":"connection"}\n')
  work.end()
  await drain()
  t.mock.timers.tick(3000)
  assert.equal(f.sent.length, 0)
  followup.write('{"speak":false,"keepPending":true}\n')
  followup.end()
  await drain()
  t.mock.timers.tick(5000)
  assert.equal(f.state.label, '検討を完了できませんでした（通信エラー）')
  assert.deepEqual(
    f.sent.map((event) => [event.delegation_id, event.content]),
    [['lookup', 'ごめん、通信がうまくいかなくて、確認できなかったよ。']],
  )
  assert.equal(f.requests.length, 2)
})

test('取り消しの判断中に届いた旧照会の失敗は読み上げない', async (t) => {
  const work = streamed()
  const f = call(t, work.response, Response.json({ answer: '取り消したよ。' }))
  await f.say('稼働中の業務を調べて')
  work.write('{"progress":"ハヤトが確認中"}\n')
  await drain()
  f.input('取り消して')
  work.write('{"error":true,"issue":"connection"}\n')
  work.end()
  await drain()
  assert.equal(f.sent.length, 0)
  t.mock.timers.tick(600)
  await drain()
  t.mock.timers.tick(5000)
  assert.deepEqual(
    f.sent.map((e) => e.content),
    ['取り消したよ。'],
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
    assert.equal(f.sent.length, 0)
    t.mock.timers.tick(600)
    await drain()
    assert.equal(f.requests[1].pendingTurn, 1)
    t.mock.timers.tick(3000)
    assert.deepEqual(
      f.sent.map((e) => e.content),
      [keep ? '担当の回答' : '取り消しました。'],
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
  t.mock.timers.tick(1800)
  await f.say('はい', 4000)
  t.mock.timers.tick(1899)
  assert.equal(f.sent.length, 0)
  t.mock.timers.tick(1)
  assert.equal(f.sent[0].content, reminder)
  work.finish('担当の回答')
  await drain()
  assert.deepEqual(
    f.sent.map((e) => e.delegation_id),
    ['first', 'first'],
  )
})
test('受信した回答の原文をすぐ表示し、Liveが相槌だけ返しても消去や再送をしない', async (t) => {
  const f = call(t, Response.json({ answer: '東京です。' }))
  await f.say('首都は？')
  assert.equal(f.state.label, 'ハヤトの回答　東京です。')
  assert.ok(f.acknowledge(f.sent[0].event_id, false))
  f.output('今確認してるよ。')
  t.mock.timers.tick(5600)
  assert.equal(f.state.label, 'ハヤトの回答　東京です。')
  assert.equal(f.sent.length, 1)
})

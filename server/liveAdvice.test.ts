import assert from 'node:assert/strict'
import child from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { Conflict, openLedger } from './ledger.ts'
import { createLiveAdvice } from './liveAdvice.ts'
import { streamVoiceTurn } from './voiceStream.ts'
import { liaisonScope } from './memory.ts'
import { initial } from './platform.ts'
import { ensurePresetAssignments } from './presetAssignments.ts'
import type { Session } from './schema.ts'

const ref = { model: aiTextId, epoch: 0 }
const approved = { text: 'approved/gpt-6-luna', voice: 'approved/gpt-live-1' }
const specialists = { ...approved, sol: 'approved/gpt-6.1-sol' }
const turn = (query: string, turn = 1) => ({ ...ref, query, turn, requestId: crypto.randomUUID() })
const reply = (answer: string) => ({ action: 'reply', answer, plan: null })
const consult = {
  action: 'consult',
  answer: '',
  plan: {
    lead: { model: 'primary', effort: 'low' },
    specialists: [{ role: '分析担当', model: 'sol', effort: 'medium' }],
  },
}
type Call = {
  model: string
  input: string
  reasoning: { effort: string }
  text?: { format: { name: string; strict: boolean } }
  signal: AbortSignal
}
type ResponseStep = string | object | (() => Promise<unknown>)

// Exercise the actual Hayato and specialist SDK processes. Only the credential
// lookup and network responses are simulated. No WebRTC delegation is needed.
async function fixture(t: TestContext, organization: object, ...steps: ResponseStep[]) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await db.change('init', 0, initial)
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '/virtual/live-advice.json', PATH: '' })
  const read = t.mock.method(fs, 'readFileSync', () =>
    JSON.stringify({
      text: { resource: 'approved', deployment: 'gpt-6-luna' },
      voice: { resource: 'approved', deployment: 'gpt-live-1' },
      organization,
    }),
  )
  try {
    initAIConfig()
  } finally {
    read.mock.restore()
  }
  t.after(() => {
    process.env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
  const credentials = t.mock.method(
    child,
    'execFile',
    (_f: string, _a: string[], _o: object, done: (err: null, text: string) => void) =>
      done(null, 'example-credential'),
  )
  const calls: Call[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    calls.push({ ...JSON.parse(String(options.body)), signal: options.signal })
    const step = steps.shift()
    assert.ok(step, '予定していないモデル呼び出し')
    const result = typeof step === 'function' ? await step() : step
    const text = typeof result === 'string' ? result : JSON.stringify(result)
    return Response.json({
      output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text }] }],
    })
  })
  const service = createLiveAdvice(db)
  const credentialSignal = (index: number) =>
    (credentials.mock.calls[index].arguments[2] as { signal: AbortSignal }).signal
  return {
    db,
    calls,
    service,
    token: service.issue(ref),
    credentials: () => credentials.mock.callCount(),
    credentialSignal,
  }
}

test('先読みの期限は未使用の認証だけを破棄し、相談が始まったら処理の完了まで再取得しない', async (t) => {
  const { db, calls, service, token, credentials, credentialSignal } = await fixture(
    t,
    approved,
    reply('了解しました。'),
  )
  await db.hayato.start()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const input = { ...ref, turn: 1 }
    assert.equal(await service.prepare(token, input), true)
    t.mock.timers.tick(60_000)
    assert.equal(credentialSignal(0).aborted, true)
    assert.equal(calls.length, 0)
    assert.equal(await service.prepare(token, input), true)
    const lookup = service.lookup(token, turn('続きです。'), t.signal)
    t.mock.timers.tick(600_000)
    assert.equal(credentialSignal(1).aborted, false)
    const result = await lookup
    assert.ok(result && 'answer' in result)
    assert.equal(result.answer, '了解しました。')
    assert.equal(credentialSignal(1).aborted, true)
    assert.equal(credentials(), 2)
    assert.equal(calls.length, 1)
  } finally {
    t.mock.timers.reset()
  }
})

test('発話開始時は同じ通話・相談・発話番号の認証だけを一度準備し、確定するまで推論しない', async (t) => {
  const { db, calls, credentials, service, token } = await fixture(
    t,
    approved,
    reply('午前10時です。'),
    reply('1時間の予定です。'),
  )
  assert.ok(token)
  const first = { ...ref, turn: 1 }
  const runs = db.hayato.status()?.runs
  assert.equal(await service.prepare(crypto.randomUUID(), first), false)
  for (const change of [
    { model: 'other' },
    { target: 'other-job' },
    { epoch: 1 },
    ...[undefined, '1', 0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((turn) => ({ turn })),
  ])
    assert.equal(await service.prepare(token, { ...first, ...change }), false)
  assert.equal(credentials(), 0)
  const results = await Promise.all([service.prepare(token, first), service.prepare(token, first)])
  assert.deepEqual(results.sort(), [false, true])
  assert.equal(credentials(), 1)
  assert.equal(calls.length, 0)
  assert.equal(db.hayato.status()?.runs, runs)

  const a = await service.lookup(token, turn('会議は何時から？'), t.signal)
  assert.equal(a && 'answer' in a && a.answer, '午前10時です。')
  assert.equal(credentials(), 1)
  assert.equal(calls.length, 1)
  assert.equal(await service.prepare(token, first), false)

  // A superseding turn cannot reuse the cancelled turn's credential.
  assert.equal(await service.prepare(token, { ...ref, turn: 2 }), true)
  assert.equal(credentials(), 2)
  const b = await service.lookup(token, turn('何時間を予定していますか？', 3), t.signal)
  assert.equal(b && 'answer' in b && b.answer, '1時間の予定です。')
  assert.equal(credentials(), 3)
  assert.equal(calls.length, 2)
})

test('相談を消去すると旧通話の認証準備を拒否し、取得済みの認証でも推論しない', async (t) => {
  const { db, calls, credentials, service, token } = await fixture(t, approved)
  assert.ok(token)
  const concurrent = service.issue(ref)
  const first = { ...ref, turn: 1 }
  assert.equal(await service.prepare(token, first), true)
  await db.memory.clear(liaisonScope(ref), ref.epoch)
  assert.equal(await service.prepare(concurrent, first), false)
  assert.equal(await service.prepare(concurrent, { ...first, epoch: 1 }), false)
  await assert.rejects(service.lookup(token, turn('前の相談について'), t.signal), Conflict)
  assert.equal(credentials(), 1)
  assert.equal(calls.length, 0)
})

test('ごみ箱に入れたスレッドの発行済み通話だけを無効にする', async (t) => {
  const { calls, credentials, service, token } = await fixture(t, approved)
  const linked = { ...ref, target: 't-abc' }
  const another = service.issue(linked)
  assert.ok(another && token)
  service.revoke(linked.target)
  assert.equal(await service.prepare(another, { ...linked, turn: 1 }), false)
  assert.equal(await service.prepare(token, { ...ref, turn: 1 }), true)
  service.revoke(undefined)
  assert.equal(await service.lookup(token, turn('続き'), t.signal), undefined)
  assert.equal(credentials(), 1)
  assert.equal(calls.length, 0)
})

test('専門モデル未設定でも音声の最初の判断と即答をハヤトが1回の推論で処理する', async (t) => {
  const { db, calls, service, token } = await fixture(t, approved, reply('午前10時です。'))
  assert.ok(token)
  await db.memory.append(liaisonScope(ref), 0, [
    { role: 'user', text: '会議は午前10時です', source: 'text', session: 'chat', index: 0 },
  ])
  const request = turn('会議は何時ですか？')
  const result = await service.lookup(token, request, t.signal, () => assert.fail('即答の進捗通知'))
  assert.equal(result && 'answer' in result && result.answer, '午前10時です。')
  assert.equal(db.hayato.status()?.runs, 1)
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.model, 'gpt-6-luna')
  assert.equal(call.text?.format.name, 'hayato_voice_turn')
  assert.equal(call.text?.format.strict, true)
  assert.equal(JSON.parse(call.input).相談, request.query)
  assert.match(call.input, /会議は午前10時/)
  assert.ok(!call.input.includes(token))
  assert.ok(!call.input.includes(request.requestId))
})

test('聞き取り中はハヤトの判断だけで待機し、専門担当・回答モデルは呼ばない', async (t) => {
  const { db, calls, service, token } = await fixture(t, specialists, {
    action: 'wait',
    answer: '',
    plan: null,
  })
  assert.ok(token)
  const waiting = await service.lookup(token, turn('まず、確認したいのが'), t.signal, () =>
    assert.fail('聞き取り中の進捗通知'),
  )
  assert.deepEqual(waiting, { speak: false })
  assert.equal(calls.length, 1)
  assert.equal(db.hayato.status()?.runs, 1)
})

test('ハヤトの判断で専門担当が案を作成・検証し、回答を一度だけハヤトに戻す', async (t) => {
  const { db, calls, service, token } = await fixture(
    t,
    specialists,
    consult,
    { action: 'propose', value: '照合用の内部メモ' },
    { action: 'accept', value: null },
    '担当別に待ち時間を確認しましょう。',
  )
  assert.ok(token)
  const progress: [string, number][] = []
  const result = await service.lookup(token, turn('報告の遅れを分析して。'), t.signal, (note) => {
    progress.push([note, calls.length])
  })
  assert.deepEqual(progress, [['分析担当にも聞いてみますね。', 1]])
  assert.ok(result && 'answer' in result)
  assert.equal(result.answer, '担当別に待ち時間を確認しましょう。')
  assert.match(result.label ?? '', /分析担当/)
  assert.doesNotMatch(JSON.stringify(result), /照合用の内部メモ/)
  assert.equal(db.hayato.status()?.runs, 1)
  assert.deepEqual(
    calls.map((c) => [c.model, c.reasoning.effort, c.text?.format.name]),
    [
      ['gpt-6-luna', 'low', 'hayato_voice_turn'],
      ['gpt-6.1-sol', 'medium', 'vivant_agent'],
      ['gpt-6.1-sol', 'medium', 'vivant_agent'],
      ['gpt-6-luna', 'low', undefined],
    ],
  )
  assert.match(calls[3].input, /照合用の内部メモ/)
})

const wait = { action: 'wait', answer: '', plan: null }
const proposal = { action: 'propose', value: '件数だけでは判断できません。' }
const accepted = { action: 'accept', value: null }
const conclusion = '期間も比較しましょう。'

function pendingConsult(t: TestContext, ...steps: ResponseStep[]) {
  return pendingAdvice(t, consult, proposal, ...steps)
}

async function pendingAdvice(
  t: TestContext,
  choice: object,
  result: string | object,
  ...steps: ResponseStep[]
) {
  let release!: () => void
  const blocked = new Promise<void>((done) => {
    release = done
  })
  t.after(release)
  const context = await fixture(
    t,
    specialists,
    choice,
    async () => {
      await blocked
      return result
    },
    ...steps,
  )
  return { ...context, release }
}

test('ハヤト単独の検討も一度だけ進捗を伝え、相槌なら継続し、取消なら中断する', async (t) => {
  const solo = { ...consult, plan: { lead: { model: 'sol', effort: 'high' }, specialists: [] } }
  const cancelled = '取り消したよ。'
  const { calls, service, token, release } = await pendingAdvice(
    t,
    solo,
    conclusion,
    wait,
    reply(cancelled),
  )
  const notices: string[] = []
  const notify = (text: string) => notices.push(text)
  const first = service.lookup(token, turn('一人でじっくり考えて。'), t.signal, notify)
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  assert.deepEqual(notices, ['ハヤトが確認中'])
  const interject = (query: string, n: number) =>
    service.lookup(token, { ...turn(query, n), pendingTurn: 1 }, t.signal, notify)
  assert.deepEqual(await interject('うん、待つよ。', 2), { speak: false, keepPending: true })
  assert.deepEqual(JSON.parse(calls[2].input).回答待ちの担当, [])
  assert.equal(calls[1].signal.aborted, false)
  const result = await interject('やっぱり取り消して。', 3)
  assert.equal(result && 'answer' in result && result.answer, cancelled)
  assert.equal(calls[1].signal.aborted, true)
  release()
  assert.equal(await first, undefined)
  assert.deepEqual(notices, ['ハヤトが確認中'])
})

test('進捗を尋ねた間に元の相談が失敗しても、待機の判断で失敗通知を解放する', async (t) => {
  const solo = { ...consult, plan: { lead: { model: 'sol', effort: 'high' }, specialists: [] } }
  const { calls, service, token, release } = await pendingAdvice(t, solo, '', wait, wait)
  const first = service.lookup(token, turn('調べて。'), t.signal, () => {})
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  release()
  await assert.rejects(first)
  const status = await service.lookup(token, { ...turn('本当に調べてる？', 2), pendingTurn: 1 }, t.signal)
  assert.deepEqual(status, { speak: false, keepPending: true })
  assert.deepEqual(JSON.parse(calls[2].input).回答待ちの担当, [])
  assert.deepEqual(await service.lookup(token, turn('うん。', 3), t.signal), { speak: false })
  assert.equal(JSON.parse(calls[3].input).回答待ちの担当, undefined)
})

test('通話の認証期限や別通話の開始で受付済みの照会を中止しない。期限後の新規照会は拒否する', async (t) => {
  const { calls, service, token, release } = await pendingConsult(t, accepted, conclusion)
  const running = service.lookup(token, turn('分析してください。'), t.signal, () => {})
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  for (let i = 0; i < 33; i++) assert.ok(service.issue(ref))
  assert.equal(calls[1].signal.aborted, false)
  const later = Date.now() + 3 * 60 * 60 * 1000
  const clock = t.mock.method(Date, 'now', () => later)
  assert.ok(service.issue(ref))
  assert.equal(calls[1].signal.aborted, false)
  assert.equal(await service.lookup(token, turn('追加です', 2), t.signal), undefined)
  clock.mock.restore()
  release()
  const result = await running
  assert.ok(result && 'answer' in result)
  assert.equal(result.answer, conclusion)
  assert.equal(calls.length, 4)
})

test('サーバー終了時は先読みと進捗通知済みの照会を両方中断し、再送や遅延応答を防ぐ', async (t) => {
  const { calls, service, token, release, credentials, credentialSignal } = await pendingConsult(t)
  const running = service.lookup(token, turn('分析してください。'), t.signal, () => {})
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  assert.equal(await service.prepare(token, { ...ref, turn: 2 }), true)
  const auth = credentialSignal(credentials() - 1)
  assert.equal(auth.aborted, false)
  service.close()
  assert.equal(auth.aborted, true)
  assert.equal(calls[1].signal.aborted, true)
  release()
  assert.equal(await running, undefined)
  assert.equal(service.issue(ref), undefined)
  assert.equal(await service.lookup(token, turn('続き', 2), t.signal), undefined)
  assert.equal(calls.length, 2)
})

test('進捗通知後の相槌は同じ専門担当の照会を続け、完了済みの結果にも継続判断を返せる', async (t) => {
  const { calls, service, token, release } = await pendingConsult(t, wait, accepted, conclusion, wait, wait)
  const notices: string[] = []
  const first = service.lookup(token, turn('分析を依頼します。'), t.signal, (text) => notices.push(text))
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  assert.equal(notices.length, 1)
  const interject = (query: string, n: number) =>
    service.lookup(token, { ...turn(query, n), pendingTurn: 1 }, t.signal)
  const keep = { speak: false, keepPending: true }
  assert.deepEqual(await interject('うん、待つよ。', 2), keep)
  assert.equal(calls[1].signal.aborted, false)
  assert.deepEqual(JSON.parse(calls[2].input).回答待ちの担当, ['分析担当'])
  release()
  const result = await first
  assert.ok(result && 'answer' in result)
  assert.equal(result.answer, conclusion)
  // Another interjection was in flight while the original HTTP body arrived.
  assert.deepEqual(await interject('ありがとう', 3), keep)
  assert.deepEqual(JSON.parse(calls[5].input).回答待ちの担当, ['分析担当'])
  assert.doesNotMatch(calls[5].input, /件数だけでは|期間も比較/)
  assert.deepEqual(await service.lookup(token, turn('こんにちは。', 4), t.signal), { speak: false })
  assert.equal(JSON.parse(calls[6].input).回答待ちの担当, undefined)
})

test('進捗通知後でもハヤトが取消に応答したら専門検討を中断し、旧番号の結果を復活させない', async (t) => {
  const { calls, service, token, release } = await pendingConsult(t, reply('依頼は取り下げますね。'), wait)
  const first = service.lookup(token, turn('調べてほしい。'), t.signal, () => {})
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  const correction = await service.lookup(
    token,
    { ...turn('あ、やっぱりもういいよ。', 2), pendingTurn: 1 },
    t.signal,
  )
  assert.ok(correction && 'answer' in correction)
  assert.equal(correction.answer, '依頼は取り下げますね。')
  assert.deepEqual(JSON.parse(calls[2].input).回答待ちの担当, ['分析担当'])
  assert.equal(calls[1].signal.aborted, true)
  release()
  assert.equal(await first, undefined)
  assert.deepEqual(await service.lookup(token, { ...turn('ありがとう', 3), pendingTurn: 1 }, t.signal), {
    speak: false,
  })
  assert.equal(JSON.parse(calls[3].input).回答待ちの担当, undefined)
})

test('進捗通知前の相談は保留番号を付けた相槌でも引き継げず、従来どおり中断する', async (t) => {
  const { calls, service, token, release } = await pendingConsult(t, wait)
  const first = service.lookup(token, turn('調べてほしい。'), t.signal)
  await t.waitFor(() => assert.equal(calls.length, 2), { timeout: 10000 })
  const interruption = { ...turn('ありがとう', 2), pendingTurn: 1 }
  for (const pendingTurn of [0, 2, 1.2, '1', null])
    assert.equal(await service.lookup(token, { ...interruption, pendingTurn }, t.signal), undefined)
  assert.equal(calls[1].signal.aborted, false)
  assert.deepEqual(await service.lookup(token, interruption, t.signal), { speak: false })
  assert.equal(calls[1].signal.aborted, true)
  release()
  assert.equal(await first, undefined)
  assert.equal(JSON.parse(calls[2].input).回答待ちの担当, undefined)
})

test('割り込みは旧判断を中断し、遅れた専門招集・同じ発話の再送を無視する', async (t) => {
  let release!: () => void
  const blocked = new Promise<void>((done) => {
    release = done
  })
  t.after(release)
  const { calls, service, token } = await fixture(
    t,
    specialists,
    async () => {
      await blocked
      return consult
    },
    reply('訂正ですね。'),
  )
  assert.ok(token)
  const first = turn('分析をお願いします。')
  const corrected = turn('訂正です。今は不要です。', 3)
  const previous = service.lookup(token, first, t.signal)
  await t.waitFor(() => assert.equal(calls.length, 1), { timeout: 10000 })
  assert.equal(await service.lookup(token, turn('同じ番号'), t.signal), undefined)
  assert.ok(!calls[0].signal.aborted)
  const latest = await service.lookup(token, corrected, t.signal)
  assert.ok(calls[0].signal.aborted)
  release()
  assert.equal(await previous, undefined)
  assert.equal(latest && 'answer' in latest && latest.answer, '訂正ですね。')
  assert.equal(await service.lookup(token, turn('遅れて来た発言', 2), t.signal), undefined)
  assert.equal(await service.lookup(token, turn('同じ番号', 3), t.signal), undefined)
  assert.equal(await service.lookup(token, { ...corrected, turn: 4 }, t.signal), undefined)
  assert.equal(calls.length, 2)
})

test('形式失敗後の「なん、なんで」は同じ通話の失敗理由を返し、台帳を再推論しない', async (t) => {
  const { service, token, calls } = await fixture(t, approved, '{"action":', reply('新しい回答'))
  await assert.rejects(service.lookup(token, turn('報告書の予定は？'), t.signal), /通話判断/)
  const previous = { turn: 1, delivery: 'accepted', reason: '非公開の理由' }
  const result = await service.lookup(token, { ...turn('なん、なんで', 2), previous }, t.signal)
  assert.ok(result && 'answer' in result)
  assert.equal(result.answer, 'ごめん、回答の形式が合わなくて、内容を確認できなかったよ。')
  assert.equal(calls.length, 1)
  await service.lookup(token, { ...turn('なんで？', 3), previous }, t.signal)
  assert.equal(calls.length, 2)
  assert.equal(JSON.parse(calls[1].input).直前の通知, undefined)
})

test('音声側の受付状況と固定の失敗理由を一度だけ同じ通話へ返す', async (t) => {
  const { service, token, calls } = await fixture(
    t,
    approved,
    '非公開の応答',
    reply('別通話です。'),
    reply('形式が合わなかったよ。'),
    reply('次の相談です。'),
    reply('新しい相談です。'),
  )
  const other = service.issue(ref)
  await assert.rejects(service.lookup(token, turn('案件を確認して'), t.signal), /通話判断/)
  const previous = { turn: 1, delivery: 'sent', reason: '非公開の理由' }
  await service.lookup(other, { ...turn('なぜ？', 2), previous }, t.signal)
  assert.equal(JSON.parse(calls[1].input).直前の通知, undefined)
  await service.lookup(token, { ...turn('さっきの確認が失敗した理由は？', 2), previous }, t.signal)
  assert.deepEqual(JSON.parse(calls[2].input).直前の通知, {
    結果: '確認失敗',
    終了理由: 'ごめん、回答の形式が合わなくて、内容を確認できなかったよ。',
    音声側への通知: '送信済み・受付未確認',
  })
  assert.doesNotMatch(calls[2].input, /非公開の理由|非公開の応答/)
  await service.lookup(
    token,
    { ...turn('次の相談', 3), previous: { turn: 2, delivery: 'rejected' } },
    t.signal,
  )
  assert.deepEqual(JSON.parse(calls[3].input).直前の通知, { 結果: '回答', 音声側への通知: '受付失敗' })
  await service.lookup(
    token,
    { ...turn('続き', 4), previous: { turn: 3, delivery: ['accepted'] } },
    t.signal,
  )
  assert.equal(JSON.parse(calls[4].input).直前の通知, undefined)
})

test('現在の台帳で答えられる一覧は実行環境を通り、外部照会が発生しない', async (t) => {
  const { service, token, calls, db } = await fixture(t, approved)
  const result = await service.lookup(token, turn('業務の一覧を教えて'), t.signal)
  assert.ok(result && 'answer' in result)
  assert.match(result.answer ?? '', /まだない/)
  const { state } = await db.change('add-presets', 1, () => {
    const mutation = initial()
    ensurePresetAssignments(mutation.state)
    return mutation
  })
  assert.equal(state.assignments.length, 6)
  const list = await service.lookup(
    token,
    turn('えっと、今ビヴァンにどういう業務が実装されているか、教えてほ', 2),
    t.signal,
  )
  assert.ok(list && 'answer' in list && list.answer)
  assert.match(list.answer, /標準定例の6件/)
  for (const job of state.assignments) assert.ok(job.title && list.answer.includes(job.title))
  assert.doesNotMatch(list.answer, /実行中|事実照合|企業情報待ち/)
  assert.equal(calls.length, 0)
  assert.equal(db.hayato.status()?.runs, 2)
})

test('発話ごとに受付と終端が対応し、台帳の回答と形式失敗を混ぜず、聞き返しでも再推論しない', async (t) => {
  const { service, token, calls, db } = await fixture(t, approved, '未完のモデル応答')
  await db.change('add-presets', 1, () => {
    const mutation = initial()
    ensurePresetAssignments(mutation.state)
    return mutation
  })
  const log = t.mock.method(console, 'error', () => {})
  const run = async (
    input: Omit<ReturnType<typeof turn>, 'requestId'> & { requestId: string; previous?: object },
    grant: unknown = token,
  ) => {
    const frames: Record<string, unknown>[] = []
    const handled = await streamVoiceTurn(
      service,
      grant,
      input,
      t.signal,
      { startedAt: performance.now(), turn: input.turn },
      (line) => frames.push(JSON.parse(line)),
    )
    for (const frame of frames) {
      assert.equal(frame.requestId, input.requestId)
      assert.equal(frame.turn, input.turn)
      assert.ok(!JSON.stringify(frame).includes('未完のモデル応答'))
    }
    if (!handled) assert.equal(frames.length, 0)
    else {
      assert.equal(frames.length, 2)
      assert.equal(frames[0].checking, true)
    }
    return frames[1]
  }
  const question = turn(
    'ねえ、いまこのビバンの中。に定義されている業務、なんか、委託を受けている業務って何があるか、調べてくれる？',
  )
  assert.equal(await run(question, 'invalid'), undefined)
  assert.equal(await run({ ...question, requestId: '-'.repeat(36) }), undefined)
  const a = await run(question)
  assert.match(String(a.answer), /個別の委託は0件.*標準定例の6件/)
  assert.equal(await run(question), undefined)
  assert.equal(calls.length, 0)
  const b = await run(turn('星空会議は何時から？', 2))
  assert.equal(b.error, true)
  assert.equal(b.issue, 'response')
  assert.equal(b.answer, undefined)
  const c = await run({ ...turn('なんで？', 3), previous: { turn: 2, delivery: 'accepted' } })
  assert.match(String(c.answer), /形式/)
  assert.equal(calls.length, 1)
  assert.equal(log.mock.callCount(), 1)
  assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /未完|星空|会議/)
})

test('台帳の参照中に訂正が届いた場合は新しい発話だけを推論に渡す', async (t) => {
  const { calls, service, token } = await fixture(t, approved, reply('火曜日に訂正ですね。'))
  assert.ok(token)
  const corrected = turn('火曜日でした。', 2)
  const [superseded, latest] = await Promise.all([
    service.lookup(token, turn('月曜日です。'), t.signal),
    service.lookup(token, corrected, t.signal),
  ])
  assert.equal(superseded, undefined)
  assert.ok(latest && 'answer' in latest)
  assert.equal(latest.answer, '火曜日に訂正ですね。')
  assert.equal(calls.length, 1)
  assert.equal(JSON.parse(calls[0].input).相談, corrected.query)
})

test('音声またはテキストの組織共有が未承認なら、音声の判断権限を発行しない', async (t) => {
  for (const organization of [{ text: approved.text }, { voice: approved.voice }]) {
    await t.test(Object.keys(organization)[0], async (sub) => {
      const { calls, service, token } = await fixture(sub, organization, reply('不許可'))
      assert.equal(token, undefined)
      assert.equal(await service.lookup(crypto.randomUUID(), turn('相談'), sub.signal), undefined)
      assert.equal(calls.length, 0)
    })
  }
})

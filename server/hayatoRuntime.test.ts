import { limits } from './limits.ts'
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { basename } from 'node:path'
import test, { type TestContext } from 'node:test'
import { agentNameFor } from './agentTypes.ts'
import { createHayato } from './hayatoRuntime.ts'

type Order = Parameters<ReturnType<typeof createHayato>['run']>[1]
type Conversation = Extract<Order, { mode: 'text' | 'voice' }>
const scope = { scope: '全体相談', epoch: 0 }
const job = { scope: '個別業務', epoch: 0 }

// Observe just the processes spawned by this fixture. Never signal a PID
// supplied by the application or assume that an OS process ID is permanent.
async function fixture(t: TestContext) {
  const children: ChildProcess[] = []
  const observe = (event: unknown) => {
    const child = (event as { process: ChildProcess }).process
    child.once('spawn', () => {
      if (basename(child.spawnargs.at(-2) ?? '') === 'liaison.py') children.push(child)
    })
  }
  subscribe('child_process', observe)
  const employeeId = crypto.randomUUID()
  const agent = { name: agentNameFor(employeeId), revision: 2 }
  const epochs = new Map<string, number>()
  const runtime = createHayato(
    async () => ({ employeeId, agent }),
    async (ref) => (epochs.get(ref.scope) ?? 0) === ref.epoch,
  )
  t.after(async () => {
    unsubscribe('child_process', observe)
    await runtime.close()
    for (const child of children) assert.ok(child.exitCode !== null || child.signalCode !== null)
  })
  await Promise.all([runtime.start(), runtime.start()])
  const ready = runtime.status()!
  assert.equal(ready.name, 'Microsoft Agent Framework')
  assert.match(ready.version!, /^\d+\.\d+\.\d+$/)
  assert.equal(ready.employeeId, employeeId)
  assert.deepEqual(ready.agent, agent)
  assert.equal(ready.state, 'ready')
  assert.equal(children.length, 1)
  assert.equal(children[0].spawnargs.at(-1), String(limits.messageBytes))
  assert.match(basename(children[0].spawnfile), /^python[\d.]*(\.exe)?$/i)
  assert.ok(ready.pid && ready.pid !== process.pid && ready.pid === children[0].pid)
  return { runtime, ready, children, epochs }
}

function dialogue(question: string, history: Conversation['history'] = []): Conversation {
  return {
    mode: 'text',
    question,
    history,
    async decide(received, prior) {
      assert.equal(received, question)
      assert.deepEqual(prior, history)
      return []
    },
    async consult() {
      assert.fail('即答で専門相談を呼び出してはならない')
    },
    answer: async () => '回答 ' + question,
  }
}

function blockedConsultation(t: TestContext) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  t.after(release)
  const signals: AbortSignal[] = []
  const answer = t.mock.fn(async () => '検討結果')
  const order: Conversation = {
    ...dialogue('分析をお願い'),
    mode: 'voice',
    decide: async () => ['分析担当'],
    async consult(signal) {
      signals.push(signal)
      await gate
      return [{ 担当: '分析担当', 提案: '専門担当のメモ' }]
    },
    answer,
  }
  const started = () => t.waitFor(() => assert.equal(signals.length, 1), { timeout: 10_000 })
  return { order, signals, answer, release, started }
}

test('同じハヤトがテキスト、通話準備、音声の専門相談、即答、要件整理を一つのセッションで扱う', async (t) => {
  const { runtime, ready, children } = await fixture(t)
  const first = await runtime.run(scope, dialogue('会議メモの整理'), t.signal)
  const data = { context: '会議メモの整理', facts: '業務は準備中' }
  const recall = t.mock.fn(async () => data)
  const call = await runtime.run(scope, { mode: 'connect', recall }, t.signal)
  assert.deepEqual(JSON.parse(call.value), data)
  const consult = t.mock.fn(async () => [{ 担当: '分析担当', 提案: '未確認を分ける' }])
  const spoken = await runtime.run(
    scope,
    {
      ...dialogue('注意点は？', [{ role: 'user', source: 'text', text: '会議メモの整理' }]),
      mode: 'voice',
      decide: async () => ['分析担当'],
      consult,
      answer: async () => '未確認事項を別にします。',
    },
    t.signal,
  )
  assert.equal(spoken.value, '未確認事項を別にします。')
  const reply = await runtime.run(
    scope,
    dialogue('それで進めて', [
      { role: 'user', source: 'voice', text: '注意点は？' },
      { role: 'assistant', source: 'voice', text: spoken.value },
    ]),
    t.signal,
  )
  assert.equal(reply.value, '回答 それで進めて')
  const handoff = await runtime.run(
    scope,
    {
      mode: 'handoff',
      question: '業務の要件',
      extract: async (input) => JSON.stringify({ 受領: input }),
    },
    t.signal,
  )
  assert.deepEqual(JSON.parse(handoff.value), { 受領: '業務の要件' })
  for (const turn of [call, spoken, reply, handoff]) assert.equal(turn.session, first.session)
  assert.equal(consult.mock.callCount(), 1)
  assert.equal(recall.mock.callCount(), 1)
  assert.equal(children.length, 1)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 1, runs: 5 })
})

test('音声の専門相談が応答待ちでも同じ相談と別業務の入力が混線せず先に完了する', async (t) => {
  const { runtime, ready } = await fixture(t)
  const blocked = blockedConsultation(t)
  const waiting = runtime.run(scope, blocked.order, t.signal)
  await blocked.started()
  const deadline = AbortSignal.timeout(10_000)
  const [same, other] = await Promise.all([
    runtime.run(scope, dialogue('A', [{ role: 'user', source: 'voice', text: 'Aだけの発言' }]), deadline),
    runtime.run(job, dialogue('B', [{ role: 'assistant', source: 'text', text: 'Bだけの返事' }]), deadline),
  ])
  assert.equal(same.value, '回答 A')
  assert.equal(other.value, '回答 B')
  assert.notEqual(same.session, other.session)
  assert.deepEqual(runtime.status(), { ...ready, state: 'working', sessions: 2, runs: 3 })
  blocked.release()
  assert.deepEqual(await waiting, { session: same.session, value: '検討結果' })
  assert.equal(blocked.answer.mock.callCount(), 1)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 2, runs: 3 })
})

test('消去は該当世代の相談だけを中断し、遅延結果や古い世代を復元しない', async (t) => {
  const { runtime, ready, epochs } = await fixture(t)
  const old = await runtime.run(scope, dialogue('消去前'), t.signal)
  const keep = await runtime.run(job, dialogue('保持する相談'), t.signal)
  const blocked = blockedConsultation(t)
  const rejected = assert.rejects(runtime.run(scope, blocked.order, t.signal))
  await blocked.started()
  epochs.set(scope.scope, 1)
  await runtime.forget(scope)
  await rejected
  assert.ok(blocked.signals[0].aborted)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 1, runs: 3 })
  blocked.release()
  await assert.rejects(runtime.run(scope, dialogue('期限切れ'), t.signal))
  const current = await runtime.run({ ...scope, epoch: 1 }, dialogue('新しい相談'), t.signal)
  assert.notEqual(current.session, old.session)
  await runtime.forget(scope)
  assert.equal((await runtime.run(job, dialogue('既存業務'), t.signal)).session, keep.session)
  assert.equal(blocked.answer.mock.callCount(), 0)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 2, runs: 5 })
})

test('記憶の指定がない依頼は毎回別の一時セッションで扱い、保存済みの相談を保持する', async (t) => {
  const { runtime, ready } = await fixture(t)
  const saved = await runtime.run(scope, dialogue('保存対象'), t.signal)
  const first = await runtime.run(undefined, dialogue('一時的な相談'), t.signal)
  const second = await runtime.run(undefined, dialogue('続けて別の相談'), t.signal)
  assert.equal(new Set([saved.session, first.session, second.session]).size, 3)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 1, runs: 3 })
  assert.equal((await runtime.run(scope, dialogue('続き'), t.signal)).session, saved.session)
})

test('専用プロセスが予期せず終了したときは再送せず次の依頼で同じ社員を起動する', async (t) => {
  const { runtime, ready, children } = await fixture(t)
  const first = await runtime.run(scope, dialogue('前回'), t.signal)
  const blocked = blockedConsultation(t)
  const rejected = assert.rejects(runtime.run(scope, blocked.order, t.signal))
  await blocked.started()
  assert.equal(children[0].kill('SIGKILL'), true)
  await rejected
  assert.equal(runtime.status()?.state, 'offline')
  assert.equal(runtime.status()?.pid, undefined)
  assert.equal(children.length, 1)
  assert.ok(blocked.signals[0].aborted)
  blocked.release()
  const next = await runtime.run(scope, dialogue('次回'), t.signal)
  assert.notEqual(first.session, next.session)
  const restarted = runtime.status()!
  assert.equal(children.length, 2)
  assert.equal(restarted.pid, children[1].pid)
  assert.equal(restarted.employeeId, ready.employeeId)
  assert.deepEqual(restarted.agent, ready.agent)
  assert.notEqual(restarted.id, ready.id)
  assert.equal(restarted.runs, 1)
  assert.equal(blocked.signals.length, 1)
  assert.equal(blocked.answer.mock.callCount(), 0)
})

test('ツール失敗と通話終了は該当の依頼だけを中止し、次の会話で再実行しない', async (t) => {
  const { runtime, ready } = await fixture(t)
  const first = await runtime.run(scope, dialogue('開始'), t.signal)
  const blocked = blockedConsultation(t)
  const failure = t.mock.fn(async () => {
    throw Error('専門相談の失敗')
  })
  await assert.rejects(
    runtime.run(scope, { ...blocked.order, consult: failure }, t.signal),
    /専門相談の失敗/,
  )
  const call = new AbortController()
  const rejected = assert.rejects(runtime.run(scope, blocked.order, call.signal))
  await blocked.started()
  call.abort()
  await rejected
  blocked.release()
  assert.ok(blocked.signals[0].aborted)
  const final = await runtime.run(scope, dialogue('続き'), t.signal)
  assert.equal(final.session, first.session)
  assert.equal(final.value, '回答 続き')
  assert.equal(blocked.answer.mock.callCount(), 0)
  assert.equal(failure.mock.callCount(), 1)
  assert.deepEqual(runtime.status(), { ...ready, sessions: 1, runs: 4 })
})

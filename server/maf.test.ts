import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { basename } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createAgents } from './agentRuntime.ts'
import { agentNameFor, type AgentView, type TurnInput } from './agentTypes.ts'

function binding(employeeId: string) {
  return { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } }
}

// Observe the real child handles without replacing spawn or reading process arguments.
function observePython(t: TestContext) {
  const children: ChildProcess[] = []
  const observe = (event: unknown) => children.push((event as { process: ChildProcess }).process)
  subscribe('child_process', observe)
  t.after(() => {
    unsubscribe('child_process', observe)
  })
  return (view: AgentView) => {
    const info = view.runtime
    assert.ok(info)
    assert.equal(info.name, 'Microsoft Agent Framework')
    assert.match(info.version, /^\d+\.\d+/)
    assert.ok(info.sessionId.trim())
    assert.ok(Number.isSafeInteger(info.pid) && info.pid > 1 && info.pid !== process.pid)
    const child = children.find((child) => child.pid === info.pid)
    assert.ok(child)
    assert.match(basename(child.spawnfile), /^python[\d.]*(\.exe)?$/i)
    assert.equal(process.kill(info.pid, 0), true)
    return info
  }
}

function assertExited(view: AgentView) {
  assert.equal(view.state, 'released')
  assert.ok(view.runtime)
  const { pid } = view.runtime
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
}

test('並行する社員ごとにPythonとAgentSessionを分離し、待機中の本人だけが前工程の記憶を引き継ぐ', async (t) => {
  const live = observePython(t)
  const team = ['作成', '照合'].map((role) => ({
    role,
    employeeId: crypto.randomUUID(),
    note: crypto.randomUUID(),
    inputs: [] as TurnInput[],
    updates: [] as AgentView[],
  }))
  const runtime = createAgents(t.signal, async (role) =>
    binding(team.find((e) => e.role === role)!.employeeId),
  )
  t.after(() => runtime.close())
  function run(member: (typeof team)[number], last: boolean) {
    return runtime.run<string>({
      role: member.role,
      model: '検証用',
      assignments: 2,
      last,
      task: { 今回の入力: last ? '自分の案を確認' : '案を作成' },
      async update(view) {
        member.updates.push(view)
      },
      async think(input) {
        member.inputs.push(input)
        // Both inference requests must be in flight before either one can finish.
        if (!last) await t.waitFor(() => assert.ok(team.every((e) => e.inputs.length)), { timeout: 30_000 })
        return { action: 'finish', value: last ? '確認済み' : member.note }
      },
    })
  }
  const drafts = await Promise.all(team.map((e) => run(e, false)))
  const waiting = runtime.snapshots()
  assert.equal(waiting.length, 2)
  const sessions = waiting.map(live)
  assert.notEqual(sessions[0].pid, sessions[1].pid)
  assert.notEqual(sessions[0].sessionId, sessions[1].sessionId)
  const results = await Promise.all(team.map((e) => run(e, true)))
  for (const [i, member] of team.entries()) {
    const before = waiting.find((a) => a.role === member.role)!
    const after = runtime.snapshots().find((a) => a.role === member.role)!
    assert.equal(before.state, 'waiting')
    assert.equal(before.employeeId, member.employeeId)
    assert.deepEqual(before.agent, binding(member.employeeId).agent)
    assert.equal(before.id, drafts[i].id)
    assert.equal(drafts[i].value, member.note)
    assert.equal(results[i].id, before.id)
    assert.equal(after.id, before.id)
    assert.equal(after.employeeId, before.employeeId)
    assert.deepEqual(after.runtime, before.runtime)
    assert.deepEqual(
      member.updates.map((view) => view.runtime),
      [before.runtime, before.runtime],
    )
    assert.deepEqual(
      member.inputs.map((input) => input.memory),
      [[], [member.note]],
    )
    assert.ok(!JSON.stringify(member.inputs).includes(team[1 - i].note))
    assert.equal(after.outcome, 'completed')
    assertExited(after)
  }
})

test('中断で待機中のPythonも終了し、次の実行は同じ社員IDで新規セッションを開く', async (t) => {
  const live = observePython(t)
  const employeeId = crypto.randomUUID()
  const resolve = async () => binding(employeeId)
  const owner = new AbortController()
  const first = createAgents(owner.signal, resolve)
  t.after(() => first.close())
  const order = { role: '作成', model: '検証用', task: { 今回の入力: '会議メモ' }, assignments: 2 }
  await first.run({
    ...order,
    last: false,
    think: async () => ({ action: 'finish', value: '前回だけの案' }),
  })
  const [previous] = first.snapshots()
  const original = live(previous)
  owner.abort()
  await first.close()
  const [cancelled] = first.snapshots()
  assert.equal(cancelled.outcome, 'cancelled')
  assert.deepEqual(cancelled.runtime, original)
  assertExited(cancelled)

  const second = createAgents(t.signal, resolve)
  t.after(() => second.close())
  const inputs: TurnInput[] = []
  await second.run({
    ...order,
    last: false,
    async think(input) {
      inputs.push(input)
      return { action: 'finish', value: '新しい案' }
    },
  })
  const [current] = second.snapshots()
  const fresh = live(current)
  assert.equal(previous.employeeId, employeeId)
  assert.equal(current.employeeId, employeeId)
  assert.notEqual(current.id, previous.id)
  assert.notEqual(fresh.sessionId, original.sessionId)
  assert.deepEqual(
    inputs.map((i) => i.memory),
    [[]],
  )
  assert.doesNotMatch(JSON.stringify(inputs), /前回だけの案/)
  await assert.rejects(
    second.run({
      ...order,
      async think() {
        throw Error('推論先が応答しない')
      },
    }),
  )
  const [failed] = second.snapshots()
  assert.equal(failed.outcome, 'failed')
  assert.deepEqual(failed.runtime, fresh)
  assertExited(failed)
})

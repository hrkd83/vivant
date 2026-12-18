import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { AgentView } from './agentTypes.ts'
import { openLedger } from './ledger.ts'
import { apply, initial, Invalid, recover } from './platform.ts'
import type { Session } from './schema.ts'

const model = {
  id: 'writer',
  name: 'テスト',
  protocol: 'LLM',
  url: 'https://model.invalid/chat',
  model: 'test',
}
const steps = [
  { role: '原文保全', instruction: '原文を整える' },
  { role: '作成', instruction: '仮の一覧を作る' },
  { role: '独立照合', instruction: '原文と照合し、指摘だけ返す' },
  { role: '作成', instruction: '指摘を受けて一覧を修正する' },
]
const answers = ['保全結果-001', '初稿-002', '指摘-003', '修正稿-004']

// Start after the board decision, before any worker has run.
// Mock only the HTTP boundary, so the real runtime and ledger remain in use.
async function fixture(
  t: TestContext,
  replies: (string | null)[],
  stop?: { at: number; owner: AbortController },
) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model]) })
  const target = crypto.randomUUID()
  const employees = await db.directory.list()
  const opened = await db.change('init', 0, () => {
    const entry = initial()
    entry.state.narrative = fixtureNarrative
    entry.state.assignments.push(
      approvedFixture(
        {
          id: target,
          brief: '会議の整理',
          outcome: '決定事項の一覧',
          rules: '最終確認は人が行う',
          sources: [{ name: '会議メモ', scope: '本文のみ', route: 'manual', endpoint: '', operation: '' }],
          model: model.id,
          approved: false,
          steps,
          discussion: [],
          results: [],
        },
        employees,
      ),
    )
    return entry
  })
  const calls: { active: NonNullable<Session['active']>; input: string; signal: RequestInit['signal'] }[] =
    []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, model.url)
    const active = (await db.read())!.state.active
    assert.ok(active)
    const input = JSON.parse(String(init.body)).messages[1].content
    calls.push({ active, input, signal: init.signal })
    if (stop && stop.at === calls.length) stop.owner.abort()
    const content = JSON.parse(input).品質確認
      ? JSON.stringify({ status: 'pass', reason: '原資料と一致' })
      : replies.shift()
    if (content === null) return new Response('非公開のエラー本文', { status: 503 })
    assert.ok(content)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })
  })
  const run = (text: string, seq = opened.seq, id = crypto.randomUUID()) =>
    apply(db, { action: 'run', target, text }, id, seq, true, undefined, stop?.owner.signal)
  return { db, calls, run, target, opened }
}

function released(agents: AgentView[] | undefined): asserts agents is AgentView[] {
  assert.ok(agents, '生成・回収された担当が記録されていない')
  assert.equal(agents.length, 3)
  assert.equal(new Set(agents.map((a) => a.id)).size, 3)
  assert.deepEqual(new Set(agents.map((a) => a.role)), new Set(steps.map((s) => s.role)))
  for (const agent of agents) {
    assert.equal(agent.state, 'released')
    assert.ok(agent.endedAt && Date.parse(agent.endedAt) >= Date.parse(agent.startedAt))
    assert.ok(agent.turns <= agent.limit)
  }
}

test('同一職務の再登場では待機中の担当とその成果を再利用し、他の担当には直前の成果だけを渡す', async (t) => {
  const next = ['保全結果-101', '初稿-102', '指摘-103', '修正稿-104']
  const { calls, run } = await fixture(t, [...answers, ...next])
  const completed = await run('会議メモ')
  assert.equal(completed.state.active, undefined)
  const callsPerRun = steps.length + 2
  assert.equal(calls.length, callsPerRun)
  const result = completed.state.assignments[0].results[0]
  assert.deepEqual(
    result.steps.map((s) => s.output),
    answers,
  )
  const agents = result.agents
  released(agents)
  for (const agent of agents) {
    assert.equal(agent.outcome, 'completed')
    assert.equal(agent.turns, steps.filter((s) => s.role === agent.role).length)
  }
  assert.doesNotMatch(JSON.stringify(agents), /保全結果-001|初稿-002|指摘-003|修正稿-004/)
  result.steps.forEach((step, i) => {
    assert.equal(step.id, agents.find((a) => a.role === step.role)!.id)
    const { active, input } = calls[i]
    assert.equal(active.agent, step.id)
    assert.equal(active.step, i)
    assert.equal(active.role, step.role)
    const payload = JSON.parse(input)
    assert.equal(payload.前工程, answers[i - 1] ?? '')
    assert.deepEqual(payload.memory, i === 3 ? [answers[1]] : [])
  })
  const checking = calls[2].active.agents
  assert.ok(checking)
  assert.equal(checking.find((a) => a.role === '作成')?.state, 'waiting')
  assert.equal(checking.find((a) => a.role === '原文保全')?.state, 'released')
  assert.doesNotMatch(calls[2].input, /保全結果-001/)
  assert.doesNotMatch(calls[3].input, /保全結果-001/)

  const rerun = await run('次の会議メモ', completed.seq)
  const [fresh, previous] = rerun.state.assignments[0].results
  assert.deepEqual(previous, result)
  released(fresh.agents)
  assert.ok(fresh.agents.every((a) => !agents.some((before) => before.id === a.id)))
  assert.equal(calls.length, 2 * callsPerRun)
  for (const call of calls.slice(callsPerRun))
    assert.doesNotMatch(call.input, /保全結果-001|初稿-002|指摘-003|修正稿-004/)
  assert.deepEqual(JSON.parse(calls[callsPerRun + steps.length - 1].input).memory, [next[1]])
})

test('照合中の外部障害で待機中の担当も回収する。重複送信は再実行せず次の実行に記憶を引き継がない', async (t) => {
  const { db, calls, run, target, opened } = await fixture(t, [
    '旧保全-101',
    '旧初稿-102',
    null,
    ...answers,
  ])
  const id = crypto.randomUUID()
  await assert.rejects(run('失敗時の入力-100', opened.seq, id), Invalid)
  const failed = (await db.read())!
  assert.equal(failed.state.active, undefined)
  assert.deepEqual(failed.state.assignments[0].results, [])
  assert.equal(failed.state.lastAgents?.target, target)
  const agents = failed.state.lastAgents!.agents
  released(agents)
  assert.equal(agents.find((a) => a.role === '原文保全')?.outcome, 'completed')
  assert.equal(agents.find((a) => a.role === '独立照合')?.outcome, 'failed')
  assert.match(agents.find((a) => a.role === '独立照合')?.issue ?? '', /HTTP 503/)
  assert.equal(agents.find((a) => a.role === '作成')?.outcome, 'cancelled')
  const secrets = /失敗時の入力-100|旧保全-101|旧初稿-102|非公開のエラー本文/
  assert.doesNotMatch(JSON.stringify(failed), secrets)
  assert.deepEqual(await run('失敗時の入力-100', opened.seq, id), failed)
  assert.equal(calls.length, 3)
  const done = await run('新たな会議', failed.seq)
  assert.equal(done.state.lastAgents, undefined)
  assert.equal(calls.length, 3 + steps.length + 2)
  for (const call of calls.slice(3)) assert.doesNotMatch(call.input, secrets)
  const fresh = done.state.assignments[0].results[0]
  released(fresh.agents)
  assert.ok(fresh.agents.every((a) => !agents.some((previous) => previous.id === a.id)))
  assert.deepEqual(
    fresh.steps.map((s) => s.output),
    answers,
  )
})

test('実行元の中断を処理中のモデルに伝え、待機担当も終了して以後の工程に進まない', async (t) => {
  const owner = new AbortController()
  const { db, calls, run } = await fixture(t, [...answers], { at: 3, owner })
  await assert.rejects(run('中断する会議'), Invalid)
  const { state } = (await db.read())!
  assert.equal(calls.length, 3)
  assert.equal(calls[2].signal?.aborted, true)
  assert.equal(state.active, undefined)
  assert.deepEqual(state.assignments[0].results, [])
  const agents = state.lastAgents?.agents
  released(agents)
  assert.equal(agents.find((a) => a.role === '原文保全')?.outcome, 'completed')
  assert.equal(agents.find((a) => a.role === '作成')?.outcome, 'cancelled')
  assert.equal(agents.find((a) => a.role === '独立照合')?.outcome, 'cancelled')
})

test('再起動時は完了済みの担当を保持し、実行中と待機中の担当だけを中断済みとして回収する', () => {
  const since = '2026-01-02T12:00:00Z'
  const agent: AgentView = {
    id: 'a',
    role: '原文保全',
    model: model.name,
    state: 'working',
    startedAt: since,
    turns: 1,
    limit: 4,
    tools: [],
  }
  const agents: AgentView[] = [
    { ...agent, state: 'released', outcome: 'completed', endedAt: since },
    { ...agent, id: 'b', role: '作成', state: 'waiting' },
    { ...agent, id: 'c', role: '独立照合' },
  ]
  const finished = structuredClone(agents[0])
  const record = recover({
    ...initial().state,
    active: {
      id: 'run',
      target: 'job',
      action: 'run',
      role: '独立照合',
      agent: 'c',
      step: 2,
      since,
      agents,
    },
  })
  assert.equal(record.state.active, undefined)
  assert.equal(record.state.lastAgents?.target, 'job')
  const final = record.state.lastAgents!.agents
  released(final)
  assert.deepEqual(
    final.find((a) => a.id === 'a'),
    finished,
  )
  assert.equal(final.find((a) => a.id === 'b')?.outcome, 'interrupted')
  assert.equal(final.find((a) => a.id === 'c')?.outcome, 'interrupted')
})

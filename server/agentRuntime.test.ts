import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createAgents, type Think } from './agentRuntime.ts'
import { agentNameFor, type AgentView, type TurnAction, type TurnInput } from './agentTypes.ts'

// Exercise the real SDK process. Only the host's inference callback is scripted.
function fixture(t: TestContext) {
  const owner = new AbortController()
  const runtime = createAgents(owner.signal)
  t.after(() => runtime.close())
  const inputs: TurnInput[] = []
  const updates: AgentView[] = []
  const order = {
    role: '検証担当',
    model: '検証モデル',
    task: { 今回の入力: '受付番号 Ａ１２３ は公開済み', 前工程: '受付番号 A123 の初稿' },
    requireDraft: true,
    async update(view: AgentView) {
      updates.push(view)
    },
  }
  function run(...actions: TurnAction[]) {
    const think: Think = async (input) => {
      inputs.push(input)
      const next = actions.shift()
      if (!next) throw Error('unexpected turn')
      return next
    }
    return runtime.run({ ...order, think })
  }
  return { owner, runtime, order, inputs, updates, run }
}

const search = { action: 'search', query: 'a123' } as const
const inspect = { action: 'inspect', query: '受付番号' } as const
const propose = { action: 'propose', value: '初回の確認案' } as const
const revise = { action: 'revise', issue: '原文の根拠を補う' } as const
const accept = { action: 'accept' } as const
const finish = { action: 'finish', value: '根拠を加えた確認結果' } as const

test('検索と前工程の照合が別の情報を返し、最終ターンで自分の案を検証して採用できる', async (t) => {
  const { runtime, run, inputs, updates } = fixture(t)
  const result = await run(search, inspect, propose, accept)
  assert.equal(result.value, propose.value)
  assert.deepEqual(
    inputs.map((i) => [i.turn, i.remaining]),
    [
      [1, 3],
      [2, 2],
      [3, 1],
      [4, 0],
    ],
  )
  assert.deepEqual(inputs[0].tools, ['search', 'inspect'])
  assert.deepEqual(inputs[0].observations, [])
  assert.match(inputs[1].observations[0], /公開済み/)
  assert.doesNotMatch(inputs[1].observations[0], /初稿/)
  assert.match(inputs[2].observations[1], /初稿/)
  assert.doesNotMatch(inputs[2].observations[1], /公開済み/)
  assert.deepEqual(inputs[2].tools, [])
  assert.deepEqual(inputs[3].tools, [])
  assert.equal(inputs[3].draft, propose.value)
  assert.deepEqual(
    updates.map((a) => a.state),
    ['working', 'working', 'working', 'checking'],
  )
  const [agent] = runtime.snapshots()
  assert.equal(agent.id, result.id)
  assert.equal(agent.state, 'released')
  assert.equal(agent.outcome, 'completed')
  assert.equal(agent.turns, agent.limit)
  assert.ok(agent.tools.includes('search') && agent.tools.includes('inspect'))
  assert.doesNotMatch(JSON.stringify(agent), /初回の確認案|受付番号|公開済み|初稿/)
})

test('修正理由を一度だけ手元の案へ戻し、修正版を提出する', async (t) => {
  const { run, inputs, runtime } = fixture(t)
  const result = await run(propose, revise, finish)
  assert.equal(result.value, finish.value)
  assert.equal(inputs[2].draft, propose.value)
  assert.deepEqual(inputs[2].observations, [revise.issue])
  assert.deepEqual(
    inputs.map((i) => i.revised),
    [false, false, true],
  )
  assert.equal(runtime.snapshots()[0].outcome, 'completed')
})

test('待機中でも実行元の中断で回収し、終了済みの実行には担当を追加しない', async (t) => {
  const { runtime, owner, order } = fixture(t)
  const think: Think = async ({ turn }) => (turn === 1 ? propose : accept)
  await runtime.run({ ...order, last: false, think })
  assert.equal(runtime.snapshots()[0].state, 'waiting')
  owner.abort()
  await t.waitFor(() => assert.equal(runtime.snapshots()[0].state, 'released'))
  assert.equal(runtime.snapshots()[0].outcome, 'cancelled')
  await assert.rejects(runtime.run({ ...order, role: '次の担当', think }))
  const other = fixture(t)
  await other.runtime.close()
  await assert.rejects(other.run(propose, accept))
  assert.deepEqual(other.runtime.snapshots(), [])
})

test('同じ担当の次の工程だけで事前指定したモデルへ切り替え、別の指定では始めない', async (t) => {
  const { runtime, order } = fixture(t)
  const think: Think = async ({ turn }) => (turn === 1 ? propose : accept)
  const first = await runtime.run({ ...order, assignments: 2, last: false, nextModel: '次のモデル', think })
  const before = runtime.snapshots()[0]
  assert.equal(before.model, order.model)
  await assert.rejects(runtime.run({ ...order, think }), /担当が利用できません/)
  const next = await runtime.run({ ...order, model: '次のモデル', think })
  const after = runtime.snapshots()[0]
  assert.equal(next.id, first.id)
  assert.equal(after.model, '次のモデル')
  assert.equal(after.runtime?.sessionId, before.runtime?.sessionId)
  assert.equal(after.state, 'released')
})

test('検証中に社員が交代した場合は後任へ案を渡さず、次のモデル呼び出し前に止める', async (t) => {
  const { owner, order } = fixture(t)
  let employee = crypto.randomUUID()
  const original = employee
  const runtime = createAgents(owner.signal, async () => ({
    employeeId: employee,
    agent: { name: agentNameFor(employee), revision: 1 },
  }))
  t.after(() => runtime.close())
  let requests = 0
  await assert.rejects(
    runtime.run({
      ...order,
      async think() {
        requests++
        employee = crypto.randomUUID()
        return propose
      },
    }),
  )
  assert.equal(requests, 1)
  assert.equal(runtime.snapshots()[0].employeeId, original)
  assert.equal(runtime.snapshots()[0].outcome, 'failed')
})

const rejected: [string, TurnAction[]][] = [
  ['検証必須の担当が初稿を省略して終了', [finish]],
  ['未作成の案を採用', [accept]],
  ['同じ工程で二度目の修正要求', [propose, revise, revise]],
  ['検証のための残りターンを使い切る検索', [search, inspect, search]],
  ['最終ターンで追加検討を要求', [search, inspect, propose, revise]],
  ['許可されていない外部操作', [{ action: 'send', value: '未許可' } as unknown as TurnAction]],
]
for (const [reason, actions] of rejected) {
  test('ワーカーが拒否して回収する　' + reason, async (t) => {
    const { run, inputs, runtime } = fixture(t)
    await assert.rejects(run(...actions))
    assert.equal(inputs.length, actions.length)
    const [agent] = runtime.snapshots()
    assert.equal(agent.turns, inputs.length)
    assert.equal(agent.state, 'released')
    assert.equal(agent.outcome, 'failed')
    assert.ok(agent.endedAt)
  })
}

test('前工程・作業記憶がないときは、列挙されない照合ツールを直接指定しても使えない', async (t) => {
  const { runtime, order } = fixture(t)
  const offered: TurnInput['tools'][] = []
  await assert.rejects(
    runtime.run({
      ...order,
      task: { 今回の入力: '原資料のみ' },
      think: async (input) => {
        offered.push(input.tools)
        return inspect
      },
    }),
  )
  assert.deepEqual(offered, [['search']])
  const [agent] = runtime.snapshots()
  assert.equal(agent.outcome, 'failed')
  assert.deepEqual(agent.tools, [])
})

function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('検証中の中断で推論を止め、後から届いた完了通知では担当も成果も復活させない', async (t) => {
  const { runtime, order, owner } = fixture(t)
  const entered = gate<AbortSignal>()
  const late = gate<TurnAction>()
  const pending = runtime.run({
    ...order,
    think: async (input, signal) => {
      if (input.turn === 1) return propose
      entered.resolve(signal)
      return late.promise
    },
  })
  const signal = await Promise.race([
    entered.promise,
    pending.then(() => {
      throw Error('unexpected completion')
    }),
  ])
  owner.abort()
  await assert.rejects(pending)
  assert.equal(signal.aborted, true)
  const cancelled = runtime.snapshots()
  assert.equal(cancelled[0].state, 'released')
  assert.equal(cancelled[0].outcome, 'cancelled')
  late.resolve(accept)
  await new Promise((resolve) => setImmediate(resolve))
  await runtime.close()
  assert.deepEqual(runtime.snapshots(), cancelled)
})

test('同じ社員でも実行途中に定義の版が変われば照合と成果の確定を停止する', async (t) => {
  const { owner, order } = fixture(t)
  const employeeId = crypto.randomUUID()
  const binding = { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } }
  for (const changeAt of ['draft', 'finish']) {
    binding.agent.revision = 1
    const runtime = createAgents(owner.signal, async () => binding)
    t.after(() => runtime.close())
    let requests = 0
    await assert.rejects(
      runtime.run({
        ...order,
        async think({ turn }) {
          requests++
          if (turn === 2 || changeAt === 'draft') binding.agent.revision++
          return turn === 1 ? propose : accept
        },
      }),
    )
    assert.equal(requests, changeAt === 'draft' ? 1 : 2)
    const [snapshot] = runtime.snapshots()
    assert.equal(snapshot.agent?.revision, 1)
    assert.equal(snapshot.outcome, 'failed')
  }
})

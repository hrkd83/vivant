import assert from 'node:assert/strict'
import { once } from 'node:events'
import test, { type TestContext } from 'node:test'
import { WebSocketServer } from 'ws'
import { spawnAgent } from './agentProcess.ts'
import { createAgents, resolveHostedEmployee } from './agentRuntime.ts'
import { agentNameFor, type ResolveEmployee } from './agentTypes.ts'
import type { SpecialistRuntime } from './hostedHayato.ts'
import type { SessionManager } from './hostedSessions.ts'

function azure(t: TestContext) {
  const runtime = process.env.VIVANT_RUNTIME
  process.env.VIVANT_RUNTIME = 'azure'
  t.after(() => {
    if (runtime === undefined) delete process.env.VIVANT_RUNTIME
    else process.env.VIVANT_RUNTIME = runtime
  })
}

function seat(revision = 1) {
  const employeeId = crypto.randomUUID()
  return { employeeId, agent: { name: agentNameFor(employeeId), revision } }
}

const unused: SessionManager = {
  async recover() {},
  async close() {},
  async use() {
    assert.fail('未照合の配備先には接続しない')
  },
}

test('Azure で未登録の担当や別業務の同名職務をローカル実行しない', async (t) => {
  azure(t)
  const binding = seat()
  const role = '分析担当'
  const worker = { kind: 'worker', scope: 'job-1', role } as const
  const remote = { binding, manager: unused, version: '1', worker }
  const workers = new Map<string, SpecialistRuntime>()
  const resolve = Object.assign(async () => binding, {
    worker,
    workers,
    specialists: new Map([[role, { binding: seat(), manager: unused, version: '2' }]]),
  })
  const runtime = createAgents(t.signal, resolve)
  t.after(() => runtime.close())
  await assert.rejects(
    runtime.run({ role, task: {}, model: 'test', think: async () => assert.fail() }),
    /Entra Agent ID/,
  )
  assert.deepEqual(runtime.snapshots(), [])
  assert.throws(() => resolveHostedEmployee(undefined, role), /Entra Agent ID/)
  for (const script of ['runtime.py', 'liaison.py'] as const)
    assert.throws(() => spawnAgent(script), /Hosted Agent/)
  workers.set(binding.employeeId, remote)
  assert.equal(resolveHostedEmployee(resolve, role, binding), remote)
  assert.throws(() => resolveHostedEmployee(resolve, '別職務', binding))
  for (const wrong of [
    { ...remote, binding: undefined },
    { ...remote, binding: seat() },
    { ...remote, binding: { ...binding, agent: { ...binding.agent, revision: 2 } } },
    { ...remote, worker: { ...worker, scope: 'job-2' } },
    { ...remote, worker: undefined },
  ]) {
    workers.set(binding.employeeId, wrong)
    assert.throws(() => resolveHostedEmployee(resolve, role, binding))
  }
})

test('隔離試行は試行専任の固定職務・版を照合し、本部や本番の社員へ振り替えない', (t) => {
  azure(t)
  const binding = seat()
  const posting = { kind: 'trial', scope: 'trial', role: 'trial-9999' } as const
  const remote = { binding, manager: unused, version: '2', worker: posting }
  const workers = new Map<string, SpecialistRuntime>([[binding.employeeId, remote]])
  const role = '企画'
  const resolve: ResolveEmployee = Object.assign(async () => binding, {
    workers,
    worker: { ...posting, roleFor: (name: string) => (name === role ? posting.role : 'trial-2') },
  })
  assert.equal(resolveHostedEmployee(resolve, role, binding), remote)
  assert.throws(() => resolveHostedEmployee(resolve, '制作', binding))
  const hq = Object.assign(async () => binding, { specialists: new Map([[role, remote]]) })
  assert.throws(() => resolveHostedEmployee(hq, role, binding))
  const work = { kind: 'worker', scope: 'job-1', role } as const
  workers.set(binding.employeeId, { ...remote, worker: work })
  assert.throws(() => resolveHostedEmployee(resolve, role, binding))
  workers.set(binding.employeeId, remote)
  assert.throws(() =>
    resolveHostedEmployee(
      Object.assign(async () => binding, { workers, worker: work }),
      role,
      binding,
    ),
  )
  const changed = { ...binding, agent: { ...binding.agent, revision: 2 } }
  workers.set(binding.employeeId, { ...remote, binding: changed })
  assert.throws(() => resolveHostedEmployee(resolve, role, changed))
})

test(
  'Hosted の同一担当が複数工程を同じセッションで処理し、途中の再接続で推論を重複させない',
  { timeout: 8000 },
  async (t) => {
    azure(t)
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    t.after(() => {
      for (const ws of server.clients) ws.terminate()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const session = crypto.randomUUID()
    const binding = seat()
    const role = '請求書の照合'
    const worker = { scope: 'job-1', role, kind: 'worker' } as const
    let uses = 0,
      stops = 0,
      calls = 0,
      connections = 0
    const manager: SessionManager = {
      ...unused,
      async use(signal, invoke) {
        uses++
        try {
          return await invoke({ session, lifetime: signal, url: 'ws://127.0.0.1:' + address.port })
        } finally {
          stops++
        }
      },
    }
    const remote = { worker, binding, manager, version: '7' }
    const resolve = Object.assign(async () => binding, {
      worker,
      workers: new Map([[binding.employeeId, remote]]),
    })
    const runtime = createAgents(t.signal, resolve)
    t.after(() => runtime.close())
    const intermediate = { type: 'step_result', seq: 3, tools: ['validate'], value: '一次確認' }
    server.on('connection', (ws) => {
      const index = ++connections
      ws.on('message', (data) => {
        const packet = JSON.parse(data.toString())
        if (packet.type === 'release') return
        if (packet.type === 'init') {
          assert.equal(packet.session, session)
          assert.equal(packet.id, binding.employeeId)
          assert.equal(packet.version, '7')
          assert.deepEqual(packet.worker, worker)
          if (index === 2) {
            assert.equal(packet.seen, 3)
            return ws.send(JSON.stringify(intermediate))
          }
          return ws.send(
            JSON.stringify({
              type: 'ready',
              seq: 1,
              pid: 1,
              version: '1.0.0',
              sessionId: session,
              agentId: binding.employeeId,
              agent: binding.agent,
            }),
          )
        }
        if (packet.type === 'task') {
          assert.equal(packet.seq, index === 1 ? 1 : 3)
          assert.equal(packet.more, index === 1 ? true : undefined)
          return ws.send(
            JSON.stringify({
              type: 'turn',
              seq: packet.seq + 1,
              ticket: index,
              tools: [],
              input: {
                turn: 1,
                remaining: 3,
                tools: [],
                observations: [],
                memory: index === 1 ? [] : ['一次確認'],
              },
            }),
          )
        }
        assert.equal(packet.type, 'action')
        assert.equal(packet.ticket, index)
        if (index === 1) {
          ws.send(JSON.stringify(intermediate))
          ws.close(1001)
        } else ws.send(JSON.stringify({ type: 'result', seq: 5, tools: ['validate'], value: '照合済み' }))
      })
    })
    const first = await runtime.run({
      role,
      task: {},
      model: 'test',
      last: false,
      assignments: 2,
      async think() {
        calls++
        return { action: 'finish', value: '一次確認' }
      },
    })
    assert.equal(first.value, '一次確認')
    assert.equal(runtime.snapshots()[0].state, 'waiting')
    assert.equal(stops, 0)
    const second = await runtime.run({
      role,
      task: {},
      model: 'test',
      async think(input) {
        calls++
        assert.deepEqual(input.memory, ['一次確認'])
        return { action: 'finish', value: '照合済み' }
      },
    })
    assert.equal(first.id, second.id)
    assert.equal(second.value, '照合済み')
    const [view] = runtime.snapshots()
    assert.equal(view.runtime?.sessionId, session)
    assert.equal(view.runtime?.hostedVersion, '7')
    assert.equal(view.outcome, 'completed')
    assert.deepEqual([uses, stops, calls, connections], [1, 1, 2, 2])
  },
)

test(
  'Hosted の起動中や推論中に配備が変わると、古い接続に依頼や回答を送らない',
  { timeout: 8000 },
  async (t) => {
    azure(t)
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    t.after(() => {
      for (const ws of server.clients) ws.terminate()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    for (const change of ['startup', 'inference']) {
      const session = crypto.randomUUID()
      const binding = seat()
      const role = '見積書の作成'
      const posting = { kind: 'worker', scope: 'job-1', role } as const
      const sessionPool: SessionManager = {
        ...unused,
        async use(signal, invoke) {
          return invoke({ session, lifetime: signal, url: 'ws://127.0.0.1:' + address.port })
        },
      }
      const remote = { worker: posting, binding, manager: sessionPool, version: '1' }
      const registry = new Map([[binding.employeeId, remote]])
      const runtime = createAgents(
        t.signal,
        Object.assign(async () => binding, {
          worker: posting,
          workers: registry,
        }),
      )
      t.after(() => runtime.close())
      const sent: string[] = []
      server.once('connection', (ws) => {
        ws.on('message', (data) => {
          const packet = JSON.parse(data.toString())
          sent.push(packet.type)
          if (packet.type === 'init') {
            if (change === 'startup') registry.clear()
            ws.send(
              JSON.stringify({
                type: 'ready',
                seq: 1,
                pid: 1,
                version: '1.0.0',
                sessionId: session,
                agentId: binding.employeeId,
                agent: binding.agent,
              }),
            )
          } else if (packet.type === 'task') {
            ws.send(
              JSON.stringify({
                type: 'turn',
                seq: 2,
                ticket: 1,
                tools: [],
                input: { turn: 1, remaining: 3, tools: [], observations: [], memory: [] },
              }),
            )
          }
        })
      })
      await assert.rejects(
        runtime.run({
          role,
          task: {},
          model: 'test',
          async think() {
            registry.clear()
            return { action: 'finish', value: '回答' }
          },
        }),
      )
      await t.waitFor(() => assert.equal(sent.at(-1), 'release'))
      assert.deepEqual(sent, change === 'startup' ? ['init', 'release'] : ['init', 'task', 'release'])
    }
  },
)

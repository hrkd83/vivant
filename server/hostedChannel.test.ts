import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { WebSocketServer, WebSocket } from 'ws'
import { createHostedHayato } from './hostedHayato.ts'
import { createAgents } from './agentRuntime.ts'
import { agentNameFor } from './agentTypes.ts'
import type { SessionManager } from './hostedSessions.ts'

// Run after installing agents[hosted] in agents/.tools/hosted. The real SDK
// worker has no Azure credentials and the proxy only binds to loopback.
const python = fileURLToPath(
  new URL(
    process.platform === 'win32'
      ? '../agents/.tools/hosted/Scripts/python.exe'
      : '../agents/.tools/hosted/bin/python',
    import.meta.url,
  ),
)
const localOnly = { skip: !existsSync(python) && 'requires agents[hosted]', timeout: 30_000 }

async function worker(t: TestContext, env: NodeJS.ProcessEnv = { VIVANT_HOSTED_LOCAL: '1' }) {
  const child = spawn(
    python,
    [
      '-I',
      '-B',
      '-u',
      '-c',
      `
import socket, sys
sys.path.insert(0, ".")
import hosted
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
print(port)
hosted.app.run(host="127.0.0.1", port=port)
`,
    ],
    { cwd: new URL('../agents', import.meta.url), env },
  )
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'close')
      child.kill()
      await exit
    }
  })
  const [data] = await Promise.race([
    once(child.stdout, 'data', { signal: t.signal }),
    once(child, 'exit').then(() => {
      throw Error('SDKのローカル起動に失敗しました。')
    }),
  ])
  const port = Number(data.toString().trim())
  assert.ok(Number.isInteger(port) && port > 0)
  const host = '127.0.0.1:' + port
  await t.waitFor(
    async () => {
      const response = await fetch('http://' + host + '/readiness', { signal: t.signal })
      await response.body?.cancel()
      assert.ok(response.ok)
    },
    { timeout: 5000 },
  )
  return 'ws://' + host + '/invocations_ws'
}

async function proxy(t: TestContext, upstream: string) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  t.after(() => {
    for (const client of server.clients) client.terminate()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const session = crypto.randomUUID()
  const query = '?agent_session_id=' + session
  const bindings: string[] = [],
    seen: number[] = []
  let resume!: () => void
  const resumed = new Promise<void>((resolve) => {
    resume = resolve
  })
  let connections = 0,
    stops = 0,
    calls = 0,
    refreshes = 0
  server.on('connection', (front, req) => {
    const n = ++connections
    assert.equal(req.headers.authorization, 'Bearer ticket-' + n)
    assert.equal(req.url, '/' + query)
    const back = new WebSocket(upstream + query)
    const open = once(back, 'open')
    front.on('close', () => {
      if (back.readyState === WebSocket.OPEN) back.close(1001)
    })
    back.on('close', (code) => {
      if (front.readyState === WebSocket.OPEN) front.close(code === 1006 ? 1001 : code)
    })
    function drop() {
      back.close(1001)
      front.close(1001)
    }
    front.on('message', async (data) => {
      const packet = JSON.parse(data.toString())
      if (packet.generation) {
        bindings.push(packet.resume)
        seen.push(packet.seen)
        assert.equal(packet.generation, n)
        assert.equal(packet.session, session)
      }
      await open
      // Lose the reply after its API callback completed but before delivery.
      if (n === 2 && packet.seq === 2) return drop()
      back.send(data.toString())
    })
    back.on('message', (data) => {
      const packet = JSON.parse(data.toString())
      // Lose a new turn, then the final result, after Python committed each.
      if ((n === 3 && packet.seq === 3) || (n === 4 && packet.type === 'result')) return drop()
      front.send(data.toString())
      if (n === 1 && packet.seq === 2) drop()
      if (n === 2 && packet.seq === 2) resume()
    })
  })
  const manager: SessionManager = {
    async recover() {},
    async close() {},
    async use(signal, invoke) {
      calls++
      try {
        return await invoke({
          session,
          lifetime: signal,
          url: 'ws://127.0.0.1:' + address.port + '/' + query,
          bearer: 'ticket-1',
          refresh: async () => 'ticket-' + (++refreshes + 1),
        })
      } finally {
        stops++
      }
    },
  }
  return {
    manager,
    resumed,
    session,
    check() {
      assert.equal(calls, 1)
      assert.equal(stops, 1)
      assert.equal(refreshes, 4)
      assert.equal(connections, 5)
      assert.equal(new Set(bindings).size, 1)
      assert.deepEqual(seen, [0, 2, 2, 2, 4])
    },
  }
}

test(
  '本部の実際のSDKセッションを維持し、通話判断中・応答喪失・成果物受領前の切断を越えて一度だけ処理する',
  localOnly,
  async (t) => {
    const upstream = await worker(t)
    const id = crypto.randomUUID()
    const binding = { employeeId: id, agent: { name: agentNameFor(id), revision: 1 } }
    const lead = await proxy(t, upstream)
    const hayato = createHostedHayato(
      { manager: lead.manager, version: 'local' },
      async () => binding,
      async () => true,
    )
    t.after(hayato.close)
    const steps: string[] = []
    const result = await hayato.run(
      undefined,
      {
        mode: 'voice',
        question: '検討',
        history: [],
        async decide(_question, _history, signal) {
          steps.push('decide')
          await lead.resumed
          signal.throwIfAborted()
          return ['分析担当']
        },
        async consult() {
          steps.push('consult')
          return ['検討済み']
        },
        async answer() {
          steps.push('answer')
          return '完了'
        },
      },
      t.signal,
    )
    assert.deepEqual(result, { session: lead.session, value: '完了' })
    assert.deepEqual(steps, ['decide', 'consult', 'answer'])
    assert.equal(hayato.status()?.runs, 1)
    lead.check()

    const team = await proxy(t, upstream)
    const role = '分析担当'
    const resolver = Object.assign(async () => binding, {
      specialists: new Map([[role, { manager: team.manager, version: 'local' }]]),
    })
    const agents = createAgents(t.signal, resolver)
    t.after(async () => agents.close())
    const turns: number[] = []
    const specialist = await agents.run<string>({
      role,
      task: { 要件: '確認' },
      model: 'test',
      requireDraft: true,
      async think({ turn }, signal) {
        turns.push(turn)
        await team.resumed
        signal.throwIfAborted()
        if (turn === 1) return { action: 'search', query: '確認' }
        if (turn === 2) return { action: 'propose', value: '実施' }
        return { action: 'accept' }
      },
    })
    assert.equal(specialist.value, '実施')
    assert.deepEqual(turns, [1, 2, 3])
    assert.deepEqual(agents.snapshots()[0].tools, ['search', 'validate'])
    assert.equal(agents.snapshots()[0].runtime?.sessionId, team.session)
    team.check()
  },
)

test(
  '同じ通番の異なるメッセージを拒否し、中断に応答しないモデルも待たずに停止する',
  { timeout: 8000 },
  async (t) => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    t.after(() => {
      for (const client of server.clients) client.terminate()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const session = crypto.randomUUID(),
      employeeId = crypto.randomUUID()
    const agent = { name: agentNameFor(employeeId), revision: 1 }
    let connections = 0,
      calls = 0,
      stopped = 0
    let running: AbortSignal | undefined
    const manager: SessionManager = {
      async close() {},
      async recover() {},
      async use(signal, invoke) {
        try {
          return await invoke({ session, lifetime: signal, url: 'ws://127.0.0.1:' + address.port })
        } finally {
          stopped++
        }
      },
    }
    server.on('connection', (ws) => {
      const index = ++connections
      ws.on('message', (data) => {
        const packet = JSON.parse(data.toString())
        if (packet.type === 'release') return
        if (index === 1 && packet.generation) {
          ws.send(
            JSON.stringify({
              type: 'ready',
              seq: 1,
              employee: employeeId,
              session,
              agent,
              version: '1.0.0',
            }),
          )
          return
        }
        ws.send(
          JSON.stringify({
            type: 'step',
            step: 'decide',
            seq: 2,
            value: { question: index === 1 ? '質問' : '差し替え', history: [] },
          }),
        )
        if (index === 1) ws.close(1001)
      })
    })
    const hayato = createHostedHayato(
      { manager, version: 'local' },
      async () => ({ employeeId, agent }),
      async () => true,
    )
    t.after(hayato.close)
    await assert.rejects(
      hayato.run(
        undefined,
        {
          mode: 'text',
          question: '質問',
          history: [],
          async decide(_question, _history, signal) {
            calls++
            running = signal
            return new Promise<string[]>(() => {})
          },
          async consult() {
            assert.fail('unexpected consult')
          },
          async answer() {
            assert.fail('unexpected answer')
          },
        },
        t.signal,
      ),
    )
    assert.equal(connections, 2)
    assert.equal(calls, 1)
    assert.ok(running?.aborted)
    assert.equal(stopped, 1)
  },
)

test(
  '委託業務の複数工程を同じ Hosted SDK セッションで扱い、試行では記憶を共有しない',
  localOnly,
  async (t) => {
    const role = '仕入先の確認'
    const sessions = new Set<string>()
    for (const posting of [
      { scope: 'job-1', role, kind: 'worker' },
      { scope: 'trial', role: 'trial-1', kind: 'trial' },
    ] as const) {
      const employeeId = crypto.randomUUID()
      const binding = { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } }
      // Exercise the production identity checks with the real SDK on loopback.
      const upstream = await worker(t, {
        VIVANT_EMPLOYEE_ID: employeeId,
        VIVANT_DEFINITION_REVISION: '1',
        VIVANT_WORKER_KIND: posting.kind,
        VIVANT_WORKER_SCOPE: posting.scope,
        VIVANT_WORKER_ROLE: posting.role,
        FOUNDRY_AGENT_NAME: binding.agent.name,
        FOUNDRY_AGENT_VERSION: '3',
      })
      const manager: SessionManager = {
        async close() {},
        async recover() {},
        async use(signal, invoke) {
          const session = crypto.randomUUID()
          sessions.add(session)
          return invoke({ session, lifetime: signal, url: upstream + '?agent_session_id=' + session })
        },
      }
      const remote = { manager, version: '3', worker: posting, binding }
      const resolve = Object.assign(async () => binding, {
        worker: { ...posting, roleFor: () => posting.role },
        workers: new Map([[employeeId, remote]]),
      })
      const runtime = createAgents(t.signal, resolve)
      t.after(() => runtime.close())
      const order = { role, model: 'test', task: {}, assignments: 2 }
      const first = await runtime.run({
        ...order,
        last: false,
        async think(input) {
          assert.deepEqual(input.memory, [])
          return { action: 'finish', value: '仕入先A' }
        },
      })
      const second = await runtime.run({
        ...order,
        async think(input) {
          assert.deepEqual(input.memory, ['仕入先A'])
          return { action: 'finish', value: '確認済み' }
        },
      })
      assert.equal(first.id, second.id)
      assert.equal(second.value, '確認済み')
      assert.equal(runtime.snapshots()[0].employeeId, employeeId)
    }
    assert.equal(sessions.size, 2)
  },
)

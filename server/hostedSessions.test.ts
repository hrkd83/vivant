import test from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import type { Query } from './ledger.ts'
import { hostedSessions, sessionJournal } from './hostedSessions.ts'
import { bindHosted, hostedTarget, runtimeFor } from './hostedHayato.ts'
import { headquartersNames } from './headquarters.ts'
import { agentNameFor } from './agentTypes.ts'
import { initializeDirectory, syncEmployees } from './directory.ts'
import type { Assignment } from './schema.ts'
import { requireAgentIdentity } from './hostedIdentity.ts'

const tenantId = crypto.randomUUID(),
  employeeId = crypto.randomUUID()
const spec = {
  endpoint: 'https://fd-test-vivant-abcdefghijklm.services.ai.azure.com/api/projects/prj-test-vivant',
  employeeId,
  name: agentNameFor(employeeId),
  tenantId,
  objectId: crypto.randomUUID(),
  imageDigest: 'sha256:' + '1'.repeat(64),
  revision: 1,
  version: '3',
}
const sessionPath = spec.endpoint + '/agents/' + spec.name + '/endpoint/sessions'
function harness(handler?: (id: string, op: string, count: number) => Response | undefined) {
  const pending = new Set<string>()
  const calls: { id: string; op: string; signal: AbortSignal }[] = []
  const journal = {
    async pending() {
      return [...pending]
    },
    async reserve(id: string) {
      pending.add(id)
    },
    async release(id: string) {
      pending.delete(id)
    },
  }
  const api: typeof fetch = async (url, init) => {
    const path = String(url).replace(sessionPath, '').replace('?api-version=v1', '')
    const op = path.endsWith(':stop') ? 'stop' : path ? 'get' : 'start'
    const body = init?.body && JSON.parse(String(init.body))
    const id = body ? body.agent_session_id : path.slice(1).split(':')[0]
    assert.equal(init?.method, op === 'get' ? 'GET' : 'POST')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer mock')
    assert.ok(!init?.signal?.aborted)
    assert.ok(pending.has(id))
    if (body) assert.deepEqual(body.version_indicator, { type: 'version_ref', agent_version: '3' })
    calls.push({ id, op, signal: init!.signal! })
    return (
      handler?.(id, op, calls.length) ??
      (op === 'stop'
        ? new Response(null, { status: 204 })
        : Response.json({ agent_session_id: id, status: 'Active' }))
    )
  }
  const manager = hostedSessions(
    spec,
    journal,
    async () => {},
    api,
    async () => 'mock',
    async () => {},
  )
  return { pending, calls, manager }
}

test('作業単位でセッションを確保し、同じ社員の並行処理を止めずに個別回収する', async (t) => {
  const { manager, calls, pending } = harness()
  let resolve!: () => void
  const gate = new Promise<void>((done) => {
    resolve = done
  })
  const first = manager.use(t.signal, async ({ session, url, bearer }) => {
    assert.equal(bearer, 'mock')
    assert.equal(
      url,
      sessionPath.replace('https:', 'wss:').replace('/sessions', '/protocols/invocations_ws') +
        '?api-version=v1&agent_session_id=' +
        session,
    )
    await gate
    return session
  })
  await t.waitFor(() => assert.equal(calls.length, 1))
  const second = await manager.use(t.signal, async ({ session }) => session)
  await t.waitFor(() => assert.equal(pending.size, 1))
  assert.equal(calls[2].id, second)
  assert.deepEqual(
    calls.map((c) => c.op),
    ['start', 'start', 'stop'],
  )
  resolve()
  const one = await first
  await manager.close()
  assert.notEqual(one, second)
  assert.equal(calls[3].id, one)
  assert.equal(pending.size, 0)
  assert.deepEqual(manager.cleanup?.(), { pending: 0, confirmed: 2 })
})

test('VIVANTは120秒の経過だけでは処理中に停止要求を送らない。完了した時点で停止する', async (t) => {
  // Only the API caller's clock is simulated. Whether Foundry treats a silent
  // WebSocket as active still needs to be measured on the deployed service.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { manager, calls, pending } = harness()
  await manager.use(t.signal, async () => {
    const start = Date.now()
    t.mock.timers.tick(121_000)
    await Promise.resolve()
    assert.equal(Date.now() - start, 121_000)
    assert.deepEqual(
      calls.map((c) => c.op),
      ['start'],
    )
    assert.equal(pending.size, 1)
  })
  await manager.close()
  assert.deepEqual(
    calls.map((c) => c.op),
    ['start', 'stop'],
  )
  assert.equal(pending.size, 0)
})

test('キャンセル後の停止は独立したシグナルで行い、受理後は状態だけを確認する', async () => {
  const c = new AbortController()
  const { manager, calls, pending } = harness((id, op) =>
    op === 'stop'
      ? new Response(null, { status: 202 })
      : op === 'get'
        ? Response.json({ agent_session_id: id, status: 'Stopped' })
        : undefined,
  )
  await assert.rejects(
    manager.use(c.signal, async () => {
      c.abort()
      c.signal.throwIfAborted()
    }),
  )
  await manager.close()
  assert.deepEqual(
    calls.map((c) => c.op),
    ['start', 'stop', 'get'],
  )
  assert.equal(calls[1].signal.aborted, false)
  assert.equal(pending.size, 0)
})

test('外部処理が中断に応じない場合も、API終了または中止で同じセッションを一度だけ停止する', async () => {
  for (const shutdown of [true, false]) {
    const { manager, calls, pending } = harness()
    const controller = new AbortController()
    let ready!: () => void
    const started = new Promise<void>((r) => {
      ready = r
    })
    const blocked = manager.use(controller.signal, async () => {
      ready()
      await new Promise<void>(() => {})
    })
    const rejected = assert.rejects(blocked, { name: 'AbortError' })
    await started
    if (!shutdown) controller.abort()
    await manager.close()
    await rejected
    assert.deepEqual(
      calls.map((c) => c.op),
      ['start', 'stop'],
    )
    assert.equal(calls[1].id, calls[0].id)
    assert.equal(pending.size, 0)
  }
})

test('応答喪失・起動例外・切断でもセッションを再作成せず同じIDだけを停止', async (t) => {
  for (const lost of [true, false]) {
    const { manager, calls, pending } = harness((_, op, n) => {
      if (lost && op === 'start') throw Error('lost')
      if (n === 2) return new Response(null, { status: 503 })
    })
    await assert.rejects(
      manager.use(t.signal, async () => {
        throw Error('disconnect')
      }),
    )
    await manager.close()
    assert.deepEqual(
      calls.map((c) => c.op),
      ['start', 'stop', 'stop'],
    )
    assert.equal(new Set(calls.map((c) => c.id)).size, 1)
    assert.equal(pending.size, 0)
  }
})

test('停止失敗時は台帳に残し再起動で回収。無関係な処理は再開しない', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const { manager, calls, pending } = harness((_, op, n) =>
    op === 'stop' && n === 2 ? new Response(null, { status: 403 }) : undefined,
  )
  await manager.use(t.signal, async () => 1)
  await manager.close()
  assert.equal(pending.size, 1)
  assert.deepEqual(manager.cleanup?.(), { pending: 1, confirmed: 0 })
  await manager.recover()
  await manager.close()
  assert.equal(pending.size, 0)
  assert.deepEqual(
    calls.map((c) => c.op),
    ['start', 'stop', 'stop'],
  )
  assert.equal(calls[2].id, calls[0].id)
})

test('委託・試行の登録を分離し、照合失敗時は全員のひも付けをロールバックする', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const q: Query = (sql, args) => db.query(sql, args)
  await q('CREATE TABLE vivant_platform_snapshot (singleton boolean, state jsonb)')
  await initializeDirectory(q)
  const job = {
    id: 'monthly',
    approved: true,
    model: 'test',
    steps: [{ role: '集計', instruction: '集計する' }],
  } as Assignment
  await syncEmployees(q, job)
  const store = {
    transaction: <T>(fn: (q: Query) => Promise<T>) =>
      db.transaction((tx) => fn((sql, args) => tx.query(sql, args))),
    close: async () => {},
  }
  const list = async () =>
    (
      await q<{ id: string; role: string; oid: string }>(
        'SELECT id,role,entra_object_id AS oid FROM vivant_ai_employees',
      )
    ).rows
  const roster = await list()
  const receipt = (role: string, scope: string, id = roster.find((r) => r.role === role)!.id) => ({
    ...spec,
    employeeId: id,
    name: agentNameFor(id),
    objectId: crypto.randomUUID(),
    role,
    scope,
    kind: scope === 'trial' ? 'trial' : 'worker',
  })
  const { role, scope, kind, ...lead } = receipt('AIハヤト', 'platform')
  const assigned = receipt('集計', job.id)
  const trial = receipt('trial-1', 'trial', crypto.randomUUID())
  const parse = (records: unknown[], overrides: NodeJS.ProcessEnv = {}) =>
    hostedTarget({
      VIVANT_RUNTIME: 'azure',
      VIVANT_HOST: 'test-vivant-abcdefghijklm.example.com',
      VIVANT_TENANT_ID: tenantId,
      VIVANT_MODEL_PROFILE: '{}',
      VIVANT_HAYATO_BINDING: JSON.stringify(lead),
      VIVANT_WORKER_BINDINGS: JSON.stringify(records),
      ...overrides,
    })!
  assert.throws(() => parse([assigned], { VIVANT_HAYATO_BINDING: '' }))
  assert.throws(() => parse([assigned], { VIVANT_RUNTIME: 'local-container' }))
  assert.throws(() => parse([assigned], { VIVANT_WORKER_BINDINGS: ' '.repeat(120 * 1024) + '[]' }))
  for (const bad of [
    { objectId: lead.objectId },
    { objectId: assigned.employeeId },
    { kind: 'worker' },
    { scope: 'platform' },
    { role: 'trial-0' },
    { role: 'trial-2 ' },
    { revision: 2 },
    { extra: true },
  ])
    assert.throws(() => parse([assigned, { ...trial, ...bad }]))
  assert.throws(() => parse([trial, receipt('trial-1', 'trial', crypto.randomUUID())]))
  for (const bad of [{ scope: 'another' }, { role: '編集' }, { revision: 2 }])
    await assert.rejects(runtimeFor(parse([{ ...assigned, ...bad }, trial]), store))
  assert.equal((await list()).filter((r) => r.oid).length, 0)
  const result = await runtimeFor(parse([assigned, trial]), store)
  assert.equal(result.workers.size, 2)
  assert.equal(result.workers.get(assigned.employeeId)?.worker?.scope, job.id)
  assert.equal(result.workers.get(trial.employeeId)?.worker?.kind, 'trial')
  assert.equal((await list()).find((r) => r.role === '集計')?.oid, assigned.objectId)
  assert.equal((await list()).length, roster.length)
  const count = async () => (await q('SELECT 1 FROM vivant_trial_agents WHERE active')).rows.length
  for (const bad of [
    { role: 'trial-2' },
    { objectId: crypto.randomUUID() },
    { imageDigest: 'sha256:' + 'a'.repeat(64) },
  ])
    await assert.rejects(runtimeFor(parse([assigned, { ...trial, ...bad }]), store))
  assert.equal(await count(), 1)
  await runtimeFor(parse([assigned]), store)
  assert.equal(await count(), 0)
  await assert.rejects(runtimeFor(parse([{ ...assigned, objectId: trial.objectId }]), store))
  await assert.rejects(runtimeFor(parse([receipt('trial-2', 'trial', assigned.employeeId)]), store))
  await runtimeFor(parse([assigned, trial]), store)
  assert.equal(await count(), 1)
  await syncEmployees(q, { ...job, steps: [{ role: '集計', instruction: '改訂' }] })
  await assert.rejects(runtimeFor(parse([assigned, trial]), store))
  await assert.rejects(runtimeFor(parse([{ ...assigned, revision: 2 }, trial]), store))
  await runtimeFor(parse([{ ...assigned, revision: 2, version: '4' }, trial]), store)
  const next = { ...assigned, revision: 2, version: '4' }
  const updated = { ...trial, version: '4', imageDigest: 'sha256:' + 'b'.repeat(64) }
  await runtimeFor(parse([next, updated]), store)
  await assert.rejects(runtimeFor(parse([next, trial]), store))
  await assert.rejects(runtimeFor(parse([next, { ...updated, imageDigest: trial.imageDigest }]), store))
  await runtimeFor(parse([next, updated]), store)
})

test('セッション確保前に専用FoundryのIDとGraph上の有効状態の両方を確認する', async (t) => {
  const active = { id: spec.objectId, accountEnabled: true }
  const foundry = {
    name: spec.name,
    state: 'enabled',
    versions: {
      latest: {
        version: spec.version,
        definition: { container_configuration: { image: 'app@' + spec.imageDigest } },
      },
    },
    instance_identity: { principal_id: spec.objectId, status: 'active' },
  }
  const verify = (deployment: unknown, entry: unknown) =>
    requireAgentIdentity(
      spec,
      t.signal,
      async (url, init) => {
        const graph = String(url).startsWith('https://graph.microsoft.com/')
        assert.equal(
          String(url),
          graph
            ? 'https://graph.microsoft.com/v1.0/servicePrincipals/' +
                spec.objectId +
                '/microsoft.graph.agentIdentity?$select=id,accountEnabled'
            : spec.endpoint + '/agents/' + spec.name + '?api-version=v1',
        )
        assert.equal(init?.redirect, 'error')
        assert.equal(
          new Headers(init?.headers).get('Authorization'),
          'Bearer ' + (graph ? 'https://graph.microsoft.com' : 'https://ai.azure.com'),
        )
        return entry === undefined && graph
          ? new Response('private', { status: 403 })
          : Response.json(graph ? entry : deployment)
      },
      async (resource) => resource,
    )
  await verify(foundry, active)
  for (const entry of [
    { ...active, accountEnabled: false },
    { ...active, id: crypto.randomUUID() },
    {},
    undefined,
  ])
    await assert.rejects(verify(foundry, entry), /Entra/)
  for (const deployment of [
    {},
    { ...foundry, state: 'disabled' },
    { ...foundry, versions: {} },
    { ...foundry, versions: { latest: { ...foundry.versions.latest, version: '4' } } },
    { ...foundry, versions: { latest: { version: spec.version } } },
    { ...foundry, name: 'other' },
    { ...foundry, instance_identity: { principal_id: spec.objectId, status: 'disabled' } },
  ])
    await assert.rejects(verify(deployment, active), /Entra/)
  let calls = 0
  const sessions = hostedSessions(
    spec,
    {
      pending: async () => [],
      reserve: async () => {
        calls++
      },
      release: async () => {
        calls++
      },
    },
    () => verify(foundry, undefined),
    async () => {
      calls++
      throw Error()
    },
  )
  await assert.rejects(
    sessions.use(t.signal, async () => assert.fail()),
    /Entra/,
  )
  await sessions.close()
  assert.equal(calls, 0)
})

test('Azureの社員対応情報と専用プロジェクトを固定し、ローカル用の転送先や不一致を拒否', () => {
  const env = {
    VIVANT_RUNTIME: 'azure',
    VIVANT_HOST: 'test-vivant-abcdefghijklm.example.com',
    VIVANT_TENANT_ID: tenantId,
    VIVANT_MODEL_PROFILE: '{}',
    VIVANT_HAYATO_BINDING: JSON.stringify(spec),
  }
  assert.deepEqual(hostedTarget(env), { kind: 'azure', deployment: spec })
  const gateway = {
    ...env,
    VIVANT_MODEL_PROFILE: undefined,
    VIVANT_MODEL_GATEWAY_ORIGIN: 'https://models.example.org',
  }
  assert.deepEqual(hostedTarget(gateway), { kind: 'azure', deployment: spec })
  assert.throws(() => hostedTarget({ ...gateway, VIVANT_MODEL_GATEWAY_ORIGIN: '' }))
  assert.throws(() =>
    hostedTarget({ ...gateway, VIVANT_MODEL_GATEWAY_ORIGIN: 'http://models.example.org' }),
  )
  assert.throws(() => hostedTarget({ ...env, VIVANT_HOSTED_LOCAL: '1' }))
  assert.throws(() => hostedTarget({ ...env, VIVANT_HAYATO_BINDING: '' }))
  for (const extra of [
    { endpoint: 'https://attacker.invalid' },
    { tenantId: crypto.randomUUID() },
    { name: 'wrong' },
    { version: '@latest' },
    { revision: 0 },
    { objectId: employeeId },
  ]) {
    assert.throws(() =>
      hostedTarget({ ...env, VIVANT_HAYATO_BINDING: JSON.stringify({ ...spec, ...extra }) }),
    )
  }
})

test('社員IDとEntra IDを一対一で記録し、版の取り違えと再割当を拒否。停止待ちの台帳は社員別', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const q: Query = (sql, args) => db.query(sql, args)
  await q('CREATE TABLE vivant_platform_snapshot (singleton boolean, state jsonb)')
  await initializeDirectory(q)
  const { rows } = await q<{ id: string }>("SELECT id FROM vivant_ai_employees WHERE role='AIハヤト'")
  const id = rows[0].id
  const d = { ...spec, employeeId: id, name: agentNameFor(id) }
  await bindHosted(q, d)
  await bindHosted(q, d)
  for (const change of [
    { objectId: crypto.randomUUID() },
    { revision: 2 },
    { imageDigest: 'sha256:' + '2'.repeat(64) },
  ])
    await assert.rejects(bindHosted(q, { ...d, ...change }))
  const store = { transaction: <T>(fn: (q: Query) => Promise<T>) => fn(q), close: async () => {} }
  const journal = sessionJournal(store, d)
  const sid = crypto.randomUUID()
  await journal.reserve(sid)
  assert.deepEqual(await sessionJournal(store, spec).pending(), [])
  assert.deepEqual(await sessionJournal(store, d).pending(), [sid])
  await journal.release(sid)
  assert.deepEqual(await journal.pending(), [])
})

test('品質管理担当と経営ボードを含めた本部12人の登録を照合。職務や社員の取り違え、別プロジェクト、重複、設定漏れを拒否', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const q: Query = (sql, args) => db.query(sql, args)
  await q('CREATE TABLE vivant_platform_snapshot (singleton boolean, state jsonb)')
  await initializeDirectory(q)
  const { rows } = await q<{ id: string; role: string }>(
    "SELECT id,role FROM vivant_ai_employees WHERE scope='platform'",
  )
  const receipt = (role: string) => {
    const employeeId = rows.find((row) => row.role === role)!.id
    return { ...spec, employeeId, objectId: crypto.randomUUID(), name: agentNameFor(employeeId) }
  }
  const lead = receipt('AIハヤト')
  const team = Object.keys(headquartersNames)
    .filter((r) => r !== 'AIハヤト')
    .map((role) => ({ ...receipt(role), role }))
  const parse = (records: unknown[]) =>
    hostedTarget({
      VIVANT_RUNTIME: 'azure',
      VIVANT_HOST: 'test-vivant-abcdefghijklm.example.com',
      VIVANT_TENANT_ID: tenantId,
      VIVANT_MODEL_PROFILE: '{}',
      VIVANT_HAYATO_BINDING: JSON.stringify(lead),
      VIVANT_SPECIALIST_BINDINGS: JSON.stringify(records),
    })!
  for (const replacement of [
    { role: 'AIハヤト' },
    { role: '別の担当' },
    { role: team[1].role },
    { employeeId: lead.employeeId, name: lead.name },
    { objectId: lead.objectId },
    { objectId: team[1].employeeId },
    { objectId: team[1].objectId },
    { endpoint: lead.endpoint.replace('abcdefghijklm', 'mnopqrstuvwxy') },
    { unexpected: true },
  ])
    assert.throws(() => parse([{ ...team[0], ...replacement }, ...team.slice(1)]))
  const store = {
    transaction: <T>(fn: (q: Query) => Promise<T>) =>
      db.transaction((tx) => fn((sql, args) => tx.query(sql, args))),
    close: async () => {},
  }
  const swapped = team.map((r, i) => ({ ...r, role: team[(i + 1) % team.length].role }))
  await assert.rejects(runtimeFor(parse(swapped), store))
  const linked = async () =>
    (await q('SELECT id FROM vivant_ai_employees WHERE entra_object_id IS NOT NULL')).rows.length
  assert.equal(await linked(), 0)
  const deployment = await runtimeFor(parse(team), store)
  assert.equal(await linked(), 12)
  assert.equal(deployment.specialists.size, 11)
  for (const { role, employeeId } of team)
    assert.equal(deployment.specialists.get(role)?.binding?.employeeId, employeeId)
  await assert.rejects(runtimeFor(parse(team.slice(1)), store))
  await assert.rejects(runtimeFor(parse(team.filter((r) => r.role !== 'CFO')), store))
  await assert.rejects(runtimeFor(parse(team.filter((r) => r.role !== 'ファクトチェッカー')), store))
  assert.equal(await linked(), 12)
})

test('確保を明示的に拒否されたIDは停止しない。予期せぬ割当の乗っ取りを防ぐ', async (t) => {
  const { manager, calls, pending } = harness(() => new Response(null, { status: 409 }))
  await assert.rejects(manager.use(t.signal, async () => assert.fail('unexpected run')))
  await manager.close()
  assert.equal(pending.size, 0)
  assert.equal(calls.length, 1)
})

test('起動待ちの中断でも計算を停止し、完了済みのセッションを再照合しない', async () => {
  const c = new AbortController()
  const { manager, calls, pending } = harness((id, op) => {
    if (op === 'start') {
      c.abort()
      return Response.json({ agent_session_id: id, status: 'Creating' })
    }
  })
  await assert.rejects(manager.use(c.signal, async () => assert.fail('unexpected invocation')))
  await manager.close()
  await manager.recover()
  await manager.close()
  assert.equal(pending.size, 0)
  assert.deepEqual(
    calls.map((c) => c.op),
    ['start', 'stop'],
  )
})

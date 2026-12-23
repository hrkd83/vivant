import test from 'node:test'
import assert from 'node:assert/strict'
import { deployHayato, planHayato, deployHosted, planHosted } from '../scripts/hosted-deploy.ts'
import { hostedDefinition } from '../scripts/hosted-template.ts'
import { hostedPosts } from './headquarters.ts'

const target = {
  employeeId: crypto.randomUUID(),
  revision: 4,
  endpoint: 'https://fd-test-vivant-abcdefghijklm.services.ai.azure.com/api/projects/prj-test-vivant',
  imageDigest: 'sha256:' + '9'.repeat(64),
  tenantId: crypto.randomUUID(),
  subscriptionId: crypto.randomUUID(),
}
const plan = planHayato(target)
const name = plan.name
const objectId = crypto.randomUUID()
const projectIdentity = crypto.randomUUID()
const apply = ['--apply', plan.planHash]
const verify = ['--verify', plan.planHash, 'graph']
const binding = {
  employeeId: target.employeeId,
  name,
  revision: 4,
  endpoint: target.endpoint,
  version: '1',
  tenantId: target.tenantId,
  objectId,
  imageDigest: target.imageDigest,
}

// No local credentials, subprocesses or remote calls are used in any mode.
function fixture(present = true, config = { plan, objectId }) {
  const { plan, objectId } = config
  const { name } = plan
  const requests: string[] = []
  const access: string[] = []
  const latest = { name, version: '1', status: 'active', definition: structuredClone(plan.definition) }
  const agent = {
    name,
    state: 'enabled',
    versions: { latest },
    instance_identity: { principal_id: objectId, status: 'active' },
    agent_endpoint: {
      authorization_schemes: [{ type: 'AzureRbac' }],
      protocol_configuration: { invocations_ws: {} },
      version_selector: {
        version_selection_rules: [
          { type: 'FixedRatio', agent_version: '@latest', traffic_percentage: 100 },
        ],
      },
    },
  }
  const graph = { id: objectId, accountEnabled: true }
  const project = {
    id: plan.projectId,
    identity: { tenantId: target.tenantId, principalId: projectIdentity },
  }
  const registry = {
    id: plan.registryId,
    properties: { loginServer: 'acrtestvivantabcdefghijklm.azurecr.io' },
  }
  const account = { id: target.subscriptionId, tenantId: target.tenantId, environmentName: 'AzureCloud' }
  const io = {
    cli(args: string[]) {
      access.push(args.join(' '))
      if (args[1] === 'show') return account
      const audience = args.at(-1)
      return {
        tenant: target.tenantId,
        subscription: target.subscriptionId,
        accessToken: 'test-' + audience,
      }
    },
    http: async (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(String(input))
      const method = options?.method
      const authorization = new Headers(options?.headers).get('authorization')
      requests.push(method + ' ' + url.pathname)
      assert.equal(options?.redirect, 'error')
      assert.equal(
        authorization,
        'Bearer test-' +
          (url.origin === new URL(plan.endpoint).origin ? 'https://ai.azure.com' : url.origin),
      )
      if (url.origin === 'https://management.azure.com') {
        assert.equal(method, 'GET')
        if (url.pathname === plan.projectId) return Response.json(project)
        if (url.pathname === plan.registryId) return Response.json(registry)
      }
      if (url.origin === 'https://graph.microsoft.com') {
        assert.equal(method, 'GET')
        assert.equal(url.pathname, '/v1.0/servicePrincipals/' + objectId + '/microsoft.graph.agentIdentity')
        return Response.json(graph)
      }
      assert.equal(url.search, '?api-version=v1')
      const base = target.endpoint + '/agents'
      const path = url.origin + url.pathname
      if (method === 'POST') {
        assert.equal(path, base)
        assert.equal(present, false)
        assert.deepEqual(JSON.parse(String(options?.body)), { name, definition: plan.definition })
        present = true
        return Response.json(agent)
      }
      assert.equal(method, 'GET')
      if (path === base + '/' + name)
        return present ? Response.json(agent) : Response.json({}, { status: 404 })
      if (path === base + '/' + name + '/versions/1') return Response.json(latest)
      throw Error('unexpected request')
    },
    async wait(ms: number) {
      assert.equal(ms, 5000)
      latest.status = 'active'
    },
  }
  return { requests, access, agent, latest, account, project, registry, graph, io }
}

test('共通テンプレートで別の社員や版を作っても短い自動休止を引き継ぎ、個別設定は混ざらない', () => {
  const employee = crypto.randomUUID()
  const other = hostedDefinition('example.invalid/employee@' + target.imageDigest, employee, 2)
  assert.equal(other.session_configuration.idle_timeout_seconds, 120)
  assert.equal(other.environment_variables.VIVANT_EMPLOYEE_ID, employee)
  assert.equal(other.environment_variables.VIVANT_DEFINITION_REVISION, '2')
  assert.notEqual(other.container_configuration.image, plan.definition.container_configuration.image)
  other.session_configuration.idle_timeout_seconds = 900
  assert.equal(plan.definition.session_configuration.idle_timeout_seconds, 120)
  assert.equal(
    hostedDefinition(other.container_configuration.image, employee, 3).session_configuration
      .idle_timeout_seconds,
    120,
  )
})

test('配備計画はオフライン。対象外のFoundryや未確認の変更を外部照会前に拒否', async () => {
  const { io, requests, access } = fixture()
  assert.deepEqual(await deployHayato(target, [], io), { mode: 'offline', ...plan })
  assert.equal(plan.definition.cpu, '0.25')
  assert.equal(plan.definition.memory, '0.5Gi')
  assert.equal(plan.definition.session_configuration.idle_timeout_seconds, 120)
  assert.deepEqual(plan.definition.protocol_versions, [{ protocol: 'invocations_ws', version: '2.0.0' }])
  assert.equal(
    plan.definition.container_configuration.image,
    'acrtestvivantabcdefghijklm.azurecr.io/hayato@' + target.imageDigest,
  )
  assert.equal(plan.definition.environment_variables.VIVANT_EMPLOYEE_ID, target.employeeId)
  assert.equal(plan.definition.environment_variables.VIVANT_DEFINITION_REVISION, '4')
  assert.ok(!Object.hasOwn(plan, 'role'))
  assert.ok(!Object.hasOwn(plan.definition.environment_variables, 'VIVANT_SPECIALIST_ROLE'))
  for (const variant of [
    { endpoint: target.endpoint.replace('fd-test-vivant', 'fd-dev-vivant') },
    { endpoint: target.endpoint.replace('services.ai.azure.com', 'other.invalid') },
    { endpoint: target.endpoint + '?a=1' },
    { revision: 0 },
    { imageDigest: 'latest' },
    { key: 'forbidden' },
    { revision: 5 },
    { employeeId: crypto.randomUUID() },
    { subscriptionId: crypto.randomUUID() },
  ])
    await assert.rejects(deployHayato({ ...target, ...variant }, apply, io))
  for (const args of [
    ['--apply'],
    ['--apply', 'oops'],
    [...apply, objectId],
    ['--verify', plan.planHash],
    ['--help'],
  ])
    await assert.rejects(deployHayato(target, args, io))
  assert.deepEqual(access, [])
  assert.deepEqual(requests, [])
})

test('専門担当4人・品質管理担当2人・経営ボード5人は共通イメージで職務を固定し、社員別に配備計画・初回登録・Entra照合を行う', async () => {
  const names = new Set([plan.name])
  for (const role of Object.keys(hostedPosts)) {
    const employeeId = crypto.randomUUID()
    const agentId = crypto.randomUUID()
    const input = { ...target, employeeId, role }
    const candidate = planHosted(input)
    const { requests, access, io } = fixture(false, { plan: candidate, objectId: agentId })
    assert.deepEqual(await deployHosted(input, [], io), { mode: 'offline', ...candidate })
    assert.equal(candidate.role, role)
    assert.equal(candidate.name, 'va-' + employeeId.replaceAll('-', ''))
    names.add(candidate.name)
    assert.deepEqual(candidate.definition, {
      ...plan.definition,
      environment_variables: {
        ...plan.definition.environment_variables,
        VIVANT_EMPLOYEE_ID: employeeId,
        VIVANT_SPECIALIST_ROLE: role,
      },
    })
    assert.deepEqual(access, [])
    assert.equal(requests.length, 0)
    const create = ['--apply', candidate.planHash]
    const pending = await deployHosted(input, create, io)
    assert.deepEqual(pending, {
      mode: 'pending-verification',
      tenantId: input.tenantId,
      name: candidate.name,
      version: '1',
      principalId: agentId,
      role,
    })
    assert.deepEqual(await deployHosted(input, create, io), pending)
    for (const proof of ['graph', agentId]) {
      assert.deepEqual(await deployHosted(input, ['--verify', candidate.planHash, proof], io), {
        ...binding,
        employeeId,
        name: candidate.name,
        objectId: agentId,
        role,
      })
    }
    assert.equal(requests.filter((v) => v.startsWith('POST ')).length, 1)
  }
  assert.equal(names.size, 12)
})

test('委託・試行の配備で業務・職務・区分を固定し、本部と同名の職務も別々に照合する', async () => {
  for (const post of [
    { kind: 'worker', scope: crypto.randomUUID(), role: Object.keys(hostedPosts)[0], revision: 4 },
    { kind: 'trial', scope: 'trial', role: 'trial-1', revision: 1 },
    { kind: 'trial', scope: 'trial', role: 'trial-9999', revision: 1 },
  ]) {
    const employeeId = crypto.randomUUID()
    const input = { ...target, ...post, employeeId }
    const registration = planHosted(input)
    const principal = crypto.randomUUID()
    const f = fixture(false, { plan: registration, objectId: principal })
    assert.deepEqual(registration.definition.environment_variables, {
      PYTHONNOUSERSITE: '1',
      VIVANT_EMPLOYEE_ID: employeeId,
      VIVANT_DEFINITION_REVISION: String(post.revision),
      VIVANT_WORKER_KIND: post.kind,
      VIVANT_WORKER_SCOPE: post.scope,
      VIVANT_WORKER_ROLE: post.role,
    })
    const create = ['--apply', registration.planHash]
    const verify = ['--verify', registration.planHash, 'graph']
    await assert.rejects(deployHosted(input, apply, f.io))
    assert.deepEqual(f.access, [])
    assert.deepEqual(await deployHosted(input, create, f.io), {
      mode: 'pending-verification',
      tenantId: input.tenantId,
      name: registration.name,
      version: '1',
      principalId: principal,
      kind: post.kind,
      scope: post.scope,
      role: post.role,
    })
    assert.deepEqual(await deployHosted(input, verify, f.io), {
      ...binding,
      ...post,
      employeeId,
      name: registration.name,
      objectId: principal,
    })
    f.graph.accountEnabled = false
    await assert.rejects(deployHosted(input, verify, f.io), /Entra/)
    f.graph.accountEnabled = true
    f.latest.definition.environment_variables.VIVANT_WORKER_SCOPE = 'other'
    await assert.rejects(deployHosted(input, verify, f.io), /定義が一致/)
    assert.equal(f.requests.filter((v) => v.startsWith('POST ')).length, 1)
  }
})

test('委託と試行の取り違え、未指定の業務や職務、承認と異なる配備を事前に拒否する', async () => {
  const f = fixture()
  const job = { ...target, kind: 'worker', scope: 'report', role: '集計' }
  const trial = { ...target, kind: 'trial', scope: 'trial', role: 'trial-1', revision: 1 }
  for (const input of [
    { ...target, scope: 'report', role: '集計' },
    { ...target, kind: 'worker', role: '集計' },
    { ...target, kind: 'worker', scope: 'report' },
    { ...job, kind: 'trial' },
    { ...job, scope: 'platform' },
    { ...job, scope: 'trial' },
    { ...job, scope: ' report' },
    { ...job, role: '集\n計' },
    { ...job, role: '集'.repeat(257) },
    { ...job, role: '' },
    { ...trial, revision: 2 },
    { ...trial, scope: 'report' },
    { ...trial, role: '集計' },
    { ...trial, role: 'trial-0' },
    { ...trial, role: 'trial-01' },
    { ...trial, role: 'trial-10000' },
  ])
    await assert.rejects(deployHosted(input, [], f.io))
  const args = ['--apply', planHosted(job).planHash]
  for (const changed of [{ scope: 'other' }, { role: '検査' }, { revision: 5 }])
    await assert.rejects(deployHosted({ ...job, ...changed }, args, f.io))
  assert.deepEqual(f.access, [])
  assert.deepEqual(f.requests, [])
})

test('職務の混同、他人の計画、未対応の職務を拒否し、既存の登録を書き換えない', async () => {
  const f = fixture()
  for (const role of [undefined, null, '', 'AIハヤト', 'AIレイ', '議事録担当', 'constructor', ['分析担当']])
    await assert.rejects(deployHosted({ ...target, role }, [], f.io), /職務名/)
  const specialist = { ...target, role: '分析担当' }
  const approval = planHosted(specialist).planHash
  await assert.rejects(deployHosted(specialist, apply, f.io))
  await assert.rejects(deployHosted({ ...target, role: '接続設計担当' }, ['--apply', approval], f.io))
  assert.deepEqual(f.access, [])
  assert.equal(f.requests.length, 0)
  await assert.rejects(deployHosted(specialist, ['--apply', approval], f.io), /定義が一致/)
  f.latest.definition.environment_variables.VIVANT_SPECIALIST_ROLE = '組織デザイナー'
  await assert.rejects(deployHosted(specialist, ['--verify', approval, 'graph'], f.io), /定義が一致/)
  await assert.rejects(deployHosted(target, verify, f.io), /定義が一致/)
  assert.ok(f.requests.every((v) => v.startsWith('GET ')))
})

test('初回だけ作成し、起動待ちと再照合の間に版を増やさない。Graph照合後にのみ台帳用データを返す', async () => {
  const f = fixture(false)
  f.latest.status = 'creating'
  const result = await deployHayato(target, apply, f.io)
  assert.deepEqual(result, {
    mode: 'pending-verification',
    tenantId: target.tenantId,
    name,
    version: '1',
    principalId: objectId,
  })
  assert.equal(f.requests.filter((x) => x.includes('/versions/')).length, 2)
  assert.deepEqual(await deployHayato(target, apply, f.io), result)
  assert.deepEqual(await deployHayato(target, verify, f.io), binding)
  assert.equal(f.requests.filter((x) => x.startsWith('POST ')).length, 1)
  assert.equal(f.requests.filter((x) => x.includes('/servicePrincipals/')).length, 1)
  assert.equal(JSON.stringify(result).includes('Bearer'), false)
})

test('照合のみでは新規配備しない。手動照合モードはGraphの権限不要', async () => {
  const missing = fixture(false)
  await assert.rejects(deployHayato(target, verify, missing.io), /404/)
  assert.ok(missing.requests.every((x) => x.startsWith('GET ')))
  const f = fixture()
  assert.deepEqual(await deployHayato(target, ['--verify', plan.planHash, objectId], f.io), binding)
  await assert.rejects(deployHayato(target, ['--verify', plan.planHash, crypto.randomUUID()], f.io), /一致/)
  assert.ok(f.access.every((x) => !x.includes('graph.microsoft.com')))
})

test('別テナント・別レジストリ・定義相違・配備失敗・無効なIDで既存版を書き換えない', async () => {
  const cases: ((f: ReturnType<typeof fixture>) => void)[] = [
    (f) => (f.account.tenantId = crypto.randomUUID()),
    (f) => (f.project.identity.tenantId = crypto.randomUUID()),
    (f) => (f.registry.properties.loginServer = 'another.azurecr.io'),
    (f) => (f.latest.definition.container_configuration.image = 'other.azurecr.io/hayato:latest'),
    (f) => (f.latest.definition.session_configuration.idle_timeout_seconds = 900),
    (f) => (f.latest.status = 'failed'),
    (f) => (f.agent.state = 'disabled'),
    (f) => (f.agent.agent_endpoint.authorization_schemes[0].type = 'BotServiceTenant'),
    (f) => (f.agent.agent_endpoint.version_selector.version_selection_rules[0].agent_version = '3'),
    (f) => (f.agent.instance_identity.principal_id = projectIdentity),
    (f) => (f.agent.instance_identity.status = 'disabled'),
    (f) => (f.graph.id = crypto.randomUUID()),
    (f) => (f.graph.accountEnabled = false),
  ]
  for (const change of cases) {
    const f = fixture()
    change(f)
    await assert.rejects(deployHayato(target, verify, f.io))
    assert.ok(f.requests.every((x) => x.startsWith('GET ')))
  }
})

test('作成結果が届かなかった場合にPOSTを再送しない。再実行で登録済みとして照合する', async () => {
  const f = fixture(false)
  const invoke = f.io.http
  f.io.http = async (input, options) => {
    const res = await invoke(input, options)
    if (options?.method === 'POST') throw Error('timeout')
    return res
  }
  await assert.rejects(deployHayato(target, apply, f.io), /timeout/)
  assert.deepEqual(await deployHayato(target, verify, f.io), binding)
  assert.equal(f.requests.filter((x) => x.startsWith('POST ')).length, 1)
})

test('同じ社員の初回配備をローカルで二重に実行できない', async () => {
  const f = fixture(false)
  f.latest.status = 'creating'
  let started!: () => void
  let finish!: () => void
  const waitStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const resume = new Promise<void>((resolve) => {
    finish = resolve
  })
  f.io.wait = async () => {
    started()
    await resume
    f.latest.status = 'active'
  }
  const first = deployHayato(target, apply, f.io)
  await Promise.race([waitStarted, first])
  try {
    const second = fixture(false)
    await assert.rejects(deployHayato(target, apply, second.io), /配備ロック/)
    assert.deepEqual(second.access, [])
  } finally {
    finish()
    await first
  }
})

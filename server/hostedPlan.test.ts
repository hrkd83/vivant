import assert from 'node:assert/strict'
import test from 'node:test'
import { readLocalPlan } from '../scripts/plan-hosted-agents.ts'
import { agentNameFor } from './agentTypes.ts'
import { hostedPlan, HostedPlanError, type HostedPlanInput } from './hostedPlan.ts'

type RecordInput = HostedPlanInput['employees'][number]

function member(status: RecordInput['status'] = 'active') {
  const id = crypto.randomUUID()
  return { id, status, agent: { name: agentNameFor(id), revision: 1 } }
}

test('同じイメージで1社員1件を計画。休止・退役は新規作成しない', () => {
  const active = member()
  const suspended = member('suspended')
  const retired = member('retired')
  const entries = [active, suspended, retired]
  const plan = hostedPlan({ employees: entries })
  assert.equal(plan.mode, 'offline')
  assert.equal(plan.azureVerified, false)
  assert.equal(plan.target.createDedicatedResources, true)
  assert.equal(plan.target.deployModels, false)
  assert.equal(plan.policy.session, 'stop-on-completion-or-failure')
  assert.deepEqual(plan.totals, { employees: 3, active: 1, suspended: 1, retired: 1, linkedEntra: 0 })
  assert.equal(plan.agents?.length, 3)
  assert.deepEqual(plan, hostedPlan({ employees: [...entries].reverse() }))
  for (const entry of entries) {
    assert.deepEqual(
      plan.agents!.find((agent) => agent.employeeId === entry.id),
      {
        employeeId: entry.id,
        agentName: 'va-' + entry.id.replaceAll('-', ''),
        localRevision: 1,
        status: entry.status,
        intent: entry === active ? 'ensure-dedicated-agent' : 'disable-if-present',
        existingEntraLink: false,
      },
    )
  }
  active.agent.revision++
  const next = hostedPlan({ employees: [active] }).agents![0]
  assert.equal(next.agentName, active.agent.name)
  assert.equal(next.localRevision, 2)
})

test('重複・取り違え・定義欠損・不正な版は集計だけでも拒否する', () => {
  const first = member()
  const second = member()
  const entra = { tenantId: crypto.randomUUID(), objectId: crypto.randomUUID() }
  for (const extra of [
    first,
    { ...second, agent: first.agent },
    { ...second, agent: member().agent },
    { ...second, agent: undefined },
    { ...second, agent: { ...second.agent, revision: 0 } },
    { ...second, id: '無効な社員ID' },
    { ...second, entra: { ...entra, objectId: entra.objectId.toUpperCase() } },
    { ...second, entra: { ...entra, tenantId: '' } },
  ]) {
    assert.throws(() => hostedPlan({ employees: [{ ...first, entra }, extra] }, true), HostedPlanError)
  }
})

test('出力を社員ID・登録予定名・版・状態と計画に限定する', () => {
  const orig = member()
  const record = {
    ...orig,
    role: '非公開職務',
    scope: '非公開所属',
    agent: { ...orig.agent, token: '非公開認証情報' },
    entra: { tenantId: crypto.randomUUID(), objectId: crypto.randomUUID() },
  }
  const plan = hostedPlan({ employees: [record] })
  assert.equal(plan.totals.linkedEntra, 1)
  const data = JSON.stringify(plan)
  for (const token of ['非公開', record.entra.objectId, record.entra.tenantId])
    assert.ok(!data.includes(token))
  assert.ok(!JSON.stringify(hostedPlan({ employees: [record] }, true)).includes(record.id))
})

test('3,000名分のローカル登録予定名を重複なく生成できる', () => {
  const employees = Array.from({ length: 3000 }, () => member())
  const plan = hostedPlan({ employees })
  assert.equal(new Set(plan.agents!.map((member) => member.agentName)).size, 3000)
})

test('CLIはローカルの名簿専用APIのみ取得し、リダイレクトも外部宛先の指定も許可しない', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const origin = 'http://127.0.0.1:49017'
    assert.equal(url, origin + '/api/hosted-plan-input')
    assert.equal(options.redirect, 'error')
    assert.equal(options.method ?? 'GET', 'GET')
    assert.deepEqual(options.headers, { Origin: origin, 'X-Vivant': 'local' })
    return Response.json({ employees: [member()] })
  })
  const summary = await readLocalPlan(['--summary'], '49017')
  assert.equal(summary.totals.active, 1)
  assert.ok(!('agents' in summary))
  await assert.rejects(readLocalPlan(['--apply'], '49017'), HostedPlanError)
  for (const port of ['0', '65536', '49017@external.invalid', '49017/different', ''])
    await assert.rejects(readLocalPlan([], port), HostedPlanError)
  assert.equal(request.mock.callCount(), 1)
})

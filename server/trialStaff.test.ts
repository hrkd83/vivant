import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { agentNameFor, type AgentView, type EmployeeBinding, type ResolveEmployee } from './agentTypes.ts'
import { localSessions } from './hostedSessions.ts'
import type { SpecialistRuntime } from './hostedHayato.ts'
import type { Query } from './ledger.ts'
import { checkedTrialRoster, trialStaff, TrialStaffError } from './trialStaff.ts'

function identity(revision = 1): EmployeeBinding {
  const personId = crypto.randomUUID()
  return { employeeId: personId, agent: { name: agentNameFor(personId), revision } }
}

function setup(...roles: string[]) {
  const pool = new Map<string, SpecialistRuntime>()
  for (const role of roles) {
    const binding = identity()
    pool.set(binding.employeeId, {
      manager: localSessions,
      version: '7',
      binding,
      worker: { kind: 'trial', scope: 'trial', role },
    })
  }
  const resolve: ResolveEmployee = Object.assign(async () => assert.fail('本部の登録を流用しない'), {
    workers: pool,
  })
  return { resolve, pool }
}

const job = (id: string, ...roles: string[]) => ({
  id,
  steps: roles.map((role) => ({ role, instruction: '資料をまとめる' })),
})

function session(role: string, binding: EmployeeBinding): AgentView {
  return {
    ...binding,
    role,
    id: crypto.randomUUID(),
    runtime: {
      name: 'Microsoft Agent Framework',
      version: '1.0.0',
      sessionId: crypto.randomUUID(),
      pid: 1,
      hostedVersion: '7',
    },
    state: 'released',
    outcome: 'completed',
    model: 'test',
    turns: 1,
    limit: 4,
    tools: [],
    startedAt: new Date().toISOString(),
  }
}

test('試行専任の登録はAzureでのみ使用し、業務と職務ごとに固定する', async (t) => {
  const { resolve, pool } = setup('trial-10', 'trial-3', 'trial-1')
  const jobs = [job('a', '企画', '作成', '企画'), job('b', '作成')]
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container' })
  assert.equal(trialStaff(resolve, jobs), undefined)
  process.env.VIVANT_RUNTIME = 'azure'
  const roster = trialStaff(resolve, jobs)!
  const a = roster('a', async () => {})
  const b = roster('b', async () => {})
  const first = await a.resolveStep('企画')
  const second = await a.resolveStep('作成')
  const third = await b.resolveStep('作成')
  assert.deepEqual([first.employeeId, second.employeeId, third.employeeId], [...pool.keys()].reverse())
  assert.deepEqual(await a.resolveStep('企画'), first)
  assert.equal(a.resolveStep.worker?.roleFor?.('作成'), 'trial-3')
  await assert.rejects(b.resolveStep('企画'), TrialStaffError)
  const view = session('作成', third)
  b.record([view])
  assert.deepEqual(view.trialPosting, { scope: 'b', role: 'trial-10' })
  pool.delete(first.employeeId)
  await assert.rejects(a.resolveStep('企画'))
  assert.throws(() => trialStaff(resolve, jobs), /必要な3人/)
})

test('試行の未登録、役職重複、通常担当の代用、版不一致を拒否する', (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'azure' })
  const jobs = [job('a', '作成')]
  for (const roles of [[], ['trial-1', 'trial-1'], ['trial-0'], ['trial-10000']])
    assert.throws(() => trialStaff(setup(...roles).resolve, jobs), TrialStaffError)
  const { resolve, pool } = setup('trial-1')
  const remote = [...pool.values()][0]
  remote.binding!.agent.revision++
  assert.throws(() => trialStaff(resolve, jobs), TrialStaffError)
  remote.worker = { scope: 'a', kind: 'worker', role: '作成' }
  assert.throws(() => trialStaff(resolve, jobs), /不足/)
})

test('週次試行は配属予定と実際に試した人を別に残し、再検査や決裁まで照合する', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'azure' })
  const { resolve } = setup('trial-2')
  const planned = identity(2)
  const roster = trialStaff(resolve, [job('next', '作成')])!
  const team = roster('next', async () => planned)
  const actual = await team.resolveStep('作成')
  const views = [session('作成', actual), session('作成', await team.resolveStep('作成'))]
  team.record(views)
  assert.notEqual(actual.employeeId, planned.employeeId)
  assert.deepEqual(views[0].trialPosting, { scope: 'next', role: 'trial-2', planned })
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const query: Query = (sql, args) => db.query(sql, args)
  await query(`CREATE TABLE vivant_trial_agents (
    employee_id uuid, role text, agent_name text, revision integer,
    entra_tenant_id uuid, entra_object_id uuid, active boolean, version text)`)
  await query("INSERT INTO vivant_trial_agents VALUES ($1, 'trial-2', $2, 1, $3, $4, true, '7')", [
    actual.employeeId,
    actual.agent.name,
    crypto.randomUUID(),
    crypto.randomUUID(),
  ])
  const result = await checkedTrialRoster(query, views)
  assert.deepEqual(
    result.map((v) => v.employeeId),
    [planned.employeeId, planned.employeeId],
  )
  assert.equal(views[0].employeeId, actual.employeeId)
  planned.agent.revision++
  await assert.rejects(team.resolveStep('作成'), TrialStaffError)
  await assert.rejects(checkedTrialRoster(query, [{ ...views[0], ...planned }]), TrialStaffError)
  const wrongVersion = structuredClone(views)
  wrongVersion[0].runtime!.hostedVersion = '9'
  await assert.rejects(checkedTrialRoster(query, wrongVersion), TrialStaffError)
  await query('UPDATE vivant_trial_agents SET active=false')
  await assert.rejects(checkedTrialRoster(query, views), TrialStaffError)
})

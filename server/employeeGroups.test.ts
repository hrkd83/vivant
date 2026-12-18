import assert from 'node:assert/strict'
import test from 'node:test'
import { employeeMatches, groupMembers, roleTitle } from '../src/employeeGroups.ts'
import { activeAgentCount } from '../src/overview.ts'
import type { AgentView, Employee } from './agentTypes.ts'
import { headquartersNames } from './headquarters.ts'

const fixed = Object.entries(headquartersNames).map(([role, name]): Employee => ({
  scope: 'platform',
  role,
  name,
  status: 'active',
  id: crypto.randomUUID(),
  createdAt: new Date().toISOString(),
}))

test('本部7名とボード5名を分け、同名・同職務でも業務社員は名簿だけに残す', () => {
  const ceo = fixed.find((e) => e.role === 'CEO')!
  const worker = { ...ceo, scope: 'job', id: crypto.randomUUID() }
  const retired = { ...fixed[0], scope: 'former-job', status: 'retired' as const, id: crypto.randomUUID() }
  const earlierCEO = { ...ceo, status: 'retired' as const, id: crypto.randomUUID() }
  const members = [worker, ...fixed.slice().reverse(), retired, earlierCEO]
  assert.deepEqual(groupMembers(members, 'employees'), [worker, retired])
  assert.deepEqual(
    groupMembers(members, 'headquarters').map((e) => e.name),
    ['AIハヤト', 'AIアヤ', 'AIツカサ', 'AIツナグ', 'AIレイ', 'AIシオリ', 'AIリツ'],
  )
  const board = groupMembers(members, 'board')
  assert.equal(board.length, 5)
  assert.equal(
    board.find((e) => e.role === 'CEO'),
    ceo,
  )
  assert.equal(roleTitle(fixed[0]), '連絡官')
  assert.equal(roleTitle(retired), 'AIハヤト')
})

test('各名簿の名前・職務・登録名・所属・各IDと本部の担当範囲を検索できる', () => {
  const reviewer = {
    ...fixed.find((e) => e.role === '独立レビュー担当')!,
    agent: { name: 'va-ritsu', revision: 1 },
    entra: { tenantId: 'tenant', objectId: 'entra-id' },
  }
  for (const term of ['aiリツ', '独立レビュー', 'va-ritsu', '品質管理', reviewer.id, 'entra-id', '法務'])
    assert.ok(employeeMatches(reviewer, term, 'Vivant本部 · 品質管理'), term)
  assert.equal(employeeMatches(reviewer, 'tenant', 'Vivant本部'), false)
  assert.ok(employeeMatches(fixed[0], '連絡官', 'Vivant本部'))
  assert.equal(employeeMatches({ ...reviewer, scope: 'job' }, '法務', '業務'), false)
})

test('稼働中のAI社員は業務を担当するIDごとに数え、本部の品質確認・役員と待機中の社員は除外する', () => {
  const worker = { ...fixed[0], scope: 'job', role: '業務担当', id: crypto.randomUUID() }
  const run = (employee: Employee, state: AgentView['state'] = 'working'): AgentView => ({
    role: employee.role,
    id: crypto.randomUUID(),
    employeeId: employee.id,
    state,
    model: 'model',
    startedAt: '',
    turns: 1,
    limit: 2,
    tools: [],
  })
  const agents = [
    ...fixed.map((m) => run(m)),
    run(worker),
    run(worker),
    run({ ...worker, id: 'waiting' }, 'waiting'),
    run({ ...worker, id: 'released' }, 'released'),
  ]
  const active = { id: 'r', action: 'run', target: 'job', role: '業務担当', since: '', agents }
  assert.equal(activeAgentCount(active, [...fixed, worker]), 1)
  assert.equal(activeAgentCount({ ...active, agents: fixed.map((m) => run(m)) }, fixed), 0)
  assert.equal(
    activeAgentCount({ ...active, agents: [run(fixed.find((e) => e.role === 'ファクトチェッカー')!)] }),
    0,
  )
})

import { seedApproval, approvalEntry } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Conflict, openLedger } from './ledger.ts'
import { headquartersName, headquartersNames } from './headquarters.ts'
import { apply, initial, Invalid } from './platform.ts'
import type { Command, Session } from './schema.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
const model = {
  id: 'minutes',
  name: 'テスト',
  protocol: 'LLM',
  url: 'https://model.invalid/chat',
  model: 'test',
}
const steps = [
  { role: '作成', instruction: '議事録を起草する' },
  { role: '照合', instruction: '原文と照合する' },
  { role: '作成', instruction: '指摘を反映する' },
]

function mockModel(t: TestContext, respond = () => '会議の記録') {
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model]) })
  return t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, model.url)
    const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content)
    const content = payload.品質確認
      ? JSON.stringify({ status: 'pass', reason: '原資料と一致' })
      : respond()
    const message = { role: 'assistant', content }
    return Response.json({ choices: [{ finish_reason: 'stop', message }] })
  })
}

async function submit(db: DB, cmd: Command) {
  return apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, true)
}

async function draft(db: DB, text: string) {
  const entry = await submit(db, { action: 'commission', text })
  const target = entry.state.assignments[0].id
  await submit(db, { action: 'outcome', target, text: '合意事項の一覧' })
  await submit(db, { action: 'rules', target, text: '人が最終確認' })
  await submit(db, {
    action: 'source',
    target,
    index: 0,
    source: { name: '会議メモ', scope: '本文のみ', route: 'manual', endpoint: '', operation: '' },
  })
  await submit(db, { action: 'plan', target, model: model.id, steps })
  return target
}

async function members(db: DB, scope: string) {
  return (await db.directory.list()).filter((employee) => employee.scope === scope)
}

test('本部は初期登録し、委託先は承認時に職務単位で採用する。同名の職務でも業務間で社員IDを共有しない', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const fetch = mockModel(t)
  await db.change('init', 0, initial)
  const headquarters = await members(db, 'platform')
  assert.equal(headquarters.length, 12)
  assert.equal(new Set(headquarters.map((e) => e.name)).size, 12)
  for (const [role, name] of Object.entries(headquartersNames)) {
    const employee = headquarters.find((e) => e.role === role && e.status === 'active')
    assert.equal(employee?.name, name)
    assert.equal(headquartersName(role), name)
    assert.equal(await db.directory.resolve('platform', role), employee?.id)
  }
  assert.equal(headquartersName('照合担当'), '照合担当')
  assert.equal(headquartersName('constructor'), 'constructor')
  const first = await draft(db, '営業会議')
  const second = await draft(db, '開発会議')
  assert.deepEqual(await db.directory.list(), headquarters)
  await assert.rejects(submit(db, { action: 'run', target: first, text: '記録' }), Invalid)
  const seq = (await db.read())!.seq
  const approve = (target: string) => seedApproval(db, target, '承認-' + target, seq)
  // Fail the event insert after the roster has been updated. Neither side can commit on its own.
  await assert.rejects(
    db.change('承認-' + first, seq, (state) => {
      const entry = approvalEntry(state!, first, headquarters)
      return { ...entry, event: { ...entry.event, actor: null! } }
    }),
    { code: '23502' },
  )
  assert.deepEqual(await members(db, first), [])
  const [original, replay] = await Promise.all([approve(first), approve(first)])
  assert.deepEqual(replay, original)
  assert.equal(original.seq, seq + 1)
  await assert.rejects(approve(second), Conflict)
  assert.deepEqual(await members(db, second), [])
  await seedApproval(db, second)
  for (const scope of [first, second]) {
    const team = await members(db, scope)
    assert.equal(team.length, 2)
    assert.deepEqual(new Set(team.map((e) => e.role)), new Set(['作成', '照合']))
    assert.ok(team.every((e) => e.status === 'active'))
  }
  const all = await db.directory.list()
  assert.equal(all.length, headquarters.length + 4)
  assert.equal(new Set(all.map((e) => e.id)).size, all.length)
  assert.equal(new Set(all.map((e) => e.agent?.name)).size, all.length)
  for (const employee of all) {
    assert.deepEqual(employee.agent, { name: 'va-' + employee.id.replaceAll('-', ''), revision: 1 })
    assert.equal(employee.entra, undefined)
  }
  assert.ok(all.every((e) => e.id && Number.isFinite(Date.parse(e.createdAt))))
  assert.deepEqual(await members(db, 'platform'), headquarters)
  assert.equal(fetch.mock.callCount(), 0)
})

test('承認解除で全員を休止し、再承認時に同じ社員が復帰する。設計変更で外れた職務の履歴も残す', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const fetch = mockModel(t)
  await db.change('init', 0, initial)
  const target = await draft(db, '企画会議')
  const seq = (await db.read())!.seq
  const approve = () => seedApproval(db, target, '初回承認', seq)
  await approve()
  const team = await members(db, target)
  const writer = team.find((e) => e.role === '作成')
  const reviewer = team.find((e) => e.role === '照合')
  assert.ok(writer && reviewer)
  const suspended = await submit(db, { action: 'reopen', target })
  assert.deepEqual(await approve(), suspended)
  await assert.rejects(submit(db, { action: 'run', target, text: '記録' }), Invalid)
  await assert.rejects(db.directory.resolve(target, writer.role))
  assert.deepEqual(
    await members(db, target),
    team.map((e) => ({ ...e, status: 'suspended' })),
  )
  await seedApproval(db, target)
  assert.deepEqual(await members(db, target), team)
  assert.equal(await db.directory.resolve(target, writer.role), writer.id)
  await submit(db, { action: 'reopen', target })
  await submit(db, {
    action: 'plan',
    target,
    model: model.id,
    steps: [steps[0], { role: '校正', instruction: '誤字を直す' }],
  })
  assert.deepEqual(
    await members(db, target),
    team.map((e) => ({ ...e, status: 'suspended' })),
  )
  await seedApproval(db, target)
  const updated = await members(db, target)
  assert.equal(updated.length, 3)
  assert.deepEqual(
    updated.find((e) => e.role === '作成'),
    { ...writer, agent: { name: writer.agent!.name, revision: 2 } },
  )
  assert.deepEqual(
    updated.find((e) => e.role === '照合'),
    { ...reviewer, status: 'retired' },
  )
  const newcomer = updated.find((e) => e.role === '校正')
  assert.ok(newcomer && newcomer.status === 'active')
  assert.ok(team.every((e) => e.id !== newcomer.id))
  await assert.rejects(db.directory.resolve(target, reviewer.role))
  await submit(db, { action: 'reopen', target })
  await submit(db, { action: 'plan', target, model: model.id, steps })
  await seedApproval(db, target)
  const replacement = await db.directory.resolve(target, reviewer.role)
  assert.ok(replacement && !updated.some((e) => e.id === replacement))
  assert.deepEqual(
    (await members(db, target)).find((e) => e.id === reviewer.id),
    { ...reviewer, status: 'retired' },
  )
  assert.equal(fetch.mock.callCount(), 0)
})

test('組織デザイナーが同名の職務を提案しても、本部と実行チームの社員を混同しない', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const role = '組織デザイナー'
  const name = 'AIアオイ'
  const answers = [JSON.stringify([{ role, name, instruction: '会議の手順を整理する' }]), '進行案']
  mockModel(t, () => answers.shift()!)
  await db.change('init', 0, initial)
  const target = await draft(db, '進行案の作成')
  const designerId = await db.directory.resolve('platform', role)
  const proposal = await submit(db, { action: 'design', target, model: model.id })
  const designer = proposal.state.assignments[0].designAgents?.[0]
  assert.equal(designer?.employeeId, designerId)
  assert.equal(designer?.state, 'released')
  assert.deepEqual(await members(db, target), [])
  await seedApproval(db, target)
  const memberId = await db.directory.resolve(target, role)
  assert.notEqual(memberId, designerId)
  assert.equal((await members(db, target))[0].name, name)
  const completed = await submit(db, { action: 'run', target, text: '議事録' })
  assert.equal(completed.state.assignments[0].results[0].agents?.[0].employeeId, memberId)
  assert.equal(completed.state.assignments[0].results[0].agents?.[0].name, name)
  assert.equal(completed.state.assignments[0].results[0].steps[0].name, name)
  assert.equal(await db.directory.resolve('platform', role), designerId)
})

test('DBの再オープン後も社員IDと実行履歴を保持し、再実行では実行IDだけを更新する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-directory-'))
  const fetch = mockModel(t)
  let db = await openLedger<Session>({ dir })
  t.after(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  await db.change('init', 0, initial)
  const target = await draft(db, '定例会議')
  const approved = await seedApproval(db, target)
  const directory = await db.directory.list()
  const run = { action: 'run', target, text: '会議の記録' } as const
  const completed = await apply(db, run, '初回実行', approved.seq, true)
  await db.close()
  db = await openLedger<Session>({ dir })
  assert.deepEqual(await db.directory.list(), directory)
  assert.deepEqual(await apply(db, run, '初回実行', approved.seq, true), completed)
  const callsPerRun = steps.length + 2
  assert.equal(fetch.mock.callCount(), callsPerRun)
  const rerun = await submit(db, run)
  const results = rerun.state.assignments[0].results
  assert.equal(results.length, 2)
  const executionIds = new Set<string>()
  for (const result of results) {
    assert.equal(result.agents?.length, 2)
    for (const agent of result.agents!) {
      const employee = directory.find((e) => e.scope === target && e.role === agent.role)
      assert.ok(employee)
      assert.equal(agent.employeeId, employee.id)
      assert.deepEqual(agent.agent, employee.agent)
      assert.equal(agent.state, 'released')
      assert.ok(!directory.some((e) => e.id === agent.id))
      executionIds.add(agent.id)
    }
    for (const step of result.steps)
      assert.equal(step.id, result.agents!.find((a) => a.role === step.role)?.id)
  }
  assert.equal(executionIds.size, 4)
  assert.equal(fetch.mock.callCount(), 2 * callsPerRun)
  assert.deepEqual(await db.directory.list(), directory)

  // Bootstrapping an existing ledger must not re-enroll a team in the trash.
  assert.equal(rerun.state.portfolioInputs?.[target]?.text, run.text)
  const moved = await submit(db, { action: 'trashJob', target })
  assert.equal(moved.state.portfolioInputs?.[target], undefined)
  await db.close()
  db = await openLedger<Session>({ dir })
  assert.deepEqual(await db.read(), moved)
  await assert.rejects(db.directory.resolve(target, steps[0].role))
  const restored = await submit(db, { action: 'restoreJob', target })
  // Restoring work and results must not reintroduce discarded trial material.
  assert.deepEqual(restored.state, { ...rerun.state, portfolioInputs: {} })
  assert.deepEqual(await db.directory.list(), directory)
  assert.equal(fetch.mock.callCount(), 2 * callsPerRun)
})

test('担当本人の指示変更だけを新版にし、古い承認内容、停止中、台帳と異なる定義では実行しない', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const fetch = mockModel(t)
  await db.change('init', 0, initial)
  const target = await draft(db, '月例会議')
  const original = (await seedApproval(db, target)).state.assignments[0]
  const writer = await db.directory.binding(target, '作成', original)
  const reviewer = await db.directory.binding(target, '照合', original)
  await submit(db, { action: 'reopen', target })
  const changed = steps.map((s, index) => (index === 2 ? { ...s, instruction: '決定事項を整理する' } : s))
  await submit(db, { action: 'plan', target, steps: changed, model: model.id })
  await assert.rejects(db.directory.steps(original), Conflict)
  const approved = (await seedApproval(db, target)).state.assignments[0]
  assert.deepEqual(await db.directory.steps(approved), changed)
  assert.deepEqual(await db.directory.binding(target, '照合', approved), reviewer)
  assert.deepEqual(await db.directory.binding(target, '作成', approved), {
    employeeId: writer.employeeId,
    agent: { name: writer.agent.name, revision: 2 },
  })
  await assert.rejects(db.directory.steps(original), Conflict)
  await assert.rejects(db.directory.steps({ ...approved, model: '別モデル' }), Conflict)
  await assert.rejects(db.directory.binding(target, '作成', { ...approved, approved: false }), Conflict)
  await db.change('inconsistent', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    state.assignments[0].steps[2].instruction = '未承認の指示'
    return { ...initial(), state }
  })
  await assert.rejects(submit(db, { action: 'run', target, text: '入力' }), /経営ボード/)
  assert.equal(fetch.mock.callCount(), 0)
})

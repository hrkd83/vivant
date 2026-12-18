import test from 'node:test'
import assert from 'node:assert/strict'
import { runPortfolioLab } from './portfolio-lab.ts'

test('旧2業務と統合候補を実行し、全会一致時に旧5人を休止・新3人を登録して成果と検証を維持', async () => {
  const beforeFetch = globalThis.fetch
  const beforeEnv = process.env
  const result = await runPortfolioLab()
  assert.equal(globalThis.fetch, beforeFetch)
  assert.equal(process.env, beforeEnv)
  assert.equal(result.decision.approved, true)
  assert.equal(result.decision.votes.length, 5)
  assert.equal(new Set(result.decision.votes.map((v) => v.employeeId)).size, 5)
  assert.ok(result.decision.votes.every((v) => v.approve))
  assert.deepEqual(
    result.removed.map((s) => s.role),
    ['転記', '再抽出'],
  )
  assert.deepEqual(result.before.metrics, {
    jobs: 2,
    employees: 5,
    steps: 5,
    handoffs: 4,
    crossJobHandoffs: 1,
    turns: 5,
  })
  assert.deepEqual(result.after.metrics, {
    jobs: 1,
    employees: 3,
    steps: 3,
    handoffs: 2,
    crossJobHandoffs: 0,
    turns: 3,
  })
  assert.equal(result.before.output, result.after.output)
  assert.match(result.after.output, /要承認・未送信/)
  assert.match(result.after.output, /D-101.*\nD-103/)
  assert.doesNotMatch(result.after.output, /D-102/)
  const [team] = result.after.jobs
  assert.deepEqual(
    team.steps.map((s) => s.role),
    ['遅延抽出', '案内作成', '独立照合'],
  )
  assert.notEqual(team.steps[1].employeeId, team.steps[2].employeeId)
  const originalIDs = new Set(result.before.jobs.flatMap((j) => j.steps.map((s) => s.employeeId)))
  assert.equal(result.suspended, 5)
  assert.equal(result.created, 3)
  assert.ok(
    result.roster.every((e) =>
      originalIDs.has(e.id) ? e.status === 'suspended' : e.status === 'active' && e.scope === team.id,
    ),
  )
  assert.ok(result.checks.historyPreserved)
})

test('3回続けてCROが承認しないと、原票の共有許可が出るまで旧業務を維持し、統合先を作らない', async () => {
  const result = await runPortfolioLab('hold')
  assert.equal(result.decision.approved, false)
  assert.equal(result.decision.rounds.length, 3)
  for (const votes of result.decision.rounds) {
    const blocked = votes.filter((v) => !v.approve)
    assert.equal(votes.length, 5)
    assert.deepEqual(
      blocked.map((v) => v.role),
      ['CRO'],
    )
    assert.match(blocked[0].directive, /原票の共有許可/)
  }
  assert.match(result.decision.summary, /人間に判断/)
  assert.deepEqual(result.after, result.before)
  assert.equal(result.suspended, 0)
  assert.equal(result.created, 0)
  assert.ok(result.roster.every((e) => e.status === 'active'))
})

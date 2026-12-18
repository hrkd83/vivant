// Runs the real governance path on a disposable ledger. No simulated votes.
// The charter and optional evidence for the advisory committee are fictional.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { installLocalFoundry, readLocalFoundryKey, boardRoute } from '../server/ai-config.ts'
import { ensurePresetAssignments } from '../server/presetAssignments.ts'
import { createPresets } from '../server/presets.ts'
import { apply, initial } from '../server/platform.ts'
import { openLedger } from '../server/ledger.ts'
import { recordCharges, flushCharges } from '../server/usage.ts'
import { portfolioTargets } from '../server/portfolioOperations.ts'
import { fixtureNarrative } from './fixtures/board.ts'
import type { Session } from '../server/schema.ts'
const kind = process.argv[3]
const withEvidence = kind === 'advisory' && process.argv[4] === '--with-workload'
if (
  process.argv[2] !== '--real' ||
  process.argv.length !== (withEvidence ? 5 : 4) ||
  !['prices', 'catalog', 'daily', 'weekly', 'blog', 'advisory'].includes(kind) ||
  process.env.VIVANT_RUNTIME === 'azure'
)
  throw Error('有料のローカル検証には --real と対象の定例業務IDを指定してください。')
const profile = await readFile(localPaths().aiConfig, 'utf8')
const key = await readLocalFoundryKey(profile)
process.env.VIVANT_RUNTIME = 'local-container'
process.env.VIVANT_AI_CONFIG = ''
installLocalFoundry(profile, key)
assert.ok(boardRoute())
const db = await openLedger<Session>({ dir: 'memory://' })
recordCharges(db.usage.write)
let last = ''
const timer = setInterval(async () => {
  const s = (await db.read())?.state.active
  const step = [s?.action, s?.review?.round, s?.role, s?.review?.votes.length].join(' ')
  if (step !== last) console.log(step)
  last = step
}, 5000)
try {
  const routines = createPresets(db.presets)
  await routines.init()
  const { state } = await db.change('init', 0, () => {
    const data = initial()
    data.state.narrative = fixtureNarrative
    ensurePresetAssignments(data.state)
    // Dedicated verification of the complete board path, independent of factory authorization.
    for (const job of data.state.assignments) {
      job.approved = false
      delete job.presetApproval
      delete job.nextReviewAt
    }
    if (withEvidence) {
      // Records for the meeting to *read* only. No test agent is deployed for this
      // historical input, and no approval or opinion of the committee is seeded.
      const role = '前日受注の転記照合'
      const step = { role, instruction: '受注番号ごとに確定済みの金額と取引日を照合' }
      data.state.assignments.push({
        id: crypto.randomUUID(),
        title: '前日確定受注の日次集計',
        brief: '日次集計',
        outcome: '受注集計',
        rules: '参照のみ',
        model: '',
        approved: true,
        discussion: [],
        steps: [step],
        sources: [
          {
            name: '受注台帳から手動転記した前日確定分の一覧',
            scope: '確定分のみ',
            route: 'manual',
            endpoint: '',
            operation: '',
          },
        ],
        failedRuns: 4,
        results: Array.from({ length: 21 }, (_, i) => ({
          at: new Date(Date.now() - (i + 1) * 86_400_000).toISOString(),
          model: 'fixture',
          steps: [{ ...step, id: crypto.randomUUID(), output: '架空の集計記録' }],
        })),
      })
    }
    return data
  })
  const target = state.assignments.find((a) => a.presetId === kind)!.id
  const before = (await db.presets.read()).feeds
  const review = await apply(
    db,
    { action: 'approve', target },
    crypto.randomUUID(),
    (await db.read())!.seq,
    true,
  )
  const job = review.state.assignments.find((j) => j.id === target)!
  assert.deepEqual((await db.presets.read()).feeds, before)
  assert.equal(job.results.length, 0)
  const minute = (await db.priorMinutes(target))[0]
  console.log(
    '審議',
    JSON.stringify(
      minute?.rounds.map((r) => ({
        stage: r.stage,
        votes: r.votes.filter((v) => v.approve).length,
        feedback: r.votes.filter((v) => !v.approve).map((v) => [v.role, v.directive]),
        checks: r.trial?.quality?.map((c) => [c.role, c.status]),
        passed: r.trial?.passed,
      })),
    ),
  )
  if (job.approved) {
    assert.equal(job.board?.stage, 'post')
    const result = await apply(
      db,
      { action: 'run', text: '', target },
      crypto.randomUUID(),
      review.seq,
      true,
    )
    const completed = result.state.assignments.find((a) => a.id === target)!
    assert.equal(completed.results.length, 1)
    assert.equal(completed.results[0].quality?.length, 2)
    assert.ok(completed.results[0].quality.every((c) => c.status === 'pass'))
    if (kind === 'advisory') {
      const { validAdvisory } = await import('../server/advisory.ts')
      assert.ok(validAdvisory(completed, completed.results[0]))
      console.log(
        '接続提案の検討結果',
        JSON.stringify({
          votes: completed.results[0].advisory!.votes,
          candidate: completed.results[0].advisory!.candidate,
          at: completed.results[0].at,
          output: completed.results[0].steps.at(-1)!.output,
        }),
      )
    }
    assert.ok(!portfolioTargets(result.state).includes(target))
    assert.ok(completed.nextReviewAt)
    console.log(
      '通常実行',
      JSON.stringify({
        quality: completed.results[0].quality.map((c) => [c.role, c.status]),
        event: result.events[0]?.label,
        review: completed.nextReviewAt,
      }),
    )
  } else {
    assert.ok(job.lastReview && !job.candidate)
    console.log('人の判断待ち。自動実行なし。')
  }
} catch (error) {
  const job = (await db.read())?.state.assignments.find((j) => j.presetId === kind)
  const interrupted = job?.interruptedReview
  if (job?.lastQualityHold) {
    assert.equal(job.results.length, 0)
    console.log(
      '納品保留',
      JSON.stringify(job.lastQualityHold.quality.map((c) => [c.role, c.status, c.reason])),
    )
  }
  if (interrupted)
    console.log(
      '中断',
      JSON.stringify({
        issue: interrupted.issue,
        rounds: interrupted.rounds.map((r) => ({
          stage: r.stage,
          votes: r.votes.map((v) => [v.role, v.approve, v.directive]),
        })),
      }),
    )
  throw error
} finally {
  clearInterval(timer)
  await flushCharges()
  console.log('AI利用費概算', JSON.stringify((await db.usage.summary()).total))
  recordCharges()
  await db.close()
}

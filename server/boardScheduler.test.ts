import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { approvedView, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import {
  authorized,
  designDigest,
  portfolioInterval,
  qualityReviewersFor,
  reviewInterval,
  submissionDigest,
} from './boardPolicy.ts'
import { boardScheduler } from './boardScheduler.ts'
import { feedDueAt } from './presetWork.ts'
import { endpoints } from './gateway.ts'
import { openLedger } from './ledger.ts'
import { meetingReport } from './meetingReport.ts'
import { createOperations } from './operations.ts'
import type { apply } from './platform.ts'
import type { Assignment, PresetId, Result, Session } from './schema.ts'

const now = Date.parse('2030-04-01T15:01:00Z') // April 2 in Japan
const at = (time = now) => new Date(time).toISOString()
function assignment(id: string, presetId?: PresetId): Assignment {
  const job = approvedView({
    id,
    presetId,
    ...(presetId && { factCheck: { required: true, reason: '台帳の数値を照合' } }),
    brief: '業務の確認',
    model: aiTextId,
    rules: '原文のみ',
    outcome: '報告',
    sources: [],
    steps: [{ role: '集計', name: id === 'b' ? 'AIアキ' : 'AIナツ', instruction: '集計' }],
    results: [],
    approved: false,
    discussion: [],
  })
  job.nextReviewAt = at(now - 1)
  job.board!.at = at(now - reviewInterval)
  return job
}
function report(job: Assignment, time = now): Result {
  return {
    model: job.model,
    factCheck: job.factCheck,
    at: at(time),
    steps: [{ ...job.steps[0], id: 'work', output: '検査済みの議題' }],
    quality: qualityReviewersFor(job).map(({ 職務: role }) => ({
      role,
      status: 'pass',
      reason: '原文と一致',
      agent: {
        id: role,
        role,
        employeeId: role,
        state: 'released',
        outcome: 'completed',
        model: job.model,
        turns: 1,
        limit: 1,
        startedAt: at(time),
        tools: [],
        runtime: {
          name: 'Microsoft Agent Framework',
          version: 'test',
          pid: 1,
          sessionId: crypto.randomUUID(),
        },
      },
    })),
  }
}
const stateOf = (...assignments: Assignment[]): Session => ({
  assignments,
  chat: [],
  narrative: fixtureNarrative,
})

// The actual scheduler, ledger, approval policy, quality evidence and dates are
// exercised here. Only the model-backed command boundary is replaced.
async function fixture(t: TestContext, initial: Session) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  const ops = createOperations()
  const calls: string[] = []
  const fail = new Set<string>(),
    hold = new Set<string>()
  let clock = now
  await db.change('init', 0, () => ({
    state: initial,
    event: { action: 'init', target: 'platform', actor: 'Vivant', label: '初期化' },
  }))
  const execute: typeof apply = async (store, cmd, id, seq, consent) => {
    assert.ok('target' in cmd && cmd.target)
    const target = cmd.target
    assert.equal(consent, true)
    calls.push(cmd.action + ' ' + target)
    if (cmd.action === 'run') {
      assert.equal(cmd.text, '')
      if (fail.has(target)) throw Error('preflight failed')
    }
    return store.change(id, seq, (prev) => {
      const state = structuredClone(prev!)
      const job = state.assignments.find((j) => j.id === target)!
      delete job.boardQueue
      if (cmd.action === 'run') {
        job.presetAttemptAt = at(clock)
        // A scheduler test must not manufacture a published article. Stop at
        // the durable attempt marker; the publisher verifies real bylines.
        if (job.presetId === 'blog' || job.presetId === 'advisory')
          return { state, event: { action: 'interrupted', target, actor: 'Vivant', label: '執筆を中断' } }
        const result = report(job, clock)
        if (hold.has(target)) result.quality![0].status = 'revise'
        job.results.unshift({ ...result, reference: id })
      } else if (cmd.action === 'reviewBoard') job.nextReviewAt = at(clock + reviewInterval)
      else if (cmd.action === 'reviewPortfolio') state.nextPortfolioAt = at(clock + portfolioInterval)
      return { state, event: { action: cmd.action, target, actor: 'Vivant', label: '確認' } }
    })
  }
  let scheduler = boardScheduler(db, ops, execute)
  t.after(async () => {
    await scheduler.close()
    await ops.close()
    await db.close()
  })
  return {
    calls,
    fail,
    hold,
    read: async () => (await db.read())!.state,
    check(time = now) {
      clock = time
      return scheduler.check(clock)
    },
    async restart() {
      await scheduler.close()
      scheduler = boardScheduler(db, ops, execute)
    },
  }
}

test('当日かつ現行の議題だけを受理し、新しい失敗・検査不足・別の会社方針を拒否する', () => {
  const daily = assignment('agenda', 'daily')
  const state = stateOf(daily)
  daily.results = [report(daily)]
  const read = () => meetingReport(state, 'daily', now)
  assert.equal(read(), '検査済みの議題')
  assert.equal(meetingReport(state, 'weekly', now), undefined)
  daily.results[0].at = at(now - 120000)
  assert.equal(read(), undefined)
  daily.results = [report(daily, now - 5000)]
  daily.presetAttemptAt = at(now - 3000)
  assert.equal(read(), undefined)
  delete daily.presetAttemptAt
  daily.lastQualityHold = { at: at(), quality: [] }
  assert.equal(read(), undefined)
  delete daily.lastQualityHold
  daily.results[0].quality!.pop()
  assert.equal(read(), undefined)
  daily.results = [report(daily)]
  daily.results[0].quality![1].status = 'insufficient'
  assert.equal(read(), undefined)
  daily.results = [report(daily)]
  daily.board!.charter = 2
  assert.equal(read(), undefined)
  daily.board!.charter = 1
  daily.rules = '無承認の変更'
  assert.equal(read(), undefined)
})

test('6業務の定期実行を分離し、日次議題は1回だけ作成して定例業務自身を含め全業務を点検', async (t) => {
  const presets = (['prices', 'catalog', 'daily', 'weekly', 'blog', 'advisory'] as const).map((id) =>
    assignment(id, id),
  )
  const f = await fixture(t, stateOf(...presets, assignment('a')))
  await Promise.all([f.check(), f.check()])
  await f.restart()
  await f.check()
  assert.deepEqual(
    f.calls.filter((c) => c.startsWith('run')),
    ['run prices', 'run catalog', 'run daily', 'run blog', 'run advisory'],
  )
  assert.deepEqual(
    f.calls.filter((c) => c.startsWith('reviewBoard')).sort(),
    ['a', 'prices', 'catalog', 'daily', 'weekly', 'blog', 'advisory']
      .map((id) => 'reviewBoard ' + id)
      .sort(),
  )
  assert.equal(f.calls.length, 12)
  assert.equal(meetingReport(await f.read(), 'daily', now), '検査済みの議題')
  await f.check(now + reviewInterval - 60_001)
  assert.equal(f.calls.length, 12)
  await f.check(now + reviewInterval - 60_000)
  assert.deepEqual(f.calls.slice(12), ['run blog'])
  await f.check(now + reviewInterval)
  assert.equal(f.calls.length, 23)
})

test('接続改善会議は委託直後に初回、以降は7日ごと。再起動で重複せず、再編会議の開催条件と独立する', async (t) => {
  const advisory = assignment('advisory', 'advisory')
  const f = await fixture(t, stateOf(advisory))
  await f.check()
  await f.restart()
  await f.check(now + portfolioInterval - 1)
  assert.deepEqual(f.calls, ['run advisory'])
  await f.check(now + portfolioInterval)
  assert.deepEqual(f.calls, ['run advisory', 'run advisory'])
  advisory.approved = false
  assert.equal(feedDueAt(advisory), undefined)
})

test('経営ブログの発行予定は初回承認直後、掲載後は実際の掲載日の翌日0時。停止期間のバックナンバーは作らない', () => {
  const blog = assignment('blog', 'blog')
  assert.equal(feedDueAt(blog), blog.board!.at)
  blog.presetAttemptAt = '2030-04-01T14:59:00.000Z'
  assert.equal(feedDueAt(blog), '2030-04-01T15:00:00.000Z')
  blog.results = [report(blog, now)]
  assert.equal(feedDueAt(blog), '2030-04-02T15:00:00.000Z')
  blog.presetAttemptAt = '2030-04-08T15:03:00.000Z'
  assert.equal(feedDueAt(blog), '2030-04-09T15:00:00.000Z')
  blog.approved = false
  assert.equal(feedDueAt(blog), undefined)
})

test('経営ブログは未承認時に発行しない。日次会議がなくても実行し、失敗した日本時間当日は自動再送しない', async (t) => {
  const idle = assignment('not-approved', 'blog')
  idle.approved = false
  const draft = await fixture(t, stateOf(idle))
  await draft.check()
  assert.deepEqual(draft.calls, [])

  const f = await fixture(t, stateOf(assignment('blog', 'blog')))
  f.fail.add('blog')
  await f.check()
  f.fail.clear()
  await f.restart()
  const nextMidnight = now + reviewInterval - 60_000
  await f.check(nextMidnight - 1)
  assert.deepEqual(f.calls, ['run blog'])
  await f.check(nextMidnight)
  await f.restart()
  await f.check(nextMidnight + reviewInterval - 1)
  assert.deepEqual(f.calls, ['run blog', 'run blog'])
})

test('初期設定を中断しても通常業務の明示申請を処理し、定例の審議・実行と自動点検は開始しない', async (t) => {
  const catalog = assignment('catalog', 'catalog')
  const job = assignment('manual')
  for (const j of [catalog, job]) {
    j.approved = false
    j.boardQueue = 'launch'
    j.queueDigest = submissionDigest(j, endpoints())
  }
  const state = stateOf(catalog, assignment('prices', 'prices'), assignment('daily', 'daily'), job)
  state.setup = {}
  const f = await fixture(t, state)
  await f.check()
  await f.restart()
  await f.check(now + reviewInterval)
  assert.deepEqual(f.calls, ['approve manual'])
  assert.equal((await f.read()).assignments[0].boardQueue, 'launch')
})

test('単価・カタログ未承認でも日次の承認は独立し、審議キューの明示依頼を先に処理する', async (t) => {
  const prices = assignment('prices', 'prices'),
    catalog = assignment('catalog', 'catalog')
  prices.approved = catalog.approved = false
  catalog.boardQueue = 'launch'
  catalog.queueDigest = submissionDigest(catalog, endpoints())
  const f = await fixture(t, stateOf(prices, catalog, assignment('daily', 'daily'), assignment('a')))
  await f.check()
  assert.deepEqual(f.calls, ['approve catalog', 'run daily', 'reviewBoard a', 'reviewBoard daily'])
})

test('未承認または欠けた会議を他の定例業務の実行で代行しない', async (t) => {
  const daily = assignment('daily', 'daily')
  daily.approved = false
  const f = await fixture(t, stateOf(assignment('prices', 'prices'), daily, assignment('a')))
  await f.check()
  assert.deepEqual(f.calls, ['run prices'])
})

test('議題の品質不合格と開始前失敗を再送しない。再起動後も当日中は保持し翌日再開', async (t) => {
  const f = await fixture(
    t,
    stateOf(assignment('prices', 'prices'), assignment('daily', 'daily'), assignment('a')),
  )
  f.hold.add('daily')
  f.fail.add('prices')
  await f.check()
  await f.restart()
  await f.check(now + 60000)
  assert.deepEqual(f.calls, ['run prices', 'run daily'])
  const state = await f.read()
  assert.ok(state.assignments.every(authorized))
  assert.equal(state.assignments[0].presetAttemptAt, at())
  f.hold.clear()
  f.fail.clear()
  await f.check(now + reviewInterval)
  assert.deepEqual(f.calls.slice(2), [
    'run prices',
    'run daily',
    'reviewBoard prices',
    'reviewBoard a',
    'reviewBoard daily',
  ])
})

test('週次会議は2業務が対象かつ週次議題の品質合格後のみ。日次の未承認は影響しない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const route = { resource: 'test-only', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: {
        text: 'test-only/gpt-6-luna',
        voice: 'test-only/gpt-live-1',
        sol: 'test-only/gpt-6.1-sol',
      },
    }),
    'fake-account-key-for-tests-only',
  )
  t.after(() => initAIConfig())
  const daily = assignment('daily', 'daily')
  daily.approved = false
  const weekly = assignment('weekly', 'weekly'),
    a = assignment('a'),
    b = assignment('b')
  const state = stateOf(daily, weekly, a, b)
  state.nextPortfolioAt = at()
  state.portfolioInputs = {}
  for (const job of [a, b]) {
    job.results = [report(job, now - reviewInterval)]
    state.portfolioInputs[job.id] = {
      at: job.results[0].at,
      digest: designDigest(job),
      text: '手渡し資料',
      references: [],
    }
  }
  const f = await fixture(t, state)
  f.hold.add('weekly')
  await f.check()
  await f.check()
  assert.deepEqual(f.calls, ['run weekly'])
  f.hold.clear()
  await f.check(now + reviewInterval)
  await f.check(now + reviewInterval)
  assert.deepEqual(f.calls, ['run weekly', 'run weekly', 'reviewPortfolio a'])
})

test('従来組織に定例業務がない場合は従来通り日次点検する', async (t) => {
  const f = await fixture(t, stateOf(assignment('a')))
  await f.check()
  assert.deepEqual(f.calls, ['reviewBoard a'])
})

test('プラグインで組織用モデルが停止中は既存の承認や再審議の予約を保ち、自動実行・失敗記録は発生しない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  initAIConfig()
  t.after(() => initAIConfig())
  const catalog = assignment('catalog', 'catalog')
  const blog = assignment('blog', 'blog')
  blog.approved = false
  blog.boardQueue = 'launch'
  blog.queueDigest = submissionDigest(blog, endpoints())
  const state = stateOf(catalog, blog)
  state.modelGrants = []
  const f = await fixture(t, state)
  await f.check()
  assert.deepEqual(f.calls, [])
  assert.deepEqual((await f.read()).assignments, state.assignments)
})

test('導入後に会社と利用モデルが揃うと開始審議なしで初回定例を起動し、取得済みの台帳は翌日まで再取得しない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const { ensurePresetAssignments } = await import('./presetAssignments.ts')
  const route = { resource: 'test-only', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: {
        text: 'test-only/gpt-6-luna',
        voice: 'test-only/gpt-live-1',
        sol: 'test-only/gpt-6.1-sol',
      },
    }),
    'fake-account-key-for-tests-only',
  )
  t.after(() => initAIConfig())
  const state = stateOf()
  const roster = assignment('test').board!.votes.map(({ role, employeeId, revision }) => ({
    role,
    employeeId,
    revision,
  }))
  ensurePresetAssignments(state, roster)
  const time = Date.now()
  const task = (id: PresetId) => state.assignments.find((j) => j.presetId === id)!
  task('catalog').presetBootstrapAt = new Date(time).toISOString()
  const f = await fixture(t, state)
  await f.check(time)
  await f.restart()
  await f.check(time)
  assert.deepEqual(
    f.calls,
    ['prices', 'blog', 'advisory'].map((id) => 'run ' + task(id as PresetId).id),
  )
})

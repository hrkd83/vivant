import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import { deliberate } from './board.ts'
import { authorized, canSubmit, designDigest, qualityReviewersFor, seats } from './boardPolicy.ts'
import { isNewEmployeeName } from './employeeNames.ts'
import { endpoints } from './gateway.ts'
import { boardNames } from './headquarters.ts'
import { openLedger } from './ledger.ts'
import { makeNarrative } from './narrative.ts'
import { apply, checkReady, Invalid } from './platform.ts'
import { portfolioTargets } from './portfolioOperations.ts'
import { ensurePresetAssignments, guardPresetCommand, presetSeats } from './presetAssignments.ts'
import type { Command, Session } from './schema.ts'
import { conversations, resolveThread, threadIdFor } from './threads.ts'

function local(t: TestContext, configure = true) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  initAIConfig()
  t.after(() => initAIConfig())
  const bind = () => {
    const route = { resource: 'preset-test', keyResourceGroup: 'test-group' }
    installLocalFoundry(
      JSON.stringify({
        text: { ...route, deployment: 'gpt-6-luna' },
        voice: { ...route, deployment: 'gpt-live-1' },
        organization: {
          text: 'preset-test/gpt-6-luna',
          voice: 'preset-test/gpt-live-1',
          sol: 'preset-test/gpt-6.1-sol',
        },
      }),
      'fake-key-for-preset-assignment-tests',
    )
  }
  if (configure) bind()
  return bind
}

function prepared(): Session {
  const state: Session = {
    assignments: [],
    chat: [],
    narrative: makeNarrative(
      {
        mission: '点検',
        vision: '安全',
        values: '信頼',
        story: '事業開始',
        priorities: '品質',
        boundaries: '公開禁止',
      },
      1,
    ),
  }
  ensurePresetAssignments(state)
  return state
}

test('定例6件を製品承認で登録し、設定後の再起動で組織接続のみ補完。投票・外部通信・二重登録なし', async (t) => {
  const bind = local(t, false)
  const network = t.mock.method(globalThis, 'fetch', () => {
    throw Error('通信禁止')
  })
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  const state: Session = {
    assignments: [],
    chat: [],
    threads: [{ id: 't-existing', title: '相談', discussion: [] }],
  }
  assert.equal(ensurePresetAssignments(state), true)
  assert.deepEqual(state.assignments.map((j) => j.presetId).sort(), [
    'advisory',
    'blog',
    'catalog',
    'daily',
    'prices',
    'weekly',
  ])
  assert.equal(new Set(state.assignments.map((j) => j.steps[0].name)).size, 6)
  const blog = state.assignments.find((job) => job.presetId === 'blog')!
  assert.equal(blog.title, '経営ブログの発行')
  assert.equal(blog.steps[0].name, 'AIフミ')
  assert.equal(blog.valueGroup?.id, 'vivant-transparency')
  assert.equal(state.assignments.filter((j) => j.valueGroup?.id === 'vivant-operations').length, 5)
  const advice = state.assignments.find((job) => job.presetId === 'advisory')!
  assert.equal(advice.title, '外部接続の改善提案会議')
  assert.equal(advice.steps[0].name, 'AIリン')
  assert.match(advice.rules, /権限付与.*禁止/)
  assert.match(blog.rules, /隔離試行では掲載しない/)
  for (const job of state.assignments) {
    assert.equal(job.model, '')
    assert.equal(canSubmit(job, endpoints()), false)
    assert.throws(() => guardPresetCommand(state, { action: 'approve', target: job.id }), Invalid)
    assert.equal(job.approved, true)
    assert.ok(job.presetApproval)
    assert.equal(job.board, undefined)
    assert.equal(authorized(job), false)
    assert.equal(job.boardQueue, undefined)
    assert.deepEqual(job.results, [])
    assert.equal(job.factCheck?.required, true)
    assert.deepEqual(
      qualityReviewersFor(job).map((q) => q.担当),
      ['AIシオリ', 'AIリツ'],
    )
    assert.deepEqual(
      job.sources.map((s) => [s.route, s.endpoint, s.operation]),
      [['manual', '', '']],
    )
    assert.equal(job.steps.length, 1)
    assert.ok(isNewEmployeeName(job.steps[0].name))
    const thread = threadIdFor(state, job)
    assert.notEqual(thread, job.id)
    assert.equal(resolveThread(state, thread)?.job, job)
    assert.equal(resolveThread(state, thread)?.meta?.title, job.title)
    assert.equal(resolveThread(state, job.id), undefined)
  }
  assert.equal(conversations(state).length, 8)
  assert.equal(ensurePresetAssignments(state), false)
  await db.change('init', 0, () => ({
    state,
    event: { actor: 'Vivant', action: 'init', target: 'platform', label: '登録' },
  }))
  const { state: after, seq } = (await db.read())!
  assert.deepEqual(after, state)
  bind()
  const first = after.assignments[0]
  const thread = threadIdFor(after, first)
  const overwrite: Command[] = [
    { action: 'trashJob', target: first.id },
    { action: 'design', target: first.id, model: aiTextId },
    {
      action: 'intake',
      target: thread,
      model: aiTextId,
      memoryEpoch: 0,
      handoffThrough: 1,
      reviewed: true,
    },
  ]
  for (const cmd of overwrite)
    await assert.rejects(apply(db, cmd, crypto.randomUUID(), seq, true), /定例業務の削除や設計/)
  assert.equal((await db.read())!.seq, seq)
  assert.equal(ensurePresetAssignments(after), true)
  for (const job of after.assignments) {
    assert.equal(job.model, aiTextId)
    checkReady(job, endpoints())
    assert.equal(canSubmit(job, endpoints()), true)
    assert.equal(job.approved, true)
    assert.ok(job.presetApproval)
    assert.equal(job.board, undefined)
    assert.equal(authorized(job), false)
  }
  after.assignments[0].steps[0].instruction = '審議で改善した手順'
  const unchanged = structuredClone(after)
  assert.equal(ensurePresetAssignments(after), false)
  assert.deepEqual(after, unchanged)
  assert.equal(network.mock.callCount(), 0)
})

test('4件がある組織にブログと改善提案会議の2業務と専用スレッドを追加。週次の古い件数は未審議のときだけ修正', (t) => {
  local(t)
  for (const submitted of [true, false]) {
    const state = prepared()
    const advisory = state.assignments.pop()!
    const blog = state.assignments.pop()!
    assert.equal(advisory.presetId, 'advisory')
    assert.equal(blog.presetId, 'blog')
    state.threads = state.threads!.filter(
      (thread) => thread.jobId !== blog.id && thread.jobId !== advisory.id,
    )
    const weekly = state.assignments.find((job) => job.presetId === 'weekly')!
    weekly.approved = false
    delete weekly.presetApproval
    delete weekly.nextReviewAt
    weekly.sources[0].scope = weekly.sources[0].scope.replace('定例業務は', '定例業務4件は')
    if (submitted) weekly.boardQueue = 'launch'
    const digest = designDigest(weekly)
    const original = state.assignments.map((j) => j.id)
    assert.equal(ensurePresetAssignments(state), true)
    assert.deepEqual(
      state.assignments.slice(0, 4).map((j) => j.id),
      original,
    )
    assert.equal(state.assignments.filter((job) => job.presetId === 'blog').length, 1)
    assert.equal(state.assignments.filter((job) => job.presetId === 'advisory').length, 1)
    assert.equal(state.threads.length, 6)
    assert.equal(digest === designDigest(weekly), submitted)
    assert.equal(ensurePresetAssignments(state), false)
  }
})

test('既存の経営ブログの保留案とスレッドを残して改善提案会議だけ追加する', (t) => {
  local(t)
  const state = prepared()
  const advisory = state.assignments.pop()!
  state.threads = state.threads!.filter((thread) => thread.jobId !== advisory.id)
  const blog = state.assignments.find((job) => job.presetId === 'blog')!
  blog.approved = false
  delete blog.presetApproval
  delete blog.nextReviewAt
  blog.lastReview = {
    id: 'held-blog',
    at: new Date().toISOString(),
    kind: 'launch',
    status: 'held',
    votes: [],
    agents: [],
    fingerprint: designDigest(blog),
    metrics: { runs: 0, failed: 0, turns: 0, employees: 0 },
  }
  const before = structuredClone(state)
  assert.equal(ensurePresetAssignments(state), true)
  assert.deepEqual(state.assignments.slice(0, -1), before.assignments)
  assert.deepEqual(state.threads.slice(1), before.threads)
  assert.equal(state.assignments.at(-1)?.presetId, 'advisory')
  assert.equal(ensurePresetAssignments(state), false)
})

test('業務ID・スレッドID・空白付きIDのいずれも編集を通さず、相談・試行・通常実行・再審議を許可', (t) => {
  local(t)
  const state = prepared()
  for (const job of state.assignments) {
    const thread = threadIdFor(state, job)
    const human = {
      action: 'humanDecision',
      target: job.id,
      decision: 'held',
      accept: true,
      reason: '再検討',
    } as const
    for (const target of [job.id, thread, ' ' + job.id + ' ']) {
      const blocked: Command[] = [
        { action: 'trashJob', target },
        { action: 'rules', target, text: '変更' },
        { action: 'outcome', target, text: '変更' },
        { action: 'plan', target, steps: job.steps, model: 'other' },
        {
          action: 'source',
          target,
          source: { ...job.sources[0], route: 'API', endpoint: 'other' },
          index: 0,
        },
        { action: 'remove', target, index: 0 },
        { action: 'design', target, model: aiTextId },
        { action: 'intake', target, model: aiTextId, reviewed: true, handoffThrough: 10 },
        { action: 'nameJob', target },
        { action: 'nameTeam', target },
        { action: 'renameThread', target, title: '変更' },
        { ...human, target, edit: true },
      ]
      for (const cmd of blocked) assert.throws(() => guardPresetCommand(state, cmd), Invalid, cmd.action)
    }
    const allowed: Command[] = [
      { action: 'approve', target: job.id },
      { action: 'trial', target: job.id, text: '', decision: 'pre' },
      { action: 'reviewBoard', target: job.id },
      { action: 'reopen', target: job.id },
      { action: 'run', target: job.id, text: '' },
      { action: 'chat', target: thread, model: aiTextId, text: '先日の点検状況は？' },
      { action: 'forget', target: thread, model: aiTextId, memoryEpoch: 1 },
      { action: 'archiveThread', target: thread, archived: true },
      human,
      { ...human, accept: false },
      { action: 'trashJob', target: 'another-job' },
    ]
    for (const cmd of allowed) assert.doesNotThrow(() => guardPresetCommand(state, cmd), cmd.action)
  }
})

test('審議でデザイナーが事実照合の省略を提案しても定例業務はAIシオリを必須にして再審議', async (t) => {
  local(t)
  const state = prepared()
  const job = state.assignments[0]
  job.approved = false
  delete job.presetApproval
  delete job.nextReviewAt
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  let redesigned = false
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { 担当: role, 審議資料: agenda } = JSON.parse(JSON.parse(String(init.body)).input)
    const answer = (value: unknown) =>
      Response.json({
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(value) }],
          },
        ],
      })
    if (role === '接続設計担当') return answer({ reason: '提供された資料のみ' })
    if (role === '分析担当') return answer({ summary: '点検報告の手順を確認' })
    if (role === '業務デザイナー') {
      redesigned = true
      return answer({
        instructions: ['根拠を記載する'],
        factCheck: { required: false, reason: '不要と誤判定' },
      })
    }
    if (role === '組織デザイナー') {
      assert.equal(agenda.改善後の事実照合の計画.required, true)
      return answer({ staff: { step_1: 'member_1' }, additions: [] })
    }
    if (role === 'CEO' && !agenda.審議)
      return answer({ role: 'CRO', action: 'keep', principle: '事実確認', why: '正確性' })
    const reject = role === 'CRO' && !redesigned
    return answer({
      approve: !reject,
      reason: '根拠を確認',
      risk: reject ? '説明不足' : '',
      directive: reject ? '根拠を明記' : '',
      remedy: reject ? 'redesign' : 'none',
    })
  })
  const result = await deliberate({
    id: crypto.randomUUID(),
    state,
    job,
    resolve: db.headquarters,
    periodic: false,
    endpoints: endpoints(),
    signal: new AbortController().signal,
    prior: [],
    references: [],
    normalize: (steps) => steps,
    progress: async () => {},
  })
  assert.equal(redesigned, true)
  assert.equal(result.decisions.length, 2)
  assert.equal(result.pending?.decision.proposal?.factCheck?.required, true)
  assert.equal(result.job.approved, false)
})

test('承認・実績・直近入力が揃っても定例業務だけは週次の再編候補に含めない', (t) => {
  local(t)
  const state = prepared()
  const ordinary = {
    ...structuredClone(state.assignments[0]),
    presetId: undefined,
    id: crypto.randomUUID(),
  }
  state.assignments.push(ordinary)
  const at = new Date().toISOString()
  state.portfolioInputs = {}
  for (const job of state.assignments) {
    const digest = designDigest(job)
    job.approved = true
    job.board = {
      id: crypto.randomUUID(),
      at,
      kind: 'health',
      stage: 'monitor',
      status: 'approved',
      charter: 1,
      fingerprint: digest,
      agents: [],
      metrics: { runs: 1, failed: 0, turns: 1, employees: 1 },
      votes: seats.map((role) => ({
        role,
        name: boardNames[role],
        employeeId: crypto.randomUUID(),
        revision: 1,
        approve: true,
        reason: '確認済み',
        directive: '',
      })),
    }
    job.results = [{ at, model: job.model, steps: [{ ...job.steps[0], id: 'run', output: '点検報告' }] }]
    state.portfolioInputs[job.id] = { at, digest, text: '資料', references: [] }
    assert.equal(authorized(job), true)
  }
  assert.deepEqual(portfolioTargets(state), [ordinary.id])
})

test('旧環境では未提出の標準設計だけ製品承認に移行し、保留・変更・停止・中断は復活させない', async (t) => {
  local(t)
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  const roster = await presetSeats(db.headquarters)
  const state = prepared()
  const [clean, edited, stopped, queued, held, failed] = state.assignments
  for (const job of state.assignments) {
    job.approved = false
    if (job !== stopped) delete job.presetApproval
    delete job.nextReviewAt
  }
  edited.steps[0].instruction += '。独自の要件'
  queued.boardQueue = 'launch'
  held.lastReview = {
    id: 'held',
    status: 'held',
    at: new Date().toISOString(),
    fingerprint: designDigest(held),
    kind: 'launch',
    votes: [],
    agents: [],
    metrics: { runs: 0, failed: 0, turns: 0, employees: 0 },
  }
  failed.interruptedReview = { at: new Date().toISOString(), issue: '通信エラー', rounds: [] }
  const protectedJobs = structuredClone(state.assignments.slice(1))
  assert.equal(ensurePresetAssignments(state, roster), true)
  assert.equal(authorized(clean), true)
  assert.equal(clean.board, undefined)
  assert.deepEqual(clean.presetApproval?.seats, roster)
  assert.equal(ensurePresetAssignments(state, roster), false)
  assert.deepEqual(state.assignments.slice(1), protectedJobs)
  assert.ok(state.assignments.slice(1).every((job) => !authorized(job)))
  // The shipped design is an independent invariant, not just a digest.
  for (const change of [
    { presetId: undefined },
    { steps: [{ ...clean.steps[0], instruction: '別の依頼' }] },
    { sources: [{ ...clean.sources[0], endpoint: '別の送信先' }] },
    { factCheck: { required: false, reason: '省略' } },
    { title: '別業務' },
    { model: 'other' },
  ]) {
    const altered = { ...structuredClone(clean), ...change }
    altered.presetApproval!.fingerprint = designDigest(altered)
    assert.equal(authorized(altered), false)
  }
  const broken = structuredClone(clean)
  broken.presetApproval!.seats.pop()
  assert.equal(authorized(broken), false)
  initAIConfig()
  assert.equal(authorized(clean), false)
})

test('公式候補を先に取得した場合、利用許可を追加してもその日は同じ定例業務を重ねて実行しない', async (t) => {
  const bind = local(t, false)
  const { feedDueAt } = await import('./presetWork.ts')
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  const roster = await presetSeats(db.headquarters)
  const state = prepared()
  const job = state.assignments.find((j) => j.presetId === 'catalog')!
  job.presetBootstrapAt = '2030-02-01T01:02:03.000Z'
  assert.equal(feedDueAt(job), undefined)
  bind()
  assert.equal(ensurePresetAssignments(state, roster), true)
  assert.equal(authorized(job), true)
  assert.equal(feedDueAt(job), '2030-02-02T01:02:03.000Z')
  assert.equal(ensurePresetAssignments(state, roster), false)
})

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { fixtureNarrative } from '../scripts/fixtures/board.ts'
import { agentNameFor, type EmployeeBinding } from './agentTypes.ts'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import { runAssignmentTrial, TrialExecutionFailure } from './assignmentTrial.ts'
import { measuredRun, responseComparison, verifiedBaseline } from './trialComparison.ts'
import { hashFields } from './recurring.ts'
import { limits } from './limits.ts'
import type { AgentView } from './agentTypes.ts'
import { localSessions } from './hostedSessions.ts'
import { compareProposal } from './portfolioTrial.ts'
import { trialRoster } from './portfolioRoster.ts'
import { reviewedVersion } from './portfolioPlan.ts'
import { designDigest, seats } from './boardPolicy.ts'
import { boardNames } from './headquarters.ts'
import type { Assignment, BoardDecision, ExecutionChoice, PendingPortfolio, Result } from './schema.ts'

function fixture(t: TestContext, sol = false, routed = false, fixed?: string) {
  const model = {
    id: 'draft',
    name: '整形',
    protocol: 'LLM',
    url: 'https://writer.invalid/model',
    model: 'draft',
  }
  const reference = { id: 'notebook', name: '台帳', protocol: 'API', url: 'https://source.invalid/memo' }
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_ENDPOINTS: JSON.stringify([model, reference]),
  })
  if (sol) {
    const route = { resource: 'trial-test', keyResourceGroup: 'test-group' }
    installLocalFoundry(
      JSON.stringify({
        text: { ...route, deployment: 'gpt-6-luna' },
        voice: { ...route, deployment: 'gpt-live-1' },
        ...(routed && {
          executionModels: ['gpt-6-luna', 'gpt-6.1-sol'],
          decision: { ...route, deployment: 'decision-1-1' },
        }),
        organization: {
          text: 'trial-test/gpt-6-luna',
          voice: 'trial-test/gpt-live-1',
          sol: 'trial-test/gpt-6.1-sol',
        },
      }),
      'fake-trial-test-key-for-local-tests',
    )
    t.after(() => initAIConfig())
  }
  const job: Assignment = {
    id: crypto.randomUUID(),
    brief: '会議報告',
    outcome: '文書の決定事項',
    rules: '送信しない',
    model: sol ? aiTextId : model.id,
    sources: [
      { name: '原文', route: 'manual', scope: '会議', operation: '', endpoint: '' },
      { name: '台帳', route: 'API', scope: '会議', operation: 'GET /memo', endpoint: reference.id },
    ],
    steps: [{ name: 'AIアオ', role: '決定抽出', instruction: '原文から決定事項を拾う' }],
    approved: false,
    discussion: [{ question: '別の相談', answer: '別の回答', model: model.id }],
    results: [],
  }
  const roster = new Map<string, EmployeeBinding>()
  for (const role of [...seats, '分析担当', 'ファクトチェッカー', '独立レビュー担当']) {
    const employeeId = crypto.randomUUID()
    roster.set(role, { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } })
  }
  const pre: BoardDecision = {
    id: crypto.randomUUID(),
    stage: 'pre',
    kind: 'launch',
    at: new Date().toISOString(),
    charter: 1,
    status: 'approved',
    fingerprint: designDigest(job),
    agents: [],
    metrics: { runs: 0, failed: 0, turns: 0, employees: 1 },
    votes: seats.map((role) => ({
      role,
      name: boardNames[role],
      employeeId: roster.get(role)!.employeeId,
      revision: 1,
      approve: true,
      reason: '試行して原文と比較',
      directive: '',
    })),
  }
  const input = {
    at: new Date().toISOString(),
    digest: designDigest(job),
    text: '架空の会議原文',
    references: [{ source: '台帳', text: '凍結済み資料' }],
  }
  const state = { assignments: [job], narrative: fixtureNarrative, chat: [] }
  const controller = new AbortController()
  const trial = {
    job,
    pre,
    state,
    input,
    attempt: 1,
    signal: controller.signal,
    resolve: async (role: string) => {
      assert.ok(roster.has(role), '本番の業務担当を解決できない')
      return roster.get(role)!
    },
    progress: async () => {},
  }
  const calls: string[] = []
  const decisions: string[] = []
  const models: [string, string][] = []
  const outcome: { status: string; reason: string; remedy?: string } = { status: 'met', reason: '抜けなし' }
  const quality = { ファクトチェッカー: 'pass', 独立レビュー担当: 'pass' }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://trial-test.services.ai.azure.com/providers/microsoft/v1/systemone') {
      const { state, questions } = JSON.parse(String(init.body))
      assert.deepEqual(state, { evidence: '確認した条件' })
      assert.deepEqual(Object.keys(questions), ['route'])
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: { route: { choice: decisions.shift() } },
      })
    }
    assert.equal(url, sol ? 'https://trial-test.openai.azure.com/openai/v1/responses' : model.url)
    const body = JSON.parse(String(init.body))
    const payload = sol ? body.input : body.messages[1].content
    calls.push(payload)
    const task = JSON.parse(payload)
    const draft = (task.補足?.品質指摘への対応 && fixed) || '候補下書き'
    const check = task.担当 === '分析担当'
    const review = task.品質確認 && {
      status:
        fixed && task.品質確認.確認対象 === fixed ? 'pass' : quality[task.担当 as keyof typeof quality],
      reason: '行番号と照合',
    }
    if (sol) {
      models.push([body.model, body.reasoning.effort])
      if (!routed || check) {
        assert.equal(body.model, check ? 'gpt-6.1-sol' : 'gpt-6-luna')
        assert.equal(body.reasoning.effort, check ? 'high' : 'low')
      }
      if (check) {
        const schema = body.text.format.schema
        assert.ok(schema.required.includes('remedy'))
        assert.deepEqual(schema.properties.remedy.enum, ['none', 'redesign', 'input', 'measurement'])
      }
      const comparison = task.審議資料?.比較試行 && {
        pass: true,
        reason: '原資料と一致',
        remedy: 'none',
        coverage: [{ original: 1, preserved: true, evidence: '確認済' }],
        conditions: Object.fromEntries(seats.map((seat) => [seat, { status: 'met', evidence: '確認済' }])),
      }
      const value =
        review ||
        comparison ||
        (task.evidence && { route: decisions.shift() }) ||
        (check
          ? outcome
          : task.判定
            ? { evidence: '確認した条件' }
            : task.draft
              ? { action: 'accept', value: null }
              : { action: 'propose', value: draft })
      return Response.json({
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(value) }],
          },
        ],
      })
    }
    const content = review || check ? JSON.stringify(review || outcome) : draft
    return Response.json({ choices: [{ message: { role: 'assistant', content } }] })
  })
  return { trial, controller, calls, roster, outcome, quality, models, decisions }
}

function branchedFixture(t: TestContext) {
  const setup = fixture(t, true, true)
  const { trial } = setup
  const luna: ExecutionChoice = {
    model: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    effort: 'low',
    reason: '明細抽出',
  }
  trial.job.steps.push(
    { name: 'AIキリ', role: '例外対応', instruction: '例外時に確認事項を整理' },
    { name: 'AIサト', role: '報告', instruction: '会議報告を書く' },
  )
  trial.job.executionPlan = {
    router: 'Microsoft Decision-1.1',
    steps: [
      {
        ...luna,
        decision: {
          question: '追加確認は必要か',
          options: [
            { label: '再検討', criterion: '根拠が不十分' },
            { label: '確定', criterion: '根拠あり' },
          ],
        },
        branches: [
          { label: '再検討', next: 1, maxRepeats: 1 },
          { label: '確定', next: 3 },
          { label: '要確認', next: 2 },
        ],
      },
      { ...luna, branches: [{ label: '*', next: 'end' }] },
      luna,
    ],
    quality: { ファクトチェッカー: luna, 独立レビュー担当: luna },
  }
  trial.pre.fingerprint = designDigest(trial.job)
  return setup
}

test('隔離試行での通信失敗はHTTP状態だけを残し、再送や原文の転記をしない', async (t) => {
  const { trial } = fixture(t)
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('非公開の応答', { status: 503 }),
  )
  await assert.rejects(runAssignmentTrial(trial), (error) => {
    assert.ok(error instanceof TrialExecutionFailure)
    assert.match(error.message, /隔離試行.*HTTP 503/)
    assert.doesNotMatch(error.message, /非公開の応答/)
    return true
  })
  assert.equal(request.mock.callCount(), 1)
})

test('試行の判定を再訪して別工程を飛ばし、通過した担当だけで品質検査・分析を行う', async (t) => {
  const { trial, calls, decisions } = branchedFixture(t)
  decisions.push('c0', 'c1')
  const report = await runAssignmentTrial(trial)
  assert.equal(report.passed, true)
  assert.match(report.evidence, /実行経路 1 → 1 → 3。未試行工程 2。/)
  assert.match(report.evidence, /業務のモデル応答6回/)
  assert.match(report.evidence, /生成と品質確認の合計は8応答/)
  assert.equal(
    report.agents.some((a) => a.role === '例外対応'),
    false,
  )
  assert.equal(report.agents.find((a) => a.role === '決定抽出')?.turns, 4)
  const facts = JSON.parse(calls.at(-1)!).審議資料.隔離試行
  assert.deepEqual(facts.実行経路, [1, 1, 3])
  assert.deepEqual(
    facts.判定工程.map((d: { 選択結果: string }) => d.選択結果),
    ['再検討', '確定'],
  )
  assert.doesNotMatch(JSON.stringify(report), /確認した条件|架空の会議原文|凍結済み資料/)
  decisions.push('c0', 'c0')
  await assert.rejects(runAssignmentTrial(trial), /繰り返し回数/)
})

test('週次の比較試行では選定した判定モデルに材料のみを提示し、再訪・飛び越し時も経路と呼出し記録が一致する', async (t) => {
  const { trial, decisions, calls } = branchedFixture(t)
  const original = trial.job
  original.results = [
    {
      at: trial.input.at,
      model: original.model,
      steps: [{ ...original.steps[0], id: 'before', output: '旧成果' }],
    },
  ]
  const state = { ...trial.state, portfolioInputs: { [original.id]: trial.input } }
  for (const winner of ['microsoft-decision-1.1', 'gpt-6-luna']) {
    const job = structuredClone({
      ...original,
      id: crypto.randomUUID(),
      predecessors: [original.id],
      results: [],
    })
    job.executionPlan!.steps[0].evaluation = {
      winner,
      cases: 3,
      basis: '合成例',
      scores: [{ model: winner, correct: 3, meanMs: 100 }],
    }
    const proposal: PendingPortfolio = {
      id: crypto.randomUUID(),
      target: original.id,
      references: [],
      groups: [[original.id]],
      transfers: [],
      versions: [reviewedVersion(state, original)],
      rounds: [trial.pre],
      portfolio: {
        status: 'pending',
        before: [{ id: original.id, title: original.brief, steps: original.steps }],
        after: [{ id: job.id, title: job.brief, steps: job.steps, executionPlan: job.executionPlan }],
        moves: job.steps.map((s) => ({ name: s.name!, status: '新規', to: job.id })),
      },
    }
    const preview = trialRoster(proposal, [job], [])
    decisions.push('c0', 'c1')
    const result = await compareProposal(
      state,
      proposal,
      [job],
      preview,
      trial.resolve,
      trial.signal,
      trial.progress,
    )
    assert.equal(result.passed, true)
    assert.deepEqual(result.paths.get(job.id), [1, 1, 3])
    const audit = JSON.parse(calls.at(-1)!).審議資料.比較試行.実行記録
    assert.deepEqual(audit.未試行工程, [2])
    const log = audit.生成モデルへの全提示
    assert.deepEqual(
      log.map((row: { 工程: number }) => row.工程),
      [1, 1, 1, 1, 3, 3],
    )
    for (const row of [log[1], log[3]]) {
      assert.equal(row.モデル, winner === 'gpt-6-luna' ? 'GPT-6 Luna' : 'Microsoft Decision-1.1')
      assert.deepEqual(row.項目, ['evidence'])
    }
    for (const row of [log[0], log[2], log[4], log[5]]) {
      assert.ok(row.項目.includes('今回の入力') && row.項目.includes('参照資料'))
    }
    assert.doesNotMatch(result.check, /確認した条件|架空の会議原文|凍結済み資料|undefined/)
  }
})

test('試行で工程ごとのモデルを検証まで固定し、同じ社員の再登場時と各品質確認では承認済みの選択に従う', async (t) => {
  const { trial, calls, models } = fixture(t, true, true)
  const luna: ExecutionChoice = {
    model: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    effort: 'low',
    reason: '明細抽出',
  }
  const sol: ExecutionChoice = {
    model: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    effort: 'high',
    reason: '契約と例外の比較',
  }
  trial.job.steps.push({ ...trial.job.steps[0], instruction: '例外を調べ、決定事項を仕上げる' })
  trial.job.executionPlan = {
    router: 'Microsoft Decision-1.1',
    steps: [luna, sol],
    quality: { ファクトチェッカー: sol, 独立レビュー担当: luna },
  }
  trial.pre.fingerprint = designDigest(trial.job)
  const report = await runAssignmentTrial(trial)
  assert.equal(report.passed, true)
  assert.deepEqual(report.executionPlan, trial.job.executionPlan)
  const l = [luna.model, luna.effort]
  const s = [sol.model, sol.effort]
  assert.deepEqual(models, [l, l, s, s, s, l, s])
  assert.deepEqual(JSON.parse(calls[2]).memory, ['候補下書き'])
  assert.doesNotMatch(calls.slice(0, 6).join(' '), /Microsoft Decision|契約と例外の比較/)
  assert.equal(report.agents.length, 4)
  assert.equal(report.agents[0].turns, 4)
  assert.match(report.agents[0].model, /GPT-6.1 Sol.*high/)
  assert.match(report.agents[1].model, /GPT-6.1 Sol.*high/)
  assert.match(report.agents[2].model, /GPT-6 Luna.*low/)
  assert.match(report.evidence, /工程1 GPT-6 Luna.*low.*工程2 GPT-6.1 Sol.*high/)
  assert.match(report.evidence, /ファクトチェッカー GPT-6.1 Sol.*high/)
  assert.match(report.evidence, /独立レビュー担当 GPT-6 Luna.*low/)
})

test('新規は本番名簿にない一時IDで保存資料だけを使い、Luna実行とSolの独立検査の全セッションを回収する', async (t) => {
  const { trial, calls, roster, outcome } = fixture(t, true)
  outcome.remedy = 'none'
  const before = structuredClone(trial.state)
  const report = await runAssignmentTrial(trial)
  assert.equal(report.passed, true)
  assert.match(report.evidence, /モデル応答2回/)
  assert.match(report.evidence, /業務担当1名のモデル応答内訳は決定抽出 2回/)
  assert.match(report.evidence, /試行許可はこの1回で消費済み/)
  assert.match(report.digest, /^[0-9a-f]{64}$/)
  assert.equal(report.remedy, 'none')
  assert.equal(
    report.outputDigest,
    createHash('sha256')
      .update(JSON.stringify([trial.job.id, ['候補下書き']]))
      .digest('hex'),
  )
  assert.equal(report.preId, trial.pre.id)
  assert.equal(report.agents.length, 4)
  const [worker, fact, review, analyst] = report.agents
  assert.equal(fact.employeeId, roster.get('ファクトチェッカー')!.employeeId)
  assert.equal(review.employeeId, roster.get('独立レビュー担当')!.employeeId)
  assert.equal(new Set(report.agents.map((a) => a.runtime?.sessionId)).size, 4)
  assert.ok(worker.employeeId && ![...roster.values()].some((r) => r.employeeId === worker.employeeId))
  assert.equal(analyst.employeeId, roster.get('分析担当')!.employeeId)
  assert.notEqual(worker.runtime?.sessionId, analyst.runtime?.sessionId)
  assert.ok(report.agents.every((a) => a.state === 'released' && a.outcome === 'completed'))
  assert.equal(calls.length, 5)
  assert.deepEqual(JSON.parse(calls[2]).品質確認, JSON.parse(calls[3]).品質確認)
  assert.doesNotMatch(calls[3], /行番号と照合/)
  const facts = JSON.parse(calls[4]).審議資料.隔離試行
  assert.equal(facts.入力, trial.input.text)
  assert.deepEqual(facts.参照資料, trial.input.references)
  assert.equal(facts.試行成果, '候補下書き')
  assert.doesNotMatch(calls.join(' '), /別の相談|別の回答|source\.invalid/)
  assert.doesNotMatch(JSON.stringify(report), /架空の会議原文|凍結済み資料|候補下書き/)
  assert.deepEqual(trial.state, before)
})

test('隔離試行の指摘は同じ仮配置で修正し、再検査した最終版だけで分析・成果照合する', async (t) => {
  const fixed = '修正後の会議報告'
  const { trial, calls, quality } = fixture(t, true, false, fixed)
  quality.独立レビュー担当 = 'clarify'
  const before = structuredClone(trial.state)
  const report = await runAssignmentTrial(trial)
  assert.equal(report.passed, true)
  assert.equal(report.attempt, 1)
  const history = report.qualityHistory!
  assert.equal(history.stop, 'passed')
  assert.deepEqual(
    history.rounds.map((round) => round.checks.map((q) => q.status)),
    [
      ['pass', 'insufficient'],
      ['pass', 'pass'],
    ],
  )
  assert.deepEqual(report.quality, history.rounds[1].checks)
  assert.equal(history.revisions.length, 1)
  assert.equal(history.revisions[0].employeeId, report.agents[0].employeeId)
  assert.equal(new Set(report.agents.map((a) => a.runtime?.sessionId)).size, 7)
  assert.equal(calls.length, 9)
  const request = JSON.parse(calls[4])
  assert.equal(request.今回の入力, trial.input.text)
  assert.deepEqual(request.参照資料, trial.input.references)
  assert.deepEqual(request.補足.品質指摘への対応, {
    修正回: 1,
    前案: '候補下書き',
    指摘: '独立レビュー担当　行番号と照合',
  })
  for (const call of calls.slice(6, 8)) {
    assert.equal(JSON.parse(call).品質確認.確認対象, fixed)
    assert.doesNotMatch(call, /候補下書き|行番号と照合/)
  }
  assert.equal(JSON.parse(calls[8]).審議資料.隔離試行.試行成果, fixed)
  assert.match(report.evidence, /業務のモデル応答4回/)
  assert.match(report.evidence, /生成と品質確認の合計は8応答/)
  assert.equal(
    report.outputDigest,
    createHash('sha256')
      .update(JSON.stringify([trial.job.id, [fixed]]))
      .digest('hex'),
  )
  assert.doesNotMatch(JSON.stringify(report), /架空の会議原文|候補下書き|修正後の会議報告/)
  assert.deepEqual(trial.state, before)
})

test('担当一人だけの指摘も分析担当の合格で覆せない。資料の不足と設計不備を区別する', async (t) => {
  const { trial, quality, outcome } = fixture(t)
  outcome.remedy = 'none'
  quality.ファクトチェッカー = 'insufficient'
  const missing = await runAssignmentTrial(trial)
  assert.equal(missing.passed, false)
  assert.equal(missing.remedy, 'input')
  assert.equal(missing.qualityHistory?.stop, 'input')
  assert.equal(missing.qualityHistory?.revisions.length, 0)
  assert.deepEqual(
    missing.quality?.map((q) => q.status),
    ['insufficient', 'pass'],
  )
  quality.ファクトチェッカー = 'pass'
  quality.独立レビュー担当 = 'revise'
  const held = await runAssignmentTrial(trial)
  assert.equal(held.passed, false)
  assert.equal(held.remedy, 'redesign')
  assert.equal(held.qualityHistory?.stop, 'unchanged')
  assert.match(held.evidence, /生成と品質確認の合計は4応答/)
  assert.match(held.evidence, /AIリツ（独立レビュー担当）要修正/)
  quality.独立レビュー担当 = 'ok'
  await assert.rejects(runAssignmentTrial(trial))
})

test('日次は同じ入力の比較結果を検査担当だけに渡す。未達・未確認とも切替不可、理由の末尾も保持', async (t) => {
  const { trial, calls, outcome } = fixture(t)
  const baseline: Result = {
    at: trial.input.at,
    model: trial.job.model,
    steps: [{ ...trial.job.steps[0], id: crypto.randomUUID(), output: '現行の成果' }],
  }
  trial.job.results.push(baseline)
  trial.job.approved = true
  trial.pre.kind = 'improvement'
  const state = { ...trial.state, portfolioInputs: { [trial.job.id]: structuredClone(trial.input) } }
  const before = structuredClone(trial.state)
  outcome.reason = '確認事項。'.repeat(160) + '条件不足'
  for (const status of ['unknown', 'unmet']) {
    outcome.status = status
    const report = await runAssignmentTrial({ ...trial, state, baseline })
    assert.equal(report.passed, false)
    assert.equal(report.remedy, undefined)
    assert.match(report.evidence, /条件不足$/u)
    assert.match(report.evidence, /応答回数差は未測定/)
    assert.equal(JSON.parse(calls.at(-1)!).審議資料.隔離試行.応答回数の比較.試行と現行の差, undefined)
    assert.equal(JSON.parse(calls.at(-1)!).審議資料.隔離試行.現行成果, '現行の成果')
    assert.doesNotMatch(calls.at(-2)!, /現行の成果/)
  }
  assert.deepEqual(trial.state, before)
  outcome.status = 'approved'
  await assert.rejects(runAssignmentTrial({ ...trial, state, baseline }))
})

test('最新成果であっても保存した参照資料と異なれば成果本文も応答差も検査へ渡さない', async (t) => {
  const { trial, calls } = fixture(t)
  const { job, input } = trial
  const baseline: Result = {
    at: input.at,
    model: job.model,
    steps: [{ ...job.steps[0], id: crypto.randomUUID(), output: '現行の比較禁止文' }],
  }
  job.approved = true
  job.results.push(baseline)
  trial.pre.kind = 'improvement'
  const state = { ...trial.state, portfolioInputs: { [job.id]: structuredClone(input) } }
  input.references[0].text += '変更'
  const report = await runAssignmentTrial({ ...trial, state, baseline })
  const inspection = JSON.parse(calls.at(-1)!).審議資料.隔離試行
  assert.equal(inspection.現行成果, undefined)
  assert.equal(inspection.応答回数の比較.現行, undefined)
  assert.equal(inspection.応答回数の比較.試行と現行の差, undefined)
  assert.match(report.evidence, /同一入力での比較不可/)
  assert.doesNotMatch(calls.join(' '), /現行の比較禁止文/)
})

test('接続改善会議の記録を再利用し、会議準備・生成・修正・各版の検査を重複なく区分する', (t) => {
  const {
    trial: { job, state, input },
  } = fixture(t, true)
  job.presetId = 'advisory'
  job.approved = true
  const session = (role: string, turns = 1): AgentView => ({
    id: crypto.randomUUID(),
    employeeId: role,
    runtime: { name: 'Microsoft Agent Framework', version: 'mock', sessionId: crypto.randomUUID(), pid: 1 },
    role,
    model: job.model,
    state: 'released',
    outcome: 'completed',
    turns,
    limit: limits.turnsPerStep,
    tools: [],
    startedAt: input.at,
    endedAt: input.at,
  })
  const step = job.steps[0]
  const initial = session(step.role, 2)
  const correction = session(step.role, 3)
  const final = '検査済みの修正版'
  const checks = () =>
    (['ファクトチェッカー', '独立レビュー担当'] as const).map((role) => ({
      role,
      agent: session(role),
      status: 'pass' as const,
      reason: '照合済み',
    }))
  const first = checks()
  const last = checks()
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  const result: Result = {
    at: input.at,
    model: job.model,
    advisory: {
      agents: ['分析担当', '接続設計担当', ...seats].map((role, i) => session(role, i ? 1 : 2)),
      votes: [],
      candidate: false,
    },
    agents: [initial],
    steps: [{ ...step, id: correction.id, output: final }],
    quality: last,
    qualityHistory: {
      stop: 'passed',
      revisions: [correction],
      rounds: [
        { digest: digest('初稿'), checks: [first[0], { ...first[1], status: 'revise' }] },
        { digest: digest(final), checks: last },
      ],
    },
    reviewDigest: hashFields(input.text, input.references, final),
  }
  input.digest = designDigest(job)
  job.results.push(result)
  const saved = { ...state, portfolioInputs: { [job.id]: structuredClone(input) } }
  const proposal = { ...job, steps: [{ ...step, instruction: '変更後の指示' }] }
  assert.notEqual(designDigest(proposal), input.digest)
  const control = verifiedBaseline(proposal, saved, input, structuredClone(result))
  const again = session(step.role, 2)
  const reviewed = checks()
  const run = measuredRun(proposal, {
    agents: [again],
    steps: [{ ...proposal.steps[0], id: again.id, output: final }],
    quality: reviewed,
    qualityHistory: {
      stop: 'passed',
      revisions: [],
      rounds: [{ digest: digest(final), checks: reviewed }],
    },
  })!
  const { summary, record } = responseComparison(proposal, control, run)
  assert.match(summary, /同一入力を確認.*確定本文の検査番号/)
  assert.match(summary, /接続改善会議.*8応答。試行は保存資料を再利用/)
  assert.match(summary, /試行前の審議、試行分析、再審議は比較対象外/)
  assert.deepEqual(record.現行, {
    初回生成: 2,
    修正: 3,
    業務計: 5,
    初回検査: 2,
    再検査: 2,
    検査計: 4,
    合計: 9,
  })
  assert.deepEqual(record.試行, {
    初回生成: 2,
    修正: 0,
    業務計: 2,
    初回検査: 2,
    再検査: 0,
    検査計: 2,
    合計: 4,
  })
  assert.deepEqual(record.試行と現行の差, {
    初回生成: 0,
    修正: -3,
    業務計: -3,
    初回検査: 0,
    再検査: -2,
    検査計: -2,
    合計: -5,
  })
  assert.doesNotMatch(summary + JSON.stringify(record), /検査済みの修正版|凍結済み資料|sessionId/)
  for (const mutate of [
    (r: Result) => {
      r.agents![0].endedAt = undefined
    },
    (r: Result) => {
      r.qualityHistory!.revisions[0].runtime = r.agents![0].runtime
    },
    (r: Result) => {
      r.qualityHistory!.rounds[0].checks.pop()
    },
    (r: Result) => {
      r.qualityHistory!.rounds[1].digest = '異なる版'
    },
    (r: Result) => {
      r.qualityHistory!.initialAuthor = r.agents![0]
    },
    (r: Result) => {
      r.steps[0].id = r.agents![0].id
    },
  ]) {
    const incomplete = structuredClone(result)
    mutate(incomplete)
    const unknown = responseComparison(proposal, { ...control, result: incomplete }, run)
    assert.equal(unknown.record.現行, undefined)
    assert.equal(unknown.record.試行と現行の差, undefined)
    assert.match(unknown.summary, /応答回数差は未測定/)
  }
  assert.equal(verifiedBaseline(proposal, saved, { ...input, audio: '録音追加' }, result).result, undefined)
  assert.equal(verifiedBaseline(proposal, saved, { ...input, text: '別件' }, result).result, undefined)
  assert.equal(verifiedBaseline(proposal, saved, input, { ...result, steps: [] }).result, undefined)
  result.inputDigest = hashFields(
    input.text,
    undefined,
    input.references.map((r) => [r.source, r.text]),
  )
  assert.ok(verifiedBaseline(proposal, saved, input, result).result)
  result.inputDigest = '異なる資料'
  assert.equal(verifiedBaseline(proposal, saved, input, result).result, undefined)
  delete result.inputDigest
  result.knowledgeSources = ['追加の情報源']
  assert.equal(verifiedBaseline(proposal, saved, input, result).result, undefined)
  delete result.knowledgeSources
  result.reviewDigest = '異なる本文'
  assert.equal(verifiedBaseline(proposal, saved, input, result).result, undefined)
})

test('未達原因と再試行の条件を明示し、設計では解決できない入力不足と測定不足を区別する', async (t) => {
  const { trial, outcome } = fixture(t)
  for (const [status, remedy, label, reason] of [
    ['unknown', 'input', '入力資料の補完', '原文が欠落。原文全体を入手し、再試行で完全一致を確認する。'],
    [
      'unknown',
      'measurement',
      '測定・検収記録の補完',
      '検収記録がない。検収記録を揃え、再試行で照合する。',
    ],
    ['unmet', 'redesign', '再設計', '転記に誤り。転記工程を直して完全一致を再確認する。'],
  ]) {
    Object.assign(outcome, { status, remedy, reason })
    const report = await runAssignmentTrial(trial)
    assert.equal(report.passed, false)
    assert.equal(report.remedy, remedy)
    assert.ok(report.evidence.includes(label))
    assert.ok(report.evidence.endsWith(reason))
  }
  for (const [status, remedy] of [
    ['met', 'input'],
    ['unmet', 'none'],
    ['unknown', 'retry'],
  ]) {
    Object.assign(outcome, { status, remedy })
    await assert.rejects(runAssignmentTrial(trial))
  }
})

test('異なる版の決議や入力、欠票、試行後決議、古い役員の条件ではモデルを一度も呼ばない', async (t) => {
  const { trial, calls, roster, controller } = fixture(t)
  const { pre, job, input } = trial
  await assert.rejects(runAssignmentTrial({ ...trial, attempt: 4 }))
  await assert.rejects(runAssignmentTrial({ ...trial, pre: { ...pre, stage: 'post' } }))
  await assert.rejects(runAssignmentTrial({ ...trial, pre: { ...pre, votes: pre.votes.slice(1) } }))
  await assert.rejects(runAssignmentTrial({ ...trial, job: { ...job, rules: '権限追加' } }))
  await assert.rejects(runAssignmentTrial({ ...trial, input: { ...input, references: [] } }))
  await assert.rejects(runAssignmentTrial({ ...trial, input: { ...input, text: ' ' } }))
  await assert.rejects(
    runAssignmentTrial({ ...trial, baseline: { at: '別の入力', model: job.model, steps: [] } }),
  )
  roster.get('CRO')!.agent.revision++
  await assert.rejects(runAssignmentTrial(trial))
  controller.abort()
  await assert.rejects(runAssignmentTrial(trial))
  assert.equal(calls.length, 0)
})

test('Azure の個別試行は試行専任の配備が足りないときモデルを呼ばずに保留する', async (t) => {
  const { trial, calls, roster } = fixture(t)
  process.env.VIVANT_RUNTIME = 'azure'
  const resolve = Object.assign(trial.resolve, {
    specialists: new Map(
      [...roster].map(([role, binding]) => [role, { manager: localSessions, version: '7', binding }]),
    ),
  })
  await assert.rejects(runAssignmentTrial({ ...trial, resolve }), /試行専任.*不足/)
  assert.equal(calls.length, 0)
})

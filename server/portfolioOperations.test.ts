import { textKnowledge, callKnowledge, planningKnowledge } from './knowledge.ts'
import { createHash } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { initAIConfig, installLocalFoundry, aiTextId } from './ai-config.ts'
import { openLedger } from './ledger.ts'
import { apply, initial, recover } from './platform.ts'
import { makeNarrative } from './narrative.ts'
import { currentBoard, authorized, portfolioInterval, reviewInterval } from './boardPolicy.ts'
import { boardScheduler } from './boardScheduler.ts'
import { createOperations } from './operations.ts'
import { portfolioTargets, portfolioDueAt } from './portfolioOperations.ts'
import { replayInputs } from './portfolioTrial.ts'
import type { Session, Assignment, Command } from './schema.ts'

async function setup(t: TestContext, routing = false) {
  const resource = 'test-only'
  const route = { resource, keyResourceGroup: 'test-group' }
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_ENDPOINTS: JSON.stringify([
      { id: 'notes', protocol: 'API', name: 'メモ', url: 'https://test.invalid/list' },
    ]),
  })
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      ...(routing && {
        decision: { ...route, deployment: 'decision-1-1' },
        executionModels: ['gpt-6-luna', 'gpt-6.1-sol'],
      }),
      organization: {
        text: 'test-only/gpt-6-luna',
        voice: 'test-only/gpt-live-1',
        sol: 'test-only/gpt-6.1-sol',
      },
    }),
    'fake-key-for-local-portfolio-tests',
  )
  const db = await openLedger<Session>({ dir: 'memory://' })
  const ops = createOperations()
  const scheduler = boardScheduler(db, ops)
  t.after(async () => {
    await ops.close()
    await scheduler.close()
    await db.close()
    initAIConfig()
  })
  const [a, b] = ['AIナツ', 'AIアキ'].map((name, i): Assignment => ({
    id: crypto.randomUUID(),
    brief: ['会議記録の整理', '懸案の整理'][i],
    rules: '原文を維持' + i,
    outcome: '成果' + i,
    model: aiTextId,
    sources: i
      ? [{ route: 'API', name: '営業資料', scope: '会議情報', endpoint: 'notes', operation: 'GET /list' }]
      : [{ route: 'manual', name: '会議記録', scope: '原文', operation: '', endpoint: '' }],
    steps: [{ role: '整理', name, instruction: '報告する' }],
    results: [],
    approved: false,
    discussion: [{ model: aiTextId, question: '会話本文', answer: '最初の相談' }],
  }))
  await db.change('init', 0, () => {
    const m = initial()
    m.state.narrative = makeNarrative(
      {
        mission: '会議を支援',
        vision: '無駄を削減',
        story: '試験',
        values: '信頼',
        priorities: '品質優先',
        boundaries: '外部送信禁止',
      },
      1,
    )
    m.state.assignments = [a, b]
    return m
  })
  const mode = {
    strategy: 'merge',
    fail: false,
    failAt: 0,
    pass: true,
    revise: false,
    missing: false,
    unmeasured: false,
    trialEvidence: '',
    holdUntil: 0,
    postHoldUntil: 0,
    reads: 0,
    board: 0,
    trials: 0,
  }
  const boardInputs: string[] = []
  const selections: string[] = []
  const modelCalls: string[][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === 'https://test.invalid/list') {
      mode.reads++
      return Response.json({ data: '外部資料の中身' })
    }
    const body = JSON.parse(String(init.body))
    if (routing && body.questions) {
      const { role } = body.state
      selections.push(role)
      assert.doesNotMatch(
        JSON.stringify(body.state),
        /会話本文|手渡しの原資料|外部資料の中身|別紙・業務の成果/,
      )
      const model = role === '一括整理' || role === 'ファクトチェッカー' ? 'sol61' : 'luna'
      const effort = role === '整理' ? 'low' : role === 'ファクトチェッカー' ? 'high' : 'medium'
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: {
          model: { choice: model },
          effort: { choice: effort },
          ...(body.questions.capability && { capability: { choice: 'generate' } }),
          route: { choice: 'precision' },
        },
      })
    }
    const task = JSON.parse(body.input)
    function respond(answer: unknown) {
      return Response.json({
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(answer) }],
          },
        ],
      })
    }
    const evaluation = task.審議資料
    if (evaluation?.工程別の単体評価)
      return respond({
        steps: evaluation.工程別の単体評価.map((s: { number: number }) => ({
          step: s.number,
          question: '',
          options: [],
          tools: [],
          branches: [],
          probes: [{ input: '合成ケース', expected: '代表例の基準' }],
        })),
      })
    if (evaluation?.単体評価の採点) return respond({ verdicts: [{ a: true, b: true }] })
    if (task.今回の入力 === '合成ケース') return respond({ value: '合成ケースの結果' })
    if (task.品質確認 || task.turn) {
      if (routing) modelCalls.push([body.model, body.reasoning.effort])
      else assert.equal(body.model, 'gpt-6-luna')
    }
    if (task.品質確認) {
      if (mode.revise && task.担当 === '独立レビュー担当' && task.品質確認.確認対象 === '別紙・業務の成果')
        return respond({ status: 'clarify', reason: '資料の範囲を明記する' })
      return respond({ status: 'pass', reason: '資料と合致' })
    }
    if (task.turn) {
      if (task.業務.依頼 === '新しい会議業務') {
        mode.trials++
        assert.ok(task.今回の入力.includes('原資料'))
        assert.ok(JSON.stringify(task.参照資料).includes('外部資料の中身'))
      }
      const correction = task.補足?.品質指摘への対応
      if (correction) {
        assert.equal(correction.前案, '別紙・業務の成果')
        assert.match(correction.指摘, /資料の範囲を明記する/)
      }
      return respond(
        task.draft !== undefined
          ? { action: 'accept', value: null }
          : { action: 'propose', value: correction ? '参照範囲を追記した成果' : '別紙・業務の成果' },
      )
    }
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.equal(body.reasoning.effort, 'high')
    assert.match(body.instructions, /今回の判断根拠に使った場合だけ/)
    assert.match(body.instructions, /作業指示・氏名・方針本文には番号を入れない/)
    boardInputs.push(body.input)
    const { 担当: role, 審議資料: data } = task
    const yes = { approve: true, reason: '適切', risk: '', directive: '' }
    if (data.隔離試行) return respond({ status: 'met', reason: '元の条件を充足' })
    if (task.判断資料 || data.比較試行) {
      assert.equal(task.比較の分担.全成果の比較検査, 'AIレイ')
      assert.equal(task.比較の分担.検査モデル, 'GPT-6.1 Sol')
      assert.match(task.比較の分担.現行成果, /再作成しない/)
      assert.match(body.instructions, /通常運用の独立検証/)
    }
    if (data.比較試行) {
      assert.ok(
        data.比較試行.元業務.every((j: { 担当別: { 経過ミリ秒: number }[] }) =>
          Number.isFinite(j.担当別[0].経過ミリ秒),
        ),
      )
      assert.equal(data.比較試行.担当別[0].呼出し, 2)
      assert.equal(data.比較試行.最終判断.length, 5)
      const log = data.比較試行.実行記録
      const writer = log.候補生成[0]
      assert.deepEqual(
        log.共通品質確認.map((r: { role: string }) => r.role),
        ['ファクトチェッカー', '独立レビュー担当'],
      )
      assert.equal(writer.モデル, routing ? 'GPT-6.1 Sol・推論 medium' : 'GPT-6 Luna')
      assert.equal(task.検査セッション.担当, 'AIレイ')
      assert.notEqual(task.検査セッション.社員, writer.社員)
      assert.notEqual(task.検査セッション.セッション, writer.セッション)
      assert.equal(log.工程別セッション[0], log.候補生成.at(-1).セッション)
      assert.equal(log.生成モデルへの全提示.length, mode.revise ? 4 : 2)
      for (const row of log.生成モデルへの全提示) {
        if (routing) assert.equal(row.モデル, writer.モデル)
        assert.ok(row.項目.includes('今回の入力'))
        assert.ok(!row.項目.includes('前回成果'))
      }
      return respond({
        pass: mode.pass,
        remedy: mode.pass ? 'none' : mode.missing ? 'input' : 'redesign',
        conditions: Object.fromEntries(
          ['CEO', 'CAIO', 'CTO', 'CFO', 'CRO'].map((seat) => [
            seat,
            seat === 'CFO' && mode.unmeasured
              ? { status: 'unknown', evidence: '人の確認時間が未計測' + mode.trialEvidence }
              : { status: 'met', evidence: '条件を確認' },
          ]),
        ),
        reason: (mode.pass ? '照合一致' : '成果不足') + mode.trialEvidence,
        coverage: data.比較試行.元業務.map((j: { original: number }) => ({
          original: j.original,
          preserved: mode.pass,
          evidence: '項目ごとの比較' + mode.trialEvidence,
        })),
      })
    }
    if (!task.判断資料 && role === '分析担当') return respond({ summary: '担当負荷を確認し現体制を継続' })
    if (!task.判断資料 && role === 'CEO' && !data.審議)
      return respond({ role: 'CFO', action: 'keep', principle: '', why: '継続観測' })
    if (!task.判断資料)
      return respond(
        role === '接続設計担当'
          ? { reason: '適切', ...(data.候補?.length && { choices: { source_1: 1 } }) }
          : yes,
      )
    mode.board++
    if (mode.fail || mode.failAt === mode.board) return new Response(null, { status: 503 })
    if (role === '分析担当') return respond({ analysis: '工程が重複' })
    const keep = mode.strategy === 'keep'
    const merge = mode.strategy === 'merge'
    if (role === '業務デザイナー')
      return respond({
        strategy: mode.strategy,
        design: '既存メンバーを優先',
        jobs: keep
          ? []
          : merge
            ? [
                {
                  title: '新しい会議業務',
                  originals: [1, 2],
                  instructions: [
                    data.前回試行の差戻し ? '分類別の照合を追加して両方を処理する' : '両方を処理する',
                  ],
                  independent: [],
                },
              ]
            : [1, 2].map((i) => ({
                title: '改訂' + i,
                originals: [i],
                instructions: ['引き継ぎ' + i],
                independent: [],
              })),
      })
    const member = (n: number) => ({ role: '一括整理', person: 'P' + n, name: '', reason: '' })
    if (role === '組織デザイナー')
      return respond({
        staffing: '転記を廃止',
        ...(!keep && { staff: merge ? { step_1: member(1) } : { step_1: member(2), step_2: member(1) } }),
      })
    if (role === '接続設計担当') return respond({ connection: '権限維持' })
    if (role === 'CRO' && data.審議段階 === '試行後' && data.審議回 <= mode.postHoldUntil)
      return respond({
        approve: false,
        reason: '原文との対応に課題',
        risk: '承認漏れ',
        directive: '分類別の照合を追加',
      })
    if (role === 'CTO' && data.審議回 <= mode.holdUntil)
      return respond({ approve: false, reason: '要確認', risk: '誤り', directive: '照合手順を明記する' })
    return respond(yes)
  })
  const send = async (cmd: Command, id: string = crypto.randomUUID(), consent = true) =>
    apply(db, cmd, id, (await db.read())!.seq, consent)
  const state = async () => (await db.read())!.state
  for (const target of [a.id, b.id]) {
    await send({ action: 'approve', target })
    const candidate = (await state()).assignments.find((j) => j.id === target)!.candidate!
    assert.equal(candidate.decision.stage, 'pre')
    const text = target === a.id ? '手渡しの原資料' : ''
    await send({ action: 'trial', target, text, decision: candidate.decision.id })
    await send({ action: 'run', target, text })
  }
  boardInputs.length = 0
  mode.reads = 0
  const employees = (await db.directory.list()).filter((e) => e.scope !== 'platform')
  const cmd = { action: 'reviewPortfolio' as const, target: a.id }
  const decide = async (accept = true, reason = '本人確認を維持すること', requestId?: string) => {
    const p = (await state()).pendingPortfolio!
    return send({ action: 'resolvePortfolio', target: p.target, decision: p.id, accept, reason }, requestId)
  }
  return {
    db,
    scheduler,
    mode,
    send,
    decide,
    state,
    employees,
    boardInputs,
    a,
    b,
    cmd,
    selections,
    modelCalls,
  }
}

test('週次は同じ試行で指摘を修正し、全検査を再実施して最終版だけを投票と決裁に回す', async (t) => {
  const { send, state, cmd, boardInputs, mode, decide } = await setup(t)
  mode.revise = true
  await send(cmd)
  const pending = (await state()).pendingPortfolio!
  assert.deepEqual(
    pending.rounds.map((r) => r.stage),
    ['pre', 'post'],
  )
  const trial = pending.rounds.at(-1)!.trial!
  const { id, qualityHistory: history } = trial.portfolioChecks![0]
  assert.ok(history)
  assert.equal(trial.passed, true)
  assert.equal(history.stop, 'passed')
  assert.equal(history.revisions.length, 1)
  assert.deepEqual(
    history.rounds.map((r) => r.checks.map((c) => c.status)),
    [
      ['pass', 'insufficient'],
      ['pass', 'pass'],
    ],
  )
  assert.deepEqual(trial.quality, history.rounds[1].checks)
  assert.equal(new Set(trial.agents.map((a) => a.runtime?.sessionId)).size, 7)
  assert.equal(
    trial.outputDigest,
    createHash('sha256')
      .update(JSON.stringify([id, ['参照範囲を追記した成果']]))
      .digest('hex'),
  )
  const agendas = boardInputs.map((s) => JSON.parse(s).審議資料)
  const comparisons = agendas.filter((a) => a.比較試行)
  assert.equal(comparisons.length, 1)
  const check = comparisons[0].比較試行
  assert.equal(check.試行成果, '参照範囲を追記した成果')
  assert.equal(check.呼出し, 4)
  const log = check.実行記録
  assert.equal(log.品質確認の応答回数, 4)
  const [first, second] = log.候補生成.map((a: { セッション: string }) => a.セッション)
  assert.notEqual(first, second)
  assert.deepEqual(
    log.生成モデルへの全提示.map((r: { セッション: string }) => r.セッション),
    [first, first, second, second],
  )
  assert.deepEqual(log.工程別セッション, [second])
  const motions = agendas.filter((a) => a.審議段階 === '試行後')
  assert.equal(motions.length, 5)
  for (const ballot of motions) assert.equal(ballot.試行結果.比較[0].試行成果, '参照範囲を追記した成果')
  assert.doesNotMatch(JSON.stringify(motions), /手渡しの原資料|外部資料の中身|sessionId/)
  await decide()
  assert.equal((await state()).assignments[0].board?.trial?.id, trial.id)
  assert.equal(mode.trials, 4)
  assert.equal(mode.reads, 0)
})

test('週次統合で工程と確認担当を再選定し、二段階の審議・人の決裁・実行で同じ割当を維持する', async (t) => {
  const { db, send, decide, state, cmd, selections, modelCalls, boardInputs } = await setup(t, true)
  const oldStep = ['gpt-6-luna', 'low']
  const mergedStep = ['gpt-6.1-sol', 'medium']
  const checks = [
    ['gpt-6.1-sol', 'high'],
    ['gpt-6-luna', 'medium'],
  ]
  const first = [oldStep, oldStep, ...checks]
  const merged = [mergedStep, mergedStep, ...checks]
  assert.equal(selections.length, 6)
  assert.deepEqual(modelCalls.splice(0), [...first, ...first, ...first, ...first])
  for (const job of (await state()).assignments) {
    assert.equal(job.executionPlan?.steps[0].model, oldStep[0])
    assert.deepEqual(job.results[0].executionPlan, job.executionPlan)
  }
  await send(cmd)
  const pending = (await state()).pendingPortfolio!
  assert.equal(pending.portfolio.status, 'pending')
  assert.deepEqual(
    selections.slice(6).sort(),
    ['一括整理', 'ファクトチェッカー', '独立レビュー担当'].sort(),
  )
  assert.deepEqual(modelCalls.splice(0), merged)
  const candidate = pending.portfolio.after[0]
  const plan = candidate.executionPlan!
  assert.equal(plan.steps[0].model, mergedStep[0])
  assert.equal(plan.steps[0].effort, mergedStep[1])
  assert.equal(plan.quality.ファクトチェッカー?.effort, 'high')
  assert.equal(plan.quality.独立レビュー担当?.model, 'gpt-6-luna')
  assert.deepEqual(
    pending.rounds.map((r) => r.stage),
    ['pre', 'post'],
  )
  for (const r of pending.rounds) assert.deepEqual(r.portfolio?.plans[0].executionPlan, plan)
  const ballots = boardInputs.map((s) => JSON.parse(s)).filter((t) => t.審議資料.決議案 && t.行動指針)
  for (const round of pending.rounds) {
    const votes = ballots.filter((t) => (t.審議資料.審議段階 === '試行後') === (round.stage === 'post'))
    assert.equal(new Set(votes.map((t) => t.担当)).size, 5)
    for (const { 審議資料 } of votes) {
      const [motion] = 審議資料.決議案
      assert.deepEqual(round.stage === 'post' ? motion.実行モデル : motion.executionPlan, plan)
    }
  }
  const check = pending.rounds[1].trial!.portfolioChecks![0]
  assert.equal(check.id, candidate.id)
  assert.deepEqual(check.executionPlan, plan)
  await decide()
  const next = (await state()).assignments[0]
  assert.equal(next.id, candidate.id)
  assert.ok(await currentBoard(next, db.headquarters))
  assert.deepEqual(next.executionPlan, plan)
  assert.deepEqual(next.board?.proposal?.executionPlan, plan)
  const tampered = structuredClone(next)
  tampered.executionPlan!.steps[0].effort = 'low'
  assert.ok(!authorized(tampered))
  const minutes = (await db.boardKnowledge()).minutes[0]
  assert.equal(minutes.rounds.at(-1)?.human?.accept, true)
  assert.deepEqual(minutes.portfolio?.after[0].executionPlan, plan)
  await send({ action: 'run', target: next.id, text: '原資料' })
  assert.equal(selections.length, 9)
  assert.deepEqual(modelCalls, merged)
  assert.deepEqual((await state()).assignments[0].results[0].executionPlan, plan)
})

test('通常組織の期限到来から再審議、試行、原子的な統合、再起動相当の再読込、後継業務の実行まで', async (t) => {
  const { db, scheduler, mode, send, decide, state, employees, boardInputs, a, b } = await setup(t)
  mode.holdUntil = 1
  const before = await state()
  const at = Date.parse(portfolioDueAt(before)!)
  assert.equal(at, Date.parse(before.assignments[1].results[0].at) + portfolioInterval)
  assert.equal(portfolioInterval, 7 * reviewInterval)
  assert.equal(portfolioTargets(before).length, 2)
  const daily = structuredClone(before)
  const first = daily.assignments[0]
  first.candidate = { periodic: true, decision: first.board!, baseline: '', attempt: 1 }
  assert.ok(!portfolioTargets(daily).includes(first.id))
  delete first.candidate
  first.lastReview = { ...first.board!, status: 'held' }
  assert.ok(!portfolioTargets(daily).includes(first.id))
  await scheduler.check()
  assert.equal(mode.board, 0)
  await scheduler.check(at)
  const waiting = await state()
  const ballot = (await db.boardKnowledge()).minutes[0]
  assert.equal(waiting.pendingPortfolio!.id, ballot.id)
  assert.equal(ballot.portfolio?.status, 'pending')
  assert.equal(mode.trials, 2)
  assert.deepEqual(
    ballot.rounds.map((r) => r.stage),
    ['pre', 'pre', 'post'],
  )
  const final = ballot.rounds.at(-1)!
  assert.equal(final.trial?.passed, true)
  assert.match(final.trial?.outputDigest ?? '', /^[a-f0-9]{64}$/)
  assert.match(ballot.summary, /試行前 4\/5 → 試行前 5\/5 → 試行後 5\/5/)
  assert.ok(final.trial?.agents.length)
  assert.equal(final.trial?.preId, ballot.rounds[1].id)
  assert.equal(final.votes.length, 5)
  assert.ok(waiting.assignments.every(authorized))
  assert.deepEqual(
    (await db.directory.list()).filter((e) => e.scope !== 'platform'),
    employees,
  )
  await decide()
  const after = await state()
  const [next, ...previous] = after.assignments
  const m = (await db.boardKnowledge()).minutes[0]
  assert.equal(m.kind, 'human')
  assert.equal(m.portfolio?.meetingId, ballot.id)
  assert.equal(m.related?.find((item) => item.relation === 'proposal')?.seq, ballot.seq)
  const original = (await db.boardKnowledge(m.seq)).minutes[0]
  assert.equal(original.related?.find((item) => item.relation === 'decision')?.seq, m.seq)
  assert.equal(m.rounds.at(-1)?.human?.accept, true)
  assert.equal(m.rounds.at(-1)?.human?.reason, '本人確認を維持すること')
  assert.equal(after.nextPortfolioAt, waiting.nextPortfolioAt)
  assert.equal(m.portfolio?.status, 'applied', JSON.stringify((await db.read())!.events.slice(0, 3)))
  assert.deepEqual(
    m.rounds.map((r) => r.votes.filter((v) => v.approve).length),
    [4, 5, 5],
  )
  assert.ok(m.portfolio?.check?.includes('照合一致'))
  const snapshot = (await db.read())!
  const recalled = (await db.organizationKnowledge(after, { targets: [next.id] }))!
  const outcome = JSON.parse(recalled).関連する判断[0]
  assert.equal(outcome.出典, '記録 #' + m.seq)
  assert.equal(outcome.関連記録, '記録 #' + ballot.seq)
  assert.equal(outcome.人の判断, '承認')
  const byNumber = JSON.parse(
    (await db.organizationKnowledge(after, { query: '記録 #' + ballot.seq + 'の結論は？' }))!,
  ).関連する判断
  assert.equal(byNumber[0].決裁記録, '記録 #' + m.seq)
  assert.equal(byNumber[1].出典, '記録 #' + m.seq)
  assert.equal(byNumber[1].人の判断, '承認')
  assert.match(outcome.試行結果, /照合一致/)
  assert.ok(!recalled.includes(a.id))
  assert.doesNotMatch(recalled, /会話本文|人の承認まで|別紙・業務の成果|原資料/)
  const ref = { model: aiTextId, epoch: 0, target: next.id }
  const query = '業務を統合した判断理由は？'
  const viaText = await textKnowledge(db, snapshot, { ...ref, query })
  for (const value of [
    viaText?.組織ナレッジ,
    await callKnowledge(db, ref),
    await planningKnowledge(db, ref, query),
  ]) {
    assert.match(value ?? '', /本人確認を維持すること/)
    assert.ok(value?.includes('記録 #' + m.seq))
  }
  assert.ok(boardInputs.every((input) => input.includes('組織ナレッジ')))
  assert.ok(boardInputs.some((input) => input.includes('組織全体')))
  assert.equal(mode.board, 23)
  assert.equal(mode.reads, 0)
  assert.equal(mode.trials, 2)
  const inspections = boardInputs.filter((s) => JSON.parse(s).審議資料.比較試行)
  assert.equal(inspections.length, 1)
  assert.match(inspections[0], /手渡しの原資料/)
  assert.match(inspections[0], /外部資料の中身/)
  assert.doesNotMatch(
    boardInputs.filter((s) => !inspections.includes(s)).join(''),
    /会話本文|最初の相談|手渡しの原資料|外部資料の中身|test.invalid/,
  )
  assert.ok(boardInputs.some((s) => s.includes('比較試行') && s.includes('照合手順を明記する')))
  assert.ok(await currentBoard(next, db.headquarters))
  assert.deepEqual(next.predecessors, [a.id, b.id])
  assert.equal(next.results.length, 0)
  assert.match(next.rules, /原文を維持0[\s\S]*原文を維持1/)
  assert.equal(next.sources.length, 2)
  assert.ok(
    previous.every(
      (j) =>
        !authorized(j) &&
        j.supersededBy?.[0] === next.id &&
        j.results.length === 1 &&
        j.discussion[0].answer === '最初の相談',
    ),
  )
  assert.equal(Object.keys(after.portfolioInputs!).length, 0)
  const people = (await db.directory.list()).filter((e) => e.scope !== 'platform')
  const continued = people.find((e) => e.scope === next.id)!
  assert.equal(continued.id, employees.find((e) => e.scope === a.id)!.id)
  assert.equal(continued.agent!.revision, 2)
  assert.equal(people.filter((p) => p.status === 'suspended').length, 1)
  assert.equal((await db.priorMinutes(next.id))[0].id, m.id)
  await assert.rejects(send({ action: 'approve', target: a.id }), /再編済み/)
  await assert.rejects(send({ action: 'trashJob', target: b.id }), /再編済み/)
  await assert.rejects(send({ action: 'run', target: b.id, text: '原資料' }), /再編済み/)
  await send({ action: 'run', target: next.id, text: '原資料' })
  assert.equal(mode.reads, 1)
  assert.equal((await state()).assignments[0].results[0].agents![0].employeeId, continued.id)
})

test('通常組織で2業務を維持したまま同名職務の社員を交換し、役割と所属を変更する', async (t) => {
  const { db, mode, send, decide, state, employees, cmd } = await setup(t)
  mode.strategy = 'redesign'
  const id = crypto.randomUUID()
  await send(cmd, id)
  await send(cmd, id)
  assert.equal(mode.board, 14)
  const decisionReason = '業務ごとの照合根拠。'.repeat(70) + '本人が最終確認する'
  await decide(true, decisionReason)
  assert.equal((await db.boardKnowledge()).minutes[0].rounds.at(-1)?.human?.reason, decisionReason)
  const active = (await state()).assignments.filter((j) => j.approved)
  assert.equal(active.length, 2)
  for (const j of active) {
    const current = await db.directory.binding(j.id, '一括整理', j)
    assert.equal(current.employeeId, employees.find((e) => !j.predecessors!.includes(e.scope))!.id)
  }
})

test('再審議が通信断なら完了した5票を残し、保留の例外決裁は許さない', async (t) => {
  const { db, mode, send, cmd, state } = await setup(t)
  mode.holdUntil = 1
  mode.failAt = 10
  await assert.rejects(send(cmd))
  const m = (await db.boardKnowledge()).minutes[0]
  assert.equal(m.portfolio?.status, 'failed')
  assert.equal(m.rounds.length, 1)
  assert.equal(m.rounds[0].votes.length, 5)
  assert.equal((await state()).pendingPortfolio, undefined)
  assert.ok((await state()).assignments.every(authorized))
})

test('試行後の反対を設計者に戻し、修正版を再試行してから人に委ねる。決裁では実行し直さない', async (t) => {
  const { db, mode, send, cmd, decide, state, boardInputs, employees } = await setup(t)
  mode.postHoldUntil = 1
  await send(cmd)
  const pending = (await state()).pendingPortfolio!
  assert.deepEqual(
    pending.rounds.map((r) => [r.stage, r.status]),
    [
      ['pre', 'approved'],
      ['post', 'held'],
      ['pre', 'approved'],
      ['post', 'approved'],
    ],
  )
  const [first, second] = pending.rounds.filter((r) => r.stage === 'post')
  assert.equal(first.trial?.passed, true)
  assert.equal(first.votes.filter((v) => v.approve).length, 4)
  assert.notEqual(first.trial?.digest, second.trial?.digest)
  assert.notEqual(first.trial?.id, second.trial?.id)
  assert.equal(second.trial?.attempt, 2)
  assert.match(pending.portfolio.after[0].steps[0].instruction, /分類別の照合/)
  const inputs = boardInputs.map((s) => JSON.parse(s))
  assert.ok(
    inputs.some(
      (t) =>
        t.担当 === '業務デザイナー' &&
        t.審議資料.前回試行の差戻し?.条件[0].directive === '分類別の照合を追加',
    ),
  )
  for (const motion of inputs.filter((t) => t.審議資料.審議段階 === '試行後')) {
    assert.equal(motion.審議資料.試行結果.比較[0].試行成果, '別紙・業務の成果')
    assert.equal(motion.審議資料.試行前の条件.length, 5)
    assert.equal(motion.審議資料.試行結果.合格, true)
    const receipt = motion.審議資料.試行結果.比較[0].実行記録
    assert.equal(receipt.独立検査.状態, 'completed')
    assert.equal(receipt.独立検査.担当, 'AIレイ')
    assert.equal(receipt.独立検査.モデル, 'GPT-6.1 Sol')
    assert.equal(receipt.原文と旧成果.length, 2)
    assert.equal(receipt.検査負荷[0].呼出し, 1)
    assert.ok(!JSON.stringify(receipt).includes(employees[0].id))
  }
  assert.deepEqual(
    (await db.directory.list()).filter((e) => e.scope !== 'platform'),
    employees,
  )
  const count = boardInputs.length
  await decide()
  assert.equal(mode.trials, 4)
  assert.equal(mode.reads, 0)
  assert.equal(boardInputs.length, count)
  assert.equal((await state()).assignments[0].board?.trial?.id, second.trial?.id)
})

test('試行後の3度の保留では元の実行権と配置を維持し、人の承認による強制適用も拒否する', async (t) => {
  const { db, mode, send, cmd, state, employees } = await setup(t)
  const before = await state()
  mode.postHoldUntil = 3
  await send(cmd)
  const after = await state()
  const meeting = (await db.boardKnowledge()).minutes[0]
  assert.equal(meeting.portfolio?.status, 'held')
  assert.equal(meeting.rounds.length, 6)
  assert.equal(meeting.rounds.filter((r) => r.stage === 'post' && r.status === 'held').length, 3)
  assert.equal(mode.trials, 6)
  assert.equal(after.pendingPortfolio, undefined)
  assert.ok(after.assignments.every(authorized))
  assert.deepEqual(after.portfolioInputs, before.portfolioInputs)
  assert.deepEqual(
    after.assignments.map((j) => j.results),
    before.assignments.map((j) => j.results),
  )
  assert.deepEqual(
    (await db.directory.list()).filter((e) => e.scope !== 'platform'),
    employees,
  )
  await assert.rejects(
    send({
      action: 'resolvePortfolio',
      target: cmd.target,
      decision: meeting.id,
      accept: true,
      reason: '強制',
    }),
  )
})

test('試行後の1席の通信障害で切り替えを止め、試行前の決議と比較結果を残す', async (t) => {
  const { db, mode, send, cmd, state } = await setup(t)
  mode.failAt = 10
  await assert.rejects(send(cmd))
  const meeting = (await db.boardKnowledge()).minutes[0]
  assert.equal(meeting.portfolio?.status, 'failed')
  assert.match(meeting.portfolio!.check!, /照合一致/)
  assert.deepEqual(
    meeting.rounds.map((r) => r.stage),
    ['pre'],
  )
  assert.equal(mode.trials, 2)
  assert.ok((await state()).assignments.every(authorized))
  assert.equal((await state()).pendingPortfolio, undefined)
})

test('同一資料は一度だけ渡して異なる版を拒否し、長い原文も末尾まで試行する', async (t) => {
  const { state } = await setup(t)
  const s = await state()
  const [a, b] = s.assignments
  const before = s.portfolioInputs![a.id],
    after = s.portfolioInputs![b.id]
  a.sources.push(...b.sources)
  before.references = structuredClone(after.references)
  assert.deepEqual(replayInputs(s, [a, b], a).references, after.references)
  before.references[0].text = '古い版'
  assert.match(replayInputs(s, [a, b], a).issue ?? '', /複数の版/)
  before.references = structuredClone(after.references)
  before.text = 'あ'.repeat(4500) + '末尾の条件'
  assert.ok(replayInputs(s, [a, b], a).input?.includes(before.text))
  before.text = ' '
  assert.match(replayInputs(s, [a, b], a).issue ?? '', /手渡し資料/)
})

test('人の判断待ちの間に対象業務が更新された場合は古い案の承認を拒否する', async (t) => {
  const { mode, send, cmd, state, a } = await setup(t)
  await send(cmd)
  const p = (await state()).pendingPortfolio!
  await send({ action: 'run', target: a.id, text: '別の案件' })
  assert.equal((await state()).pendingPortfolio, undefined)
  await assert.rejects(
    send({ action: 'resolvePortfolio', target: p.target, decision: p.id, accept: true, reason: '前の案' }),
  )
  assert.ok((await state()).assignments.every(authorized))
})
test('週次3回保留を人の判断で承認に変えない。日次の実行権を維持する', async (t) => {
  const { db, mode, send, state, cmd } = await setup(t)
  mode.holdUntil = 3
  await send(cmd)
  const m = (await db.boardKnowledge()).minutes[0]
  assert.equal(m.portfolio?.status, 'held')
  assert.equal(m.rounds.length, 3)
  assert.equal((await state()).pendingPortfolio, undefined)
  await assert.rejects(
    send({ action: 'resolvePortfolio', decision: m.id, target: m.target, accept: true, reason: '強制' }),
  )
  assert.equal(mode.trials, 0)
  assert.ok((await state()).assignments.every(authorized))
})
test('日次と週次の分離。承認待ちも同じ設計で日次を継続し、見送りを最終結果として保存', async (t) => {
  const { db, mode, send, state, cmd, scheduler, decide, boardInputs } = await setup(t)
  const before = await state()
  const due = portfolioDueAt(before)
  await scheduler.check(Math.max(...before.assignments.map((j) => Date.parse(j.nextReviewAt!))) + 1)
  assert.equal(mode.board, 0)
  assert.equal(portfolioDueAt(await state()), due)
  assert.ok((await state()).assignments.every((j) => j.board?.kind === 'health'))
  await send(cmd)
  const proposal = (await state()).pendingPortfolio!
  await scheduler.check(Date.now() + reviewInterval + 5000)
  assert.equal((await state()).pendingPortfolio?.id, proposal.id)
  assert.equal((await db.boardKnowledge()).minutes[0].rounds.at(-1)?.kind, 'health')
  await assert.rejects(decide(true, ' '))
  await assert.rejects(
    send({
      action: 'resolvePortfolio',
      target: cmd.target,
      decision: 'stale',
      accept: true,
      reason: '承認',
    }),
  )
  await decide(false, '繁忙期は担当を固定')
  const result = (await db.boardKnowledge()).minutes[0]
  assert.equal(result.portfolio?.status, 'rejected')
  assert.equal(result.rounds.at(-1)?.human?.accept, false)
  assert.equal(result.rounds.at(-1)?.human?.reason, '繁忙期は担当を固定')
  assert.ok(result.rounds.every((r) => r.votes.every((v) => v.approve)))
  assert.equal(mode.trials, 2)
  await assert.rejects(
    send({
      action: 'resolvePortfolio',
      target: cmd.target,
      decision: proposal.id,
      accept: true,
      reason: '上書き',
    }),
  )
  boardInputs.length = 0
  await send(cmd)
  assert.ok(boardInputs.length >= 9)
  for (const input of boardInputs) {
    assert.match(input, /繁忙期は担当を固定/)
    assert.match(input, /日次の業務改善/)
  }
})
test('人の決裁を記録した直後に再起動しても、判断を失わず同じ案を再実行しない', async (t) => {
  const { db, state, send, cmd } = await setup(t)
  await send(cmd)
  const s = await state()
  const p = s.pendingPortfolio!
  const active = {
    id: crypto.randomUUID(),
    decision: p.id,
    human: { accept: true, reason: '承認済み', at: new Date().toISOString() },
    action: 'resolvePortfolio',
    target: p.target,
    since: new Date().toISOString(),
    role: '比較試行',
  }
  const r = await db.change('recovery', (await db.read())!.seq, () => recover({ ...s, active }))
  assert.equal(r.state.pendingPortfolio, undefined)
  const m = (await db.boardKnowledge()).minutes[0]
  assert.equal(m.portfolio?.status, 'failed')
  assert.equal(m.rounds.at(-1)?.human?.reason, '承認済み')
  assert.match(m.portfolio?.check ?? '', /照合一致/)
  assert.ok(r.state.assignments.every(authorized))
})

test('試行で成果不足、通信断、現状維持のいずれも旧体制を変更しない。中断した点検を再送しない', async (t) => {
  const { db, mode, send, decide, state, cmd, employees } = await setup(t)
  await assert.rejects(send(cmd, crypto.randomUUID(), false))
  mode.unmeasured = true
  mode.trialEvidence = '証跡の確認記録。'.repeat(200) + '追加測定が必要'
  await send(cmd)
  await assert.rejects(decide())
  const unknown = (await db.boardKnowledge()).minutes[0].portfolio!
  assert.equal(unknown.status, 'rejected')
  const blocked = (await db.boardKnowledge()).minutes[0].rounds
  assert.equal(blocked.length, 2)
  assert.equal(blocked.at(-1)?.trial?.remedy, 'measurement')
  assert.equal(mode.trials, 2)
  assert.match(unknown.check ?? '', /CFO（未確認）人の確認時間が未計測/)
  for (const label of ['照合一致', '項目ごとの比較', '人の確認時間が未計測'])
    assert.ok(unknown.check?.includes(label + mode.trialEvidence))
  assert.ok((await state()).assignments.every(authorized))
  mode.unmeasured = false
  mode.trialEvidence = ''
  mode.pass = false
  await send(cmd)
  await assert.rejects(decide())
  const failed = (await db.boardKnowledge()).minutes[0]
  assert.equal(failed.portfolio?.status, 'rejected')
  assert.match(failed.portfolio?.check ?? '', /成果不足/)
  assert.equal(failed.rounds.filter((r) => r.trial?.remedy === 'redesign').length, 3)
  mode.missing = true
  await send(cmd)
  const missing = (await db.boardKnowledge()).minutes[0]
  assert.equal(missing.portfolio?.status, 'rejected')
  assert.equal(missing.rounds.length, 2)
  assert.equal(missing.rounds.at(-1)?.trial?.remedy, 'input')
  assert.equal((await state()).pendingPortfolio, undefined)
  mode.fail = true
  await assert.rejects(send(cmd))
  assert.equal((await state()).active, undefined)
  mode.fail = false
  mode.strategy = 'keep'
  await send(cmd)
  assert.equal((await db.boardKnowledge()).minutes[0].portfolio?.status, 'kept')
  const s = await state()
  assert.equal(s.assignments.length, 2)
  assert.ok(s.assignments.every(authorized))
  assert.deepEqual(
    (await db.directory.list()).filter((e) => e.scope !== 'platform'),
    employees,
  )
  const restored = recover({
    ...s,
    active: {
      id: 'interrupted',
      action: 'reviewPortfolio',
      since: new Date().toISOString(),
      target: cmd.target,
      role: '分析担当',
    },
  }).state
  assert.ok(restored.assignments.every(authorized) && !restored.active)
})

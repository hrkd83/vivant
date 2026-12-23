import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { fixtureNarrative } from '../scripts/fixtures/board.ts'
import {
  aiTextId,
  allowedExecution,
  applyGrants,
  initAIConfig,
  setSetup,
  presetModel,
} from './ai-config.ts'
import { routeHash } from './pluginBindings.ts'
import { advisoryFixture } from './advisoryFixture.ts'
import { reportText } from './advisoryReport.ts'
import { conveneAdvisory } from './advisory.ts'
import { isBoardRole } from './headquarters.ts'
import { openLedger } from './ledger.ts'
import { apply, initial, Invalid } from './platform.ts'
import { ensurePresetAssignments, presetSeats } from './presetAssignments.ts'
import { authorized, designDigest } from './boardPolicy.ts'
import { presetDesign } from './presetDesign.ts'
import { installDefaults } from './installation.ts'
import { executeWorkflow, executionLabel } from './workflow.ts'
import { checkDeliverable } from './quality.ts'
import { createAgents } from './agentRuntime.ts'
import type { Assignment, ExecutionChoice, ModelRoute, Session, PresetId } from './schema.ts'

async function install(t: TestContext, ctoReplies: (string | Response)[] = []) {
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_MODEL_KEY_TEST: 'offline-only-test-key',
  })
  initAIConfig()
  t.after(() => initAIConfig())
  const execution = 'gpt-6-astra',
    board = 'gpt-6.1-sol'
  const grants = [
    ['gpt-6-luna', 'liaison'],
    [execution, 'staff'],
    [board, 'directors'],
  ].map(([id, deployment]) => {
    const connection: ModelRoute = {
      endpoint: 'https://presets.openai.azure.com',
      deployment,
      auth: 'key',
      keyEnv: 'VIVANT_MODEL_KEY_TEST',
    }
    return { id, connection, deployment, enabled: true, binding: routeHash(id, connection) }
  })
  const setup = {
    execution,
    board,
    completedAt: new Date().toISOString(),
    bindings: Object.fromEntries(grants.map((g) => [g.id, g.binding])),
  }
  applyGrants(grants)
  assert.equal(presetModel(), undefined)
  setSetup(setup)
  const chosen = presetModel()!
  assert.equal(chosen.model, execution)
  assert.ok(allowedExecution(chosen))
  assert.equal(allowedExecution(structuredClone(chosen)), false)
  const calls: { role: string; model: string; effort: string }[] = []
  const reviews: { 確認対象: unknown; 送信前の照合: { 役割の定義: Record<string, string> } }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://presets.openai.azure.com/openai/v1/responses')
    const body = JSON.parse(String(init.body))
    const task = JSON.parse(body.input)
    const role = task.担当?.role ?? task.担当
    calls.push({ role, model: body.model, effort: body.reasoning.effort })
    function answer(value: unknown) {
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
    if (task.経営ブログ) return answer({ title: '改善の考え方', body: '今週は何を確認しますか。' })
    if (task.外部接続の改善提案会議) {
      if (role === '分析担当') return answer({ analysis: '実績不足' })
      if (role === '接続設計担当') return answer({ candidate: false, target: 0, plan: '再確認待ち' })
      const reply = role === 'CTO' ? ctoReplies.shift() : undefined
      if (reply instanceof Response) return reply
      return answer({ support: false, reason: reply ?? '見送り' })
    }
    if (task.品質確認) {
      reviews.push(task.品質確認)
      return answer({ status: 'pass', reason: '入力と照合' })
    }
    const agenda = task.審議資料
    if (agenda) {
      if (agenda.隔離試行) return answer({ status: 'met', remedy: 'none', reason: '試行結果を確認' })
      if (role === '接続設計担当') return answer({ reason: '情報源は維持' })
      if (role === '分析担当') return answer({ summary: '照合の手順を改善' })
      if (role === '業務デザイナー')
        return answer({
          instructions: ['根拠の記述を照合して提案する'],
          factCheck: { required: true, reason: '数値の確認' },
        })
      if (role === '組織デザイナー') return answer({ staff: { step_1: 1 }, additions: [] })
      if (role === 'CEO' && !agenda.審議)
        return answer({ role: 'CRO', action: 'keep', principle: '', why: '現行方針を維持' })
      return answer({
        approve: true,
        risk: '',
        remedy: 'none',
        reason: '担当範囲を確認',
        directive: role === 'CRO' && agenda.審議 === 'health' ? '根拠の照合を追加' : '',
      })
    }
    if (task.turn === 1)
      return answer({
        action: 'propose',
        value:
          role === '接続改善提案担当'
            ? advisoryFixture()
            : task.変更できる段落番号
              ? { title: '', changes: [] }
              : '改善の考え方\n\n今週は何を確認しますか。',
      })
    return answer({ action: 'accept', value: null })
  })
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  const roster = await presetSeats(db.headquarters)
  const seeded = await db.change('start', 0, () => {
    const entry = initial()
    const state: Session = { ...entry.state, modelGrants: grants, setup, narrative: fixtureNarrative }
    ensurePresetAssignments(state, roster)
    return { ...entry, state, teamChanges: state.assignments }
  })
  return { db, chosen, seeded, calls, grants, execution, reviews }
}

test('初期設定の実行モデルを標準定例の担当・編集・両検査に使い、役員以外の提案会議スタッフにも適用する', async (t) => {
  const { db, chosen, seeded, calls, grants, execution, reviews } = await install(t)
  async function run(preset: PresetId) {
    const job = seeded.state.assignments.find((j) => j.presetId === preset)!
    const result = await apply(
      db,
      { action: 'run', target: job.id, text: '' },
      crypto.randomUUID(),
      (await db.read())!.seq,
      true,
    )
    const updated = result.state.assignments.find((j) => j.id === job.id)!
    assert.equal(updated.model, aiTextId)
    assert.equal(updated.executionPlan, undefined)
    assert.equal(designDigest(updated), designDigest(job))
    const saved = updated.results[0]
    assert.equal(saved.model, aiTextId)
    assert.equal(saved.agents?.[0].model, executionLabel(chosen))
    assert.deepEqual(
      saved.quality?.map((x) => [x.role, x.agent.model]),
      [
        ['ファクトチェッカー', executionLabel(chosen)],
        ['独立レビュー担当', executionLabel(chosen)],
      ],
    )
    return saved
  }
  const draft = await run('blog')
  assert.ok(draft.blogAuthor)
  reviews.length = 0
  const advice = await run('advisory')
  assert.equal(advice.steps.at(-1)?.output, reportText(advisoryFixture()))
  assert.equal(reviews.length, 2)
  for (const { 確認対象, 送信前の照合 } of reviews) {
    assert.deepEqual(確認対象, advisoryFixture())
    const roles = 送信前の照合.役割の定義
    assert.deepEqual(Object.keys(roles).sort(), ['R1', 'R2', 'R3', 'R4'])
    assert.match(roles.R1, /業務/)
    assert.match(roles.R2, /接続/)
    assert.match(roles.R3, /判断/)
    assert.match(roles.R4, /権限/)
  }
  assert.equal(advice.advisory?.agents.length, 7)
  assert.deepEqual(
    advice.advisory?.agents.slice(0, 2).map((a) => [a.role, a.model]),
    [
      ['分析担当', executionLabel(chosen)],
      ['接続設計担当', executionLabel(chosen)],
    ],
  )
  assert.equal(calls.filter((c) => isBoardRole(c.role)).length, 6)
  assert.equal(calls.filter((c) => !isBoardRole(c.role)).length, 10)
  for (const { role, model, effort } of calls) {
    assert.equal(model, isBoardRole(role) ? 'directors' : 'staff', role)
    assert.equal(effort, isBoardRole(role) ? 'high' : chosen.effort, role)
  }
  applyGrants(grants.filter((g) => g.id !== execution))
  await assert.rejects(run('daily'), Invalid)
  assert.equal(calls.length, 16)
})

test('接続提案の投票理由に伏字が残った席だけ一度補正し、解消しなければ提案を返さない', async (t) => {
  const hidden = '単価点***が確認する。'
  const corrected = '業務側が必要な項目を確認する。'
  const { db, seeded, chosen, calls } = await install(t, [hidden, corrected, hidden, hidden])
  const run = () =>
    conveneAdvisory({
      state: seeded.state,
      costs: [],
      model: aiTextId,
      presetChoice: chosen,
      signal: t.signal,
      resolve: db.headquarters,
      update: async () => {},
    })
  const result = await run()
  assert.equal(result.advisory.votes.find((v) => v.role === 'CTO')?.reason, corrected)
  assert.ok(!result.text.includes(hidden))
  assert.equal(calls.length, 8)
  assert.equal(calls.filter((c) => c.role === 'CTO').length, 2)
  calls.length = 0
  await assert.rejects(run(), /伏字が残っている/)
  assert.equal(calls.length, 8)
  assert.equal(calls.filter((c) => c.role === 'CTO').length, 2)
})

test('会議中の通信失敗は前回の品質保留と区別し、役職・HTTP状態・再送なしを履歴と画面に示す', async (t) => {
  const { db, seeded, calls } = await install(t, [
    new Response('非公開の応答', { status: 503, statusText: 'private status' }),
  ])
  const state = structuredClone(seeded.state)
  const job = state.assignments.find((j) => j.presetId === 'advisory')!
  const target = job.id
  job.lastQualityHold = { at: new Date(0).toISOString(), quality: [], steps: [{ role: '前回の工程' }] }
  const prior = await db.change('prior-hold', seeded.seq, () => ({
    state,
    event: { actor: 'VIVANT', action: 'failed', target, label: '前回の品質保留' },
  }))
  let message = ''
  await assert.rejects(
    apply(db, { action: 'run', target, text: '' }, crypto.randomUUID(), prior.seq, true),
    (error) => {
      assert.ok(error instanceof Invalid)
      message = error.message
      assert.match(message, /（CTO）.*HTTP 503.*自動再送していません/)
      return true
    },
  )
  assert.equal(calls.length, 7)
  assert.equal(calls.filter((c) => c.role === 'CTO').length, 1)
  const saved = (await db.read())!
  assert.equal(saved.events[0].action, 'failed')
  assert.equal(saved.events[0].label, message)
  assert.doesNotMatch(message, /品質保留|前回の工程/)
  assert.doesNotMatch(JSON.stringify(saved.events), /非公開の応答|private status|実績不足|再確認待ち/)
  assert.equal(saved.state.active, undefined)
  const failed = saved.state.assignments.find((j) => j.id === target)!
  assert.equal(failed.results.length, 0)
  assert.deepEqual(failed.lastQualityHold, job.lastQualityHold)
})

test('Decisionを使わない日次の工程変更でも、資料準備・隔離試行・切替後の実行に同じ定例モデルを使う', async (t) => {
  const { db, chosen, seeded, calls } = await install(t)
  const job = seeded.state.assignments.find((j) => j.presetId === 'advisory')!
  const target = job.id
  const label = executionLabel(chosen)
  const reviewed = await apply(db, { action: 'reviewBoard', target }, crypto.randomUUID(), seeded.seq, true)
  const next = reviewed.state.assignments.find((j) => j.id === target)!
  assert.equal(next.approved, true)
  assert.equal(next.board?.stage, 'post')
  assert.equal(next.executionPlan, undefined)
  assert.notEqual(next.steps[0].instruction, job.steps[0].instruction)
  const trial = next.board!.trial!
  assert.ok(trial.passed && trial.evidence.includes(label))
  assert.deepEqual(
    trial.agents.map((a) => a.model),
    [label, label, label, 'GPT-6.1 Sol'],
  )
  // Two preparation calls, draft + acceptance, and both independent checks.
  const checkCalls = () => {
    assert.equal(calls.filter((c) => c.model === 'staff' && c.effort === 'medium').length, 6)
    assert.ok(calls.every((c) => c.model === 'staff' || (c.model === 'directors' && c.effort === 'high')))
  }
  checkCalls()
  calls.length = 0
  const result = await apply(
    db,
    { action: 'run', target, text: '' },
    crypto.randomUUID(),
    reviewed.seq,
    true,
  )
  const saved = result.state.assignments.find((j) => j.id === target)!.results[0]
  assert.equal(saved.agents?.[0].model, label)
  assert.deepEqual(
    saved.quality?.map((q) => q.agent.model),
    [label, label],
  )
  checkCalls()
})

test('定例の初期設定は通常業務と日次改善で作成した工程別の実行計画を上書きしない', async (t) => {
  const { db, chosen, seeded, calls, grants } = await install(t)
  const id = 'microsoft-decision-1.1'
  const connection = { ...grants[0].connection, deployment: 'decision' }
  applyGrants([
    ...grants,
    {
      id,
      connection,
      deployment: connection.deployment,
      binding: routeHash(id, connection),
      enabled: true,
    },
  ])
  const template = seeded.state.assignments.find((j) => j.presetId === 'daily')!
  const worker: ExecutionChoice = {
    model: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    effort: 'low',
    reason: '日次の改善案',
  }
  const reviewer: ExecutionChoice = { ...worker, effort: 'high' }
  for (const custom of [false, true]) {
    const job: Assignment = structuredClone(template)
    delete job.presetApproval
    if (custom)
      job.executionPlan = {
        steps: [worker],
        quality: { ファクトチェッカー: reviewer, 独立レビュー担当: reviewer },
        router: 'Microsoft Decision-1.1',
      }
    else delete job.presetId
    const signal = new AbortController().signal
    const runtime = createAgents(signal, (role) => db.directory.binding(template.id, role, template))
    const params = {
      job,
      model: { id: aiTextId, name: 'GPT-6 Luna' },
      presetChoice: chosen,
      text: '入力',
      references: [],
    }
    try {
      const outputs = await executeWorkflow({ ...params, runtime, sequence: job.steps })
      await checkDeliverable({
        ...params,
        output: outputs[0].output,
        authors: runtime.snapshots(),
        resolve: db.headquarters,
        signal,
        progress: async () => {},
      })
      assert.deepEqual(
        calls.map((c) => c.model),
        Array(4).fill('liaison'),
      )
      assert.deepEqual(
        calls.map((c) => c.effort),
        custom ? ['low', 'low', 'high', 'high'] : Array(4).fill('low'),
      )
      calls.length = 0
    } finally {
      await runtime.close()
    }
  }
})

test('単価更新は伏字のある資料でも検証済みの範囲で判断し、必須根拠が読めない場合は反映しない', async (t) => {
  const { db, seeded, grants } = await install(t)
  const { currentRates, pricedAt, publishRates } = await import('./modelRegistry.ts')
  const previous = currentRates(),
    oldDate = pricedAt()
  t.after(() => publishRates(previous, oldDate))
  publishRates([], '')
  const target = seeded.state.assignments.find((j) => j.presetId === 'prices')!.id
  const run = async () =>
    apply(db, { action: 'run', target, text: '' }, crypto.randomUUID(), (await db.read())!.seq, true)
  const id = crypto.randomUUID()
  const effective = new Date(0).toISOString()
  const amount = 123.456789
  let repeated = false
  let maskRequired = true
  let qualityCalls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://prices.azure.com/'))
      return Response.json({
        NextPageLink: null,
        Items: [
          {
            serviceName: 'MS Bing Services',
            productName: 'Microsoft Web IQ',
            armRegionName: 'global',
            skuName: 'Web',
            meterName: 'Web Transactions',
            meterId: id,
            currencyCode: 'JPY',
            unitOfMeasure: '1K',
            retailPrice: amount,
            effectiveStartDate: effective,
            tierMinimumUnits: 0,
            type: 'Consumption',
          },
        ],
      })
    assert.equal(url, grants[0].connection.endpoint + '/openai/v1/responses')
    const body = JSON.parse(String(init.body))
    for (const raw of [id, String(amount), effective.slice(0, 10)]) assert.ok(!body.input.includes(raw))
    assert.match(body.instructions, /伏字/)
    // The simulated transport obscures optional names and the shared audit number.
    const masked = body.input.replace(/web-iq:search|[a-f0-9]{64}/g, '[非表示]')
    const task = JSON.parse(masked)
    const prompt = task.品質確認 ?? task
    assert.match(prompt.業務.検証と所見の分担, /適用日/)
    assert.match(prompt.業務.検証と所見の分担, /原本明細の省略は不備に当たらない/)
    assert.match(prompt.業務.検証と所見の分担, /明細・区分・集計は入力本文/)
    assert.match(prompt.業務.検証と所見の分担, /根拠の欠落や矛盾/)
    assert.match(prompt.業務.検証と所見の分担, /前回のある行だけ/)
    if (!task.品質確認) assert.match(task.担当.instruction, /反映可否の判断や保留の勧告はしない/)
    const visible = JSON.parse(prompt.今回の入力)
    assert.equal(visible.原本照合.取得時点で適用済み, 1)
    assert.equal(visible.原本照合.比較可能, repeated ? 1 : 0)
    assert.equal(visible.原本照合.前回値なし, repeated ? 0 : 1)
    assert.equal(visible.検証済み明細[0][1], '[非表示]')
    if (maskRequired) {
      visible.検証結果.適用日 = '[非表示]'
      visible.原本照合.取得時点で適用済み = '[非表示]'
    }
    const known =
      visible.検証結果.適用日 === '取得時点で適用済み' ||
      visible.原本照合.取得時点で適用済み === visible.検証済み明細.length
    assert.match(prompt.業務.検証と所見の分担, /各課金項目の利用量が同じ場合の差額は0円/)
    if (repeated) {
      assert.equal(visible.前回比.同額, 1)
      assert.match(visible.検証結果.単価変更の影響, /全件同額.*差額は0円/)
    } else {
      assert.equal(visible.前回比, null)
      assert.match(visible.検証結果.単価変更の影響, /初回/)
    }
    if (task.品質確認) {
      qualityCalls++
      assert.deepEqual(task.品質確認.参照資料, [])
      const priorCheck = task.品質確認.事実照合記録
      if (qualityCalls % 2 === 0) {
        assert.equal(priorCheck.実施済み, true)
        assert.equal(priorCheck.判定, undefined)
        assert.equal(priorCheck.理由, undefined)
      } else assert.equal(priorCheck, undefined)
      assert.match(body.instructions, /insufficient/)
      assert.match(body.instructions, /保留を勧告したりしたら役割逸脱として revise/)
      assert.match(body.instructions, /差額0円を算出不可.*revise/)
      assert.equal(task.品質確認.照合番号, '[非表示]')
    }
    const answer = task.品質確認
      ? known
        ? { status: 'pass', reason: '単価変更の影響と適用区分を確認' }
        : { status: 'insufficient', reason: '適用可否の検証結果を読めない' }
      : task.turn === 1
        ? {
            action: 'propose',
            value: known ? visible.検証結果.単価変更の影響 : '初回で比較不可。適用可否が不明。',
          }
        : { action: 'accept', value: null }
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify(answer) }],
        },
      ],
    })
  })
  await assert.rejects(run(), Invalid)
  const held = (await db.read())!.state.assignments.find((j) => j.id === target)!
  assert.equal(held.lastQualityHold?.quality[0].status, 'insufficient')
  assert.equal(held.results.length, 0)
  assert.equal(currentRates().length, 0)
  maskRequired = false
  const result = (await run()).state.assignments.find((j) => j.id === target)!
  assert.equal(qualityCalls, 4)
  assert.equal(result.lastQualityHold, undefined)
  assert.equal(result.results[0].priceReview?.initial, true)
  assert.equal(result.results[0].priceReview?.rows[0].current.yen, amount)
  assert.equal(currentRates()[0].effective, effective)
  assert.equal(currentRates()[0].meterId, id)
  repeated = true
  const next = (await run()).state.assignments.find((j) => j.id === target)!
  assert.equal(qualityCalls, 6)
  assert.equal(next.results.length, 2)
  assert.equal(next.results[0].priceReview?.rows[0].change, 'unchanged')
  assert.match(next.results[0].steps.at(-1)!.output, /各課金項目の利用量が同じなら.*差額は0円/)
  assert.deepEqual(next.results[1], result.results[0])
})

test('単価定例は未照合の画像モデルだけを実行モデルで突合し、品質合格後の対応を価格変更時にも再利用する', async (t) => {
  const { db, seeded, chosen, grants } = await install(t)
  const { currentCatalog, currentRates, pricedAt, publishCatalog, publishRates } =
    await import('./modelRegistry.ts')
  const catalog = currentCatalog()
  const rates = currentRates()
  const asOf = pricedAt()
  t.after(() => {
    publishCatalog(catalog)
    publishRates(rates, asOf)
  })
  const model = 'gpt-image-2.6-flare'
  publishCatalog({
    source: 'test',
    region: 'global',
    asOf: new Date().toISOString(),
    models: [
      { id: model, provider: 'OpenAI', purpose: '画像生成', regions: ['eastus2'], globalStandard: true },
    ],
  })
  publishRates([], '')
  const target = seeded.state.assignments.find((j) => j.presetId === 'prices')!.id
  const run = async () =>
    apply(db, { action: 'run', target, text: '' }, crypto.randomUUID(), (await db.read())!.seq, true)
  const job = async () => (await db.read())!.state.assignments.find((j) => j.id === target)!
  const published = async () => (await db.presets.read()).feeds.find((f) => f.id === 'prices')?.data
  const effective = '2023-04-07T00:00:00Z'
  const meter = (productName: string, skuName: string, retailPrice: number) => ({
    serviceName: 'Foundry Models',
    productName,
    skuName,
    meterName: skuName + ' 1M Tokens',
    meterId: crypto.randomUUID(),
    armRegionName: 'eastus2',
    currencyCode: 'JPY',
    unitOfMeasure: '1M',
    retailPrice,
    effectiveStartDate: effective,
    tierMinimumUnits: 0,
    type: 'Consumption',
  })
  const known = meter('Azure OpenAI GPT6', '6-luna ShortCo Inp Std Gl', 123.456789)
  const image = meter('Azure OpenAI Media', 'Image-2.6-flare img inp Gl', 345.678912)
  let hold = false
  let matches = 0
  let checks = 0
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.startsWith('https://prices.azure.com/'))
      return Response.json({ NextPageLink: null, Items: [known, image] })
    assert.equal(url, grants[0].connection.endpoint + '/openai/v1/responses')
    requests.push(String(init.body))
    const body = JSON.parse(String(init.body))
    const task = JSON.parse(body.input)
    assert.equal(body.model, 'staff')
    assert.equal(body.reasoning.effort, chosen.effort)
    let answer
    if (task.groups) {
      matches++
      assert.equal(task.groups.length, 1)
      answer = { matches: [{ group: 1, model: 1, evidence: 1 }] }
    } else if (task.品質確認) {
      checks++
      const rows = JSON.parse(task.品質確認.今回の入力).検証済み明細
      assert.equal(rows.length, 2)
      assert.ok(rows.some((row: string[]) => row[1] === model && row[2] === image.meterName))
      answer = hold
        ? { status: 'insufficient', reason: '照合根拠を確認できない' }
        : { status: 'pass', reason: '検証済み明細と照合' }
    } else {
      answer =
        task.turn === 1
          ? { action: 'propose', value: JSON.parse(task.今回の入力).検証結果.単価変更の影響 }
          : { action: 'accept', value: null }
    }
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify(answer) }],
        },
      ],
    })
  })

  await run()
  const first = (await job()).results[0]
  assert.equal(matches, 1)
  assert.equal(checks, 2)
  assert.equal(first.priceReview?.matching?.accepted, 1)
  assert.deepEqual(
    first.quality?.map((q) => [q.agent.model, q.status]),
    [
      [executionLabel(chosen), 'pass'],
      [executionLabel(chosen), 'pass'],
    ],
  )
  const accepted = first.priceReview!.rows.find((r) => r.current.meterId === image.meterId)!.current
  assert.equal(accepted.model, model)
  assert.equal(accepted.match?.sku, image.skuName)
  assert.equal(accepted.match?.product, image.productName)
  assert.equal(accepted.yen, image.retailPrice)
  assert.equal(accepted.effective, effective)
  assert.deepEqual(
    currentRates().find((r) => r.model === model),
    accepted,
  )
  assert.deepEqual(await published(), currentRates())

  image.retailPrice = 456.789123
  await run()
  const second = (await job()).results[0].priceReview!
  assert.equal(matches, 1)
  assert.equal(checks, 4)
  assert.equal(second.matching?.reused, 1)
  const changed = second.rows.find((r) => r.current.meterId === image.meterId)!
  assert.equal(changed.change, 'increase')
  assert.equal(changed.previous?.yen, accepted.yen)
  assert.equal(changed.current.yen, image.retailPrice)
  assert.deepEqual(
    currentRates().find((r) => r.model === model),
    changed.current,
  )
  const approved = await published()
  assert.deepEqual(approved, currentRates())

  hold = true
  image.retailPrice = 567.891234
  await assert.rejects(run(), Invalid)
  const held = await job()
  assert.equal(held.lastQualityHold?.quality[0].status, 'insufficient')
  assert.equal(held.results.length, 2)
  assert.equal(matches, 1)
  assert.deepEqual(await published(), approved)
  assert.deepEqual(currentRates(), approved)
  for (const raw of [
    known.meterId,
    image.meterId,
    known.retailPrice,
    accepted.yen,
    changed.current.yen,
    image.retailPrice,
    effective.slice(0, 10),
  ])
    assert.ok(requests.every((request) => !request.includes(String(raw))))
})

test('標準定例の担当には現行の指示を登録し、異なる指示を再起動で自動承認しない', async (t) => {
  const { db, seeded } = await install(t)
  const state = structuredClone(seeded.state)
  const jobs = state.assignments.filter((j) => j.presetId === 'prices' || j.presetId === 'catalog')
  assert.equal(jobs.length, 2)
  for (const job of jobs) {
    assert.deepEqual(await db.directory.steps(job), presetDesign(job.presetId!).steps)
    assert.ok(authorized(job))
    job.steps[0].instruction = '別の指示'
    job.presetApproval!.fingerprint = designDigest(job)
  }
  await db.change('different-design', seeded.seq, () => ({
    state,
    event: { actor: 'VIVANT', action: 'init', target: 'platform', label: '登録' },
  }))
  const saved = await installDefaults(db)
  for (const original of jobs) {
    const job = saved.state.assignments.find((j) => j.id === original.id)!
    assert.equal(authorized(job), false)
    assert.deepEqual(job.steps, original.steps)
    assert.deepEqual(job.presetApproval, original.presetApproval)
  }
})

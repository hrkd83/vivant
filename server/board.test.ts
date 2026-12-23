import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import { advisoryFixture } from './advisoryFixture.ts'
import { reportText } from './advisoryReport.ts'
import { openLedger } from './ledger.ts'
import {
  aiTextId,
  applyGrants,
  initAIConfig,
  installLocalFoundry,
  legacyGrants,
  setSetup,
} from './ai-config.ts'
import { apply, initial, Invalid } from './platform.ts'
import { authorized, qualityPassed, qualityTeamReady, qualityBallotRule } from './boardPolicy.ts'
import { seats } from './boardPolicy.ts'
import { qualityPosts, vivantPurpose } from './headquarters.ts'
import { boardScheduler } from './boardScheduler.ts'
import { ensurePresetAssignments, presetSeats } from './presetAssignments.ts'
import { createPresets } from './presets.ts'
import { preparePreset } from './presetWork.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { createOperations } from './operations.ts'
import type { Command, Session, NarrativeFields, FactCheckPlan } from './schema.ts'

const fields: NarrativeFields = {
  mission: '利用者の時間を守る',
  vision: '確認待ちをゼロに',
  values: '検証可能性',
  priorities: '品質優先',
  boundaries: '対外送信は人に委ねる',
  story: '創業の背景',
}
const model = {
  id: 'sim',
  protocol: 'LLM',
  model: 'sim',
  name: '試験モデル',
  url: 'https://sim.invalid/model',
}
const api = { id: 'orders', protocol: 'API', name: '発注台帳', url: 'https://example.invalid/list' }

function maskAdvisory(value: unknown) {
  return JSON.parse(
    JSON.stringify(value).replace(/業務側|接続側|判断する人|権限管理側|正解の一覧/gu, '＊＊'),
  )
}

async function setup(
  t: TestContext,
  external = false,
  foundry?: { sol: boolean; fixed?: boolean; routing?: boolean; extraExecution?: string },
  factCheck?: FactCheckPlan,
) {
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model, api]) })
  if (foundry) {
    const route = { resource: 'board-test', keyResourceGroup: 'test-group' }
    process.env.VIVANT_RUNTIME = 'local-container'
    process.env.VIVANT_AI_CONFIG = ''
    installLocalFoundry(
      JSON.stringify({
        text: { ...route, deployment: 'gpt-6-luna' },
        voice: { ...route, deployment: 'gpt-live-1' },
        ...(foundry.routing && {
          decision: { ...route, deployment: 'decision-1-1' },
          executionModels: [
            'gpt-6-luna',
            'gpt-6.1-sol',
            ...(foundry.extraExecution ? [foundry.extraExecution] : []),
          ],
        }),
        organization: {
          text: 'board-test/gpt-6-luna',
          voice: 'board-test/gpt-live-1',
          ...(foundry.sol && { sol: 'board-test/gpt-6.1-sol' }),
        },
      }),
      'fake-account-key-for-tests-only',
    )
    t.after(() => initAIConfig())
  }
  const db = await openLedger<Session>({ dir: 'memory://' })
  const operations = createOperations()
  const scheduler = boardScheduler(db, operations)
  t.after(async () => {
    await operations.close()
    await scheduler.close()
    await db.close()
  })
  const target = crypto.randomUUID()
  const mode = {
    rejectUntil: 0,
    policy: 'keep',
    vetoPolicy: false,
    malformed: false,
    counts: 0,
    reads: 0,
    improve: false,
    stepCount: 1,
    missingLast: false,
    reuseName: false,
    rejectStaff: false,
    firstStaff: 1 as number | string,
    newStaff: undefined as number | undefined,
    malformedLabel: false,
    failSol: false,
    workOutput: '内部成果物本文' as string | ReturnType<typeof advisoryFixture>,
    routes: {} as Record<string, { model: string; effort: string }>,
    selectionReason: 'precision',
    connectionReason: '対象資料のみ',
    details: '',
    assessment: 'met',
    quality: {} as Record<string, string>,
    factCheck: undefined as FactCheckPlan | undefined,
    remedy: '',
    rejectPost: false,
    technicalObjection: '',
    disposition: '',
    identicalPlan: false,
    advisoryDissent: false,
    advisoryRevision: undefined as
      { reason: string; revised: ReturnType<typeof advisoryFixture> } | undefined,
    blogRevision: undefined as { reason: string; body: string } | undefined,
    beforeVote: async (_role: string) => {},
  }
  const inputs: any[] = []
  const requests: string[] = []
  const current = async () => (await db.read())!.state.assignments[0]
  const send = async (cmd: Command) => apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, true)
  await db.change('init', 0, () => {
    const m = initial()
    m.state.assignments = [
      {
        id: target,
        brief: factCheck ? '架空の国の物語を創作' : '整理',
        outcome: factCheck ? '短編' : '一覧',
        ...(factCheck && { factCheck }),
        rules: '不明点は記録',
        steps: [{ role: '整理', name: 'AIソラ', instruction: '元の工程' }],
        model: foundry && !foundry.fixed ? aiTextId : model.id,
        approved: false,
        results: [],
        sources: [
          external
            ? { name: '台帳', scope: '公開', route: 'API', endpoint: api.id, operation: 'GET /list' }
            : { name: '文書', scope: '本文', route: 'manual', endpoint: '', operation: '' },
        ],
        discussion: [{ question: '他の会話本文', answer: '秘密の相談', model: 'sim' }],
      },
    ]
    return m
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === api.url) {
      mode.reads++
      return Response.json({ text: '台帳の生データ' })
    }
    requests.push(String(init.body))
    const body = JSON.parse(String(init.body))
    if (url === 'https://board-test.services.ai.azure.com/providers/microsoft/v1/systemone') {
      assert.ok(foundry?.routing)
      assert.doesNotMatch(
        JSON.stringify(body.state),
        /他の会話本文|秘密の相談|台帳の生データ|内部成果物本文|非公開資料名|入力資料/,
      )
      const choice = mode.routes[body.state.role] ?? { model: 'luna', effort: 'low' }
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: {
          model: { choice: choice.model },
          effort: { choice: choice.effort },
          ...(body.questions.capability && { capability: { choice: 'generate' } }),
          route: { choice: mode.selectionReason },
        },
      })
    }
    const responses = url === 'https://board-test.openai.azure.com/openai/v1/responses'
    if (!responses) assert.equal(url, model.url)
    if (mode.failSol && body.model === 'gpt-6.1-sol') return new Response(null, { status: 503 })
    const payload = JSON.parse(responses ? body.input : body.messages[1].content)
    const { 担当: role, 審議資料: agenda } = payload
    function response(value: unknown) {
      const text = typeof value === 'string' ? value : JSON.stringify(value)
      if (responses)
        return Response.json({
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
        })
      return Response.json({ choices: [{ message: { role: 'assistant', content: text } }] })
    }
    if (responses && payload.step && payload.role && body.text?.format?.schema?.properties?.route) {
      assert.equal(body.model, 'gpt-6-luna')
      assert.doesNotMatch(body.input, /他の会話本文|秘密の相談|入力資料/)
      return response({
        model: 'luna',
        effort: 'low',
        route: mode.selectionReason,
        ...(payload.step !== '品質確認' && { capability: 'generate' }),
      })
    }
    if (payload.経営ブログ) {
      assert.equal(body.model, 'gpt-6.1-sol')
      assert.doesNotMatch(JSON.stringify(payload), /他の会話本文|秘密の相談|非公開資料名/)
      if (mode.blogRevision && payload.修正指摘)
        return response({ title: '一つの問い', body: mode.blogRevision.body })
      return response({ title: '一つの問い', body: 'もし、今の作業を減らすなら何を確かめますか。' })
    }
    if (payload.外部接続の改善提案会議) {
      assert.equal(body.model, 'gpt-6.1-sol')
      assert.equal(body.reasoning.effort, 'high')
      assert.doesNotMatch(
        JSON.stringify(payload),
        /他の会話本文|秘密の相談|台帳の生データ|内部成果物本文|非公開資料名|入力資料|https?:\/\//,
      )
      const report = payload.外部接続の改善提案会議
      if (role === '分析担当') return response({ analysis: '手入力の現状を確認' })
      assert.equal(report.分析, '手入力の現状を確認')
      const candidate = report.台帳.対象件数 > 0
      if (role === '接続設計担当')
        return response({
          candidate,
          target: candidate ? 1 : 0,
          plan: candidate ? '台帳の読み取りを比較' : '対象がない',
        })
      assert.ok(seats.includes(role))
      assert.equal(report.意見, undefined)
      assert.equal(report.接続案.candidate, candidate)
      const support = candidate && !(mode.advisoryDissent && role === 'CRO')
      return response({ support, reason: support ? '精度の改善を検証' : '証拠が足りない' })
    }
    const evaluation = payload.審議資料
    if (evaluation?.工程別の単体評価)
      return response({
        steps: evaluation.工程別の単体評価.map((s: { number: number }) => ({
          step: s.number,
          question: '',
          options: [],
          tools: [],
          branches: [],
          probes: [{ input: '合成ケース', expected: '代表例の基準' }],
        })),
      })
    if (evaluation?.単体評価の採点) return response({ verdicts: [{ a: true, b: true }] })
    if (payload.今回の入力 === '合成ケース') return response({ value: '合成ケースの結果' })
    if (payload.品質確認) {
      assert.ok(Object.hasOwn(qualityPosts, role))
      if (mode.advisoryRevision && role === '独立レビュー担当') {
        const masked = maskAdvisory(payload.品質確認)
        if (masked.確認対象.準備手順.R1.includes('＊＊'))
          return response({ status: 'clarify', reason: mode.advisoryRevision.reason })
      }
      if (
        mode.blogRevision &&
        role === '独立レビュー担当' &&
        !payload.品質確認.確認対象.includes(mode.blogRevision.body)
      )
        return response({ status: 'clarify_draft', reason: mode.blogRevision.reason })
      return response({ status: mode.quality[role] ?? 'pass', reason: '原文との一致を検証' })
    }
    if (!agenda)
      return response(
        responses
          ? payload.turn === 1
            ? {
                action: 'propose',
                value:
                  mode.advisoryRevision && payload.補足?.品質指摘への対応
                    ? mode.advisoryRevision.revised
                    : payload.変更できる段落番号 &&
                        typeof mode.workOutput === 'string' &&
                        mode.workOutput.includes('\n')
                      ? { title: mode.workOutput.split('\n')[0], changes: [] }
                      : mode.workOutput,
              }
            : { action: 'accept', value: null }
          : '内部成果物本文',
      )
    if (agenda.隔離試行) {
      assert.deepEqual(agenda.隔離試行.試行成果, mode.workOutput)
      return response({
        status: mode.assessment,
        ...(mode.remedy && { remedy: mode.remedy }),
        reason: '形式照合',
      })
    }
    assert.ok((responses ? body.instructions : body.messages[0].content).includes(vivantPurpose))
    assert.doesNotMatch(
      JSON.stringify(payload),
      /他の会話本文|秘密の相談|台帳の生データ|内部成果物本文|機密の判断理由|非公開資料名/,
    )
    assert.equal(payload.企業の原則.ミッション, fields.mission)
    inputs.push(payload)
    if (role === '接続設計担当')
      return response({
        ...(external && { choices: Object.fromEntries(agenda.候補.map((e: { ID: string }) => [e.ID, 1])) }),
        reason: mode.connectionReason,
      })
    if (role === '分析担当') return response({ summary: mode.details + '分析結果。検証工程を見直す。' })
    if (role === '業務デザイナー')
      return response({
        factCheck: mode.factCheck,
        instructions: Array.from({ length: mode.stepCount }, () =>
          mode.identicalPlan ? '元の工程' : '検証を追加' + ++mode.counts,
        ),
      })
    if (role === '組織デザイナー') {
      const slots = Array.from({ length: mode.stepCount }, (_, i) => 'step_' + (i + 1))
      assert.deepEqual(Object.keys(agenda.改善工程), slots)
      if (mode.missingLast) slots.pop()
      const roster = agenda.在籍者
      for (const [i, p] of roster.entries()) {
        assert.deepEqual(p, { id: i + 1, role: p.role })
        assert.ok(p.role)
      }
      const id = mode.newStaff ?? roster.length + 1
      if (mode.rejectStaff)
        return Response.json({ error: { code: 'PII_MASKING_DOCUMENT_REJECTED' } }, { status: 422 })
      return response({
        staff: Object.fromEntries(slots.map((slot, i) => [slot, i % 2 ? id : mode.firstStaff]).reverse()),
        additions:
          slots.length > 1
            ? [
                {
                  id,
                  name: mode.reuseName ? 'AIソラ' : 'AIアオ',
                  role: mode.malformedLabel && !payload.出力形式の補正 ? '長い役職'.repeat(20) : '確認',
                },
              ]
            : [],
      })
    }
    if (role === 'CEO' && !agenda.審議)
      return response({
        role: 'CRO',
        action: mode.policy,
        principle: mode.details + (mode.policy === 'revise' ? '照合は二回' : '必ず照合'),
        why: mode.details + '品質向上を検証',
      })
    assert.ok(payload.行動指針)
    if (agenda.段階 === 'pre' || agenda.段階 === 'post')
      assert.ok((responses ? body.instructions : body.messages[0].content).includes(qualityBallotRule))
    await mode.beforeVote(role)
    if (role === 'CAIO' && mode.malformed) return response({ approve: true })
    const objection = role === 'CTO' && agenda.段階 === 'post' && mode.technicalObjection
    const reject =
      !!objection ||
      (role === 'CRO' && (agenda.段階 === 'post' ? mode.rejectPost : agenda.審議回 <= mode.rejectUntil))
    return response({
      approve: !reject,
      ...(mode.disposition && { remedy: reject ? objection || mode.disposition : 'none' }),
      reason: mode.details + (reject ? '根拠不足' : '担当範囲を確認'),
      risk: reject ? mode.details + '見落とし' : '',
      directive:
        reject || (mode.improve && role === 'CAIO' && agenda.審議 === 'health')
          ? mode.details + '照合してから提出'
          : '',
      ...(agenda.現行方針の変更案?.action &&
        agenda.現行方針の変更案.action !== 'keep' && {
          supportPolicy: !(role === 'CFO' && mode.vetoPolicy),
        }),
    })
  })
  const register = () =>
    send({
      action: 'narrative',
      version: 0,
      fields,
      sources: [{ name: '非公開資料名', quotes: { mission: fields.mission } }],
    })
  return { db, mode, register, target, inputs, current, send, scheduler, requests }
}

function staffingRequests(requests: string[]) {
  return requests.map((raw) => JSON.parse(raw)).filter((b) => b.text?.format.schema.properties.staff)
}

test('組織設計には担当番号と職務を渡し、現行の名簿と接続資料を重複送信しない', async (t) => {
  const { register, send, current, target, mode, requests } = await setup(t, false, { sol: true })
  await register()
  mode.rejectUntil = 1
  mode.stepCount = 2
  mode.factCheck = withFacts
  mode.connectionReason = '接続に限定した根拠'
  await send({ action: 'approve', target })
  const [body] = staffingRequests(requests)
  const agenda = JSON.parse(body.input).審議資料
  assert.deepEqual(agenda.現行, {
    目的: '整理',
    成果と完了条件: '一覧',
    手順と制約: '不明点は記録',
    確認事項: [],
  })
  assert.deepEqual(agenda.在籍者, [{ id: 1, role: '整理' }])
  assert.deepEqual(agenda.新規担当番号, [2, 3])
  assert.deepEqual(agenda.改善後の事実照合の計画, withFacts)
  assert.match(agenda.改善指示[0], /照合してから提出/)
  assert.doesNotMatch(body.input, /AIソラ|元の工程|接続に限定した根拠|分析結果/)
  const schema = body.text.format.schema
  assert.ok(body.instructions.includes(JSON.stringify(schema)))
  const choice = { type: 'integer', enum: [1, 2, 3] }
  assert.deepEqual(schema.properties.staff.properties, { step_1: choice, step_2: choice })
  assert.deepEqual(schema.properties.additions.items.properties.id, { type: 'integer', enum: [2, 3] })
  const steps = (await current()).candidate?.decision.proposal?.steps
  assert.deepEqual(
    steps?.map((step) => step.name),
    ['AIソラ', 'AIアオ'],
  )
})

test('組織設計を接続先が拒否した場合は再送・別モデルでの再試行・配置をしない', async (t) => {
  const { register, send, current, target, mode, requests } = await setup(t, false, { sol: true })
  await register()
  mode.rejectUntil = 1
  mode.rejectStaff = true
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  const calls = staffingRequests(requests)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'gpt-6.1-sol')
  const job = await current()
  assert.match(job.boardError ?? '', /個人情報保護処理.*422/)
  assert.equal(job.approved, false)
  assert.equal(job.candidate, undefined)
  assert.equal(job.steps[0].instruction, '元の工程')
})

test('文字列と範囲外の担当番号、現職番号を使った新規採用は拒否する', async (t) => {
  const { register, send, current, target, mode } = await setup(t)
  await register()
  mode.rejectUntil = 1
  mode.stepCount = 2
  for (const [first, added] of [
    ['1', 2],
    [4, 2],
    [1, 1],
    [1, 4],
  ] as const) {
    mode.firstStaff = first
    mode.newStaff = added
    await assert.rejects(send({ action: 'approve', target }), Invalid)
    const job = await current()
    assert.equal(job.approved, false)
    assert.equal(job.candidate, undefined)
    assert.equal(job.steps.length, 1)
  }
})

async function trialPending(send: (cmd: Command) => Promise<unknown>, job: Session['assignments'][number]) {
  assert.ok(job.candidate)
  await send({ action: 'trial', target: job.id, decision: job.candidate.decision.id, text: '入力資料' })
}

test('本部の品質確認担当を2人確保できないときは投票前に止め、試行を許可しない', async (t) => {
  const { db, register, send, target, current, requests } = await setup(t)
  await register()
  const resolve = db.headquarters
  assert.equal(await qualityTeamReady(resolve, await current()), true)
  const first = await resolve('ファクトチェッカー')
  const count = requests.length
  t.mock.method(db, 'headquarters', async (role: string) =>
    role === '独立レビュー担当' ? first : resolve(role),
  )
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.equal(requests.length, count)
  assert.equal((await current()).candidate, undefined)
})

for (const sol of [false, true]) {
  test((sol ? 'Sol' : '登録LLM') + 'でも分析後に全席同時に独立審議し、到着分だけ進捗に反映', async (t) => {
    const { register, send, current, target, inputs, mode, db } = await setup(
      t,
      false,
      sol ? { sol } : undefined,
    )
    await register()
    let release!: () => void
    const allRequested = new Promise<void>((resolve) => {
      release = resolve
    })
    // An individual response is impossible until all 5 requests have begun.
    // Don't rely on elapsed durations or the scheduler's completion order.
    const entered = new Set<string>()
    let timer: NodeJS.Timeout | undefined
    t.after(() => clearTimeout(timer))
    mode.beforeVote = async (role) => {
      timer ??= setTimeout(release, 30000)
      entered.add(role)
      if (entered.size === seats.length) release()
      await allRequested
      assert.equal(entered.size, seats.length)
    }
    const observations: NonNullable<Session['active']>[] = []
    const change = db.change.bind(db)
    t.mock.method(db, 'change', async (...args: Parameters<typeof change>) => {
      const value = await change(...args)
      if (value.state.active?.review) observations.push(structuredClone(value.state.active))
      return value
    })
    await send({ action: 'approve', target })
    const pre = (await current()).candidate!.decision
    assert.deepEqual(
      inputs.slice(0, 2).map((p) => p.担当),
      ['接続設計担当', '分析担当'],
    )
    assert.equal(inputs[1].審議資料.接続根拠, mode.connectionReason)
    const briefings = inputs.slice(2).map((p) => p.審議資料)
    assert.equal(briefings.length, seats.length)
    assert.equal(new Set(briefings.map((p) => JSON.stringify(p))).size, 1)
    assert.equal(briefings[0].分析, pre.analysis)
    assert.equal(briefings[0].固定品質検査のモデル, briefings[0].試行の実行モデル)
    for (const { 現在の移管状況: status } of inputs) {
      const info = status.今回の設計負荷
      assert.equal(info.業務担当数, 1)
      assert.deepEqual(info.固定品質検査, [
        { 職務: 'ファクトチェッカー', 担当: 'AIシオリ', 応答回数: 1 },
        { 職務: '独立レビュー担当', 担当: 'AIリツ', 応答回数: 1 },
      ])
      assert.deepEqual(info.一件完走時の業務モデル応答回数, { 最小: sol ? 4 : 3, 上限: 24 })
    }
    assert.match(pre.meter!, /接続設計担当の実行記録から応答1回、起動から回収まで[0-9]+ミリ秒/)
    assert.equal(inputs[1].審議資料.基盤の点検結果, pre.meter)
    assert.equal(briefings[0].基盤の点検結果, pre.meter)
    assert.match(pre.analysis!, /分析結果/)
    assert.match(briefings[0].試行条件, /1回に限り有効/)
    const progress = observations.map((s) => s.review!)
    assert.deepEqual(
      progress.slice(0, 2).map((r) => r.phase),
      ['connection', 'analysis'],
    )
    assert.deepEqual(
      progress.filter((r) => r.votes.length).map((r) => r.votes.length),
      [1, 2, 3, 4, 5],
    )
    for (const entry of progress.filter((r) => r.phase === 'voting')) {
      assert.equal(entry.analysis, pre.analysis)
      for (const vote of entry.votes)
        assert.deepEqual(
          vote,
          pre.votes.find((v) => v.role === vote.role),
        )
    }
    assert.equal(new Set(observations.at(-1)!.agents!.map((a) => a.id)).size, seats.length + 2)
    assert.deepEqual(
      pre.votes.map((v) => v.role),
      seats,
    )
  })
}

for (const post of [false, true]) {
  test(
    (post ? '試行後' : '試行前') + 'に同じ版を再提案しても再投票・再試行せず、直前の保留を維持',
    async (t) => {
      const { register, send, current, target, inputs, mode, db } = await setup(t)
      await register()
      mode.disposition = 'redesign'
      mode.identicalPlan = true
      mode.rejectUntil = post ? 0 : 1
      mode.rejectPost = post
      await send({ action: 'approve', target })
      if (post) await trialPending(send, await current())
      const job = await current()
      assert.ok(!authorized(job))
      const latest = job.lastReview!
      assert.equal(latest.redesignStopped, 'unchanged')
      assert.equal(latest.status, 'held')
      assert.equal(latest.stage, post ? 'post' : 'pre')
      assert.equal(latest.trial?.passed, post ? true : undefined)
      assert.equal(inputs.filter((p) => p.担当 === 'CRO').length, post ? 2 : 1)
      assert.equal(inputs.filter((p) => p.担当 === '業務デザイナー').length, 1)
      const [record] = await db.priorMinutes(target)
      assert.match(record.summary, /再投票を停止/)
      assert.equal(record.rounds.length, 1)
      assert.ok(record.rounds[0].agents.some((a) => a.role === '業務デザイナー'))
    },
  )
}

test('試行後に測定の補完のみが必要なら同案を自動再送せず、各票と対策を残す', async (t) => {
  const { register, send, current, target, inputs, mode } = await setup(t)
  await register()
  mode.disposition = 'measurement'
  mode.rejectPost = true
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  const job = await current()
  assert.ok(!authorized(job))
  assert.equal(job.lastReview?.stage, 'post')
  assert.equal(job.lastReview?.round, 2)
  assert.equal(job.lastReview?.trial?.passed, true)
  assert.equal(job.lastReview?.votes.find((v) => !v.approve)?.remedy, 'measurement')
  assert.equal(job.lastReview?.risks?.[0].mitigation, '照合してから提出')
  assert.equal(inputs.filter((p) => p.担当 === '業務デザイナー').length, 0)
})

test('試行後の修正では直前の実測を繰り越し、変更版の分析・再承認・再試行を経て切替', async (t) => {
  const { register, send, current, target, inputs, mode, db } = await setup(t)
  await register()
  mode.disposition = 'redesign'
  mode.rejectPost = true
  await send({ action: 'approve', target })
  const candidate = (await current()).candidate!
  mode.beforeVote = async () => {
    if (mode.counts) mode.rejectPost = false
  }
  await trialPending(send, await current())
  const [meeting] = await db.priorMinutes(target)
  const [held, next, final] = meeting.rounds
  assert.deepEqual(
    meeting.rounds.map((r) => [r.round, r.stage, r.status]),
    [
      [2, 'post', 'held'],
      [3, 'pre', 'approved'],
      [4, 'post', 'approved'],
    ],
  )
  assert.equal(held.trial?.preId, candidate.decision.id)
  assert.equal(final.trial?.preId, next.id)
  assert.notEqual(final.fingerprint, held.fingerprint)
  assert.notEqual(final.trial?.digest, held.trial?.digest)
  const redesign = inputs.slice(inputs.findIndex((p) => p.担当 === '業務デザイナー'))
  assert.deepEqual(
    redesign.slice(0, 4).map((p) => p.担当),
    ['業務デザイナー', '組織デザイナー', '接続設計担当', '分析担当'],
  )
  for (const input of redesign) {
    assert.equal(input.現在の移管状況.直近の試行.根拠, held.trial?.evidence)
    assert.equal(input.現在の移管状況.直近の試行.検査対象の版, held.fingerprint)
  }
  assert.equal(redesign[3].審議資料.設計.工程[0].instruction, '検証を追加1')
  assert.match(redesign[3].審議資料.改善指示[0], /照合してから提出/)
  assert.ok(authorized(await current()))
})

test('承認済みのSolで開始審議と定例会の全席を高推論にし、業務の実行モデルは保持する', async (t) => {
  const { register, send, target, current, mode, inputs, requests } = await setup(t, false, { sol: true })
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '入力資料' })
  mode.improve = true
  await send({ action: 'reviewBoard', target })
  const job = await current()
  assert.ok(authorized(job))
  const trial = job.board!.trial!
  assert.ok(qualityPassed(trial, [job]))
  assert.equal(qualityPassed(trial, [job, job]), false)
  assert.equal(qualityPassed({ ...trial, quality: trial.quality!.toReversed() }, [job]), false)
  assert.equal(qualityPassed({ ...trial, quality: trial.quality!.slice(0, 1) }, [job]), false)
  for (const checks of [trial.quality, job.results[0].quality]) {
    assert.deepEqual(
      checks?.map((q) => q.role),
      Object.keys(qualityPosts),
    )
    assert.ok(checks!.every((q) => q.status === 'pass' && q.agent.model === 'GPT-6 Luna'))
  }
  const failed = structuredClone(job)
  failed.board!.trial!.quality![1].status = 'revise'
  assert.ok(!authorized(failed))
  assert.deepEqual(
    requests
      .map((raw) => JSON.parse(JSON.parse(raw).input))
      .filter((p) => p.品質確認)
      .map((p) => p.担当),
    Array.from({ length: 3 }, () => Object.keys(qualityPosts)).flat(),
  )
  assert.equal(job.model, aiTextId)
  assert.equal(job.board?.kind, 'improvement')
  assert.deepEqual(
    new Set(inputs.map((i) => i.担当)),
    new Set(['接続設計担当', '分析担当', '業務デザイナー', '組織デザイナー', ...seats]),
  )
  const agents = [...job.boardHistory!, job.board!].flatMap((d) => d.agents)
  assert.ok(agents.length >= seats.length * 3)
  assert.ok(agents.every((a) => a.model === 'GPT-6.1 Sol'))
  for (const raw of requests) {
    const body = JSON.parse(raw)
    if (body.model === 'gpt-6-luna') {
      const payload = JSON.parse(body.input)
      assert.ok(payload.turn || payload.品質確認)
      continue
    }
    assert.equal(body.model, 'gpt-6.1-sol')
    assert.deepEqual(body.reasoning, { effort: 'high' })
    assert.equal(body.max_output_tokens, 9000)
    const knowledge = JSON.parse(JSON.parse(body.input).組織ナレッジ)
    assert.match(body.instructions, /今回の判断根拠に使った場合だけ/)
    assert.match(body.instructions, /先例が無関係なら引用不要/)
    if (JSON.parse(body.input).現在の移管状況?.前回決議以降) {
      assert.match(knowledge.関連する判断[0].出典, /^記録 #\d+$/)
      assert.equal(knowledge.関連する判断[0].種別, '開始審議')
    }
    assert.equal(body.text.format.name, 'vivant_agent')
    assert.equal(body.text.format.strict, true)
    assert.equal(body.text.format.schema.additionalProperties, false)
  }
})

const creation = { required: false, reason: '実在の人物や出来事を扱わない純粋な創作' }
const withFacts = { required: true, reason: '原資料との照合が必要' }

function selections(requests: string[]) {
  return requests.map((raw) => JSON.parse(raw)).filter((b) => b.questions?.model)
}

test('工程と品質担当ごとのモデルを試行前に決め、入力待ちの再開と通常実行では同じ計画を使う', async (t) => {
  const { register, send, current, target, mode, inputs, requests } = await setup(t, false, {
    sol: true,
    routing: true,
  })
  await register()
  mode.routes.ファクトチェッカー = { model: 'sol61', effort: 'high' }
  await send({ action: 'approve', target })
  const draft = await current()
  const proposal = draft.candidate!.decision.proposal!.executionPlan!
  assert.equal(draft.executionPlan, undefined)
  assert.equal(proposal.steps[0].model, 'gpt-6-luna')
  assert.equal(proposal.quality.ファクトチェッカー?.model, 'gpt-6.1-sol')
  assert.equal(proposal.quality.独立レビュー担当?.effort, 'low')
  assert.deepEqual(
    new Set(selections(requests).map((b) => b.state.role)),
    new Set(['整理', ...Object.keys(qualityPosts)]),
  )
  const seats = inputs.filter((p) => p.審議資料.審議 === 'launch')
  assert.equal(seats.length, 5)
  for (const seat of seats) {
    assert.deepEqual(seat.審議資料.設計.実行モデル, proposal)
    assert.deepEqual(seat.審議資料.固定品質検査のモデル, proposal.quality)
    const workload = seat.現在の移管状況.今回の設計負荷
    assert.equal(workload.工程別の負荷[0].推論強度, 'low')
    assert.equal(workload.固定品質検査[0].推論強度, 'high')
  }
  // The selector now prefers another model. Neither consuming the trial permit
  // nor running the approved work should consult it again.
  mode.routes.整理 = { model: 'sol61', effort: 'high' }
  await trialPending(send, draft)
  await send({ action: 'run', target, text: '入力資料' })
  const job = await current()
  assert.ok(authorized(job))
  assert.deepEqual(job.executionPlan, proposal)
  assert.deepEqual(job.board?.trial?.executionPlan, proposal)
  assert.deepEqual(job.results[0].executionPlan, proposal)
  assert.equal(selections(requests).length, 3)
  for (const raw of requests) {
    const body = JSON.parse(raw)
    if (!body.input) continue
    const task = JSON.parse(body.input)
    if (task.今回の入力 === '合成ケース') continue
    const high = task.審議資料 || task.担当 === 'ファクトチェッカー'
    assert.equal(body.model, high ? 'gpt-6.1-sol' : 'gpt-6-luna')
    assert.equal(body.reasoning.effort, high ? 'high' : 'low')
  }
  const tampered = structuredClone(job)
  tampered.board!.trial!.executionPlan!.steps[0].effort = 'medium'
  assert.equal(authorized(tampered), false)
  await send({ action: 'reopen', target })
  assert.equal(authorized(await current()), false)
  await send({ action: 'approve', target })
  const next = await current()
  assert.equal(next.candidate?.decision.proposal?.executionPlan?.steps[0].model, 'gpt-6.1-sol')
  assert.equal(authorized(next), false)
  assert.equal(selections(requests).length, 6)
})

test('日次は現行版を点検後、推論強度だけの変更も試行前後で採決し、同じ案の再試行を省く', async (t) => {
  const { db, register, send, current, target, mode, inputs, requests } = await setup(t, false, {
    sol: true,
    routing: true,
  })
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '入力資料' })
  const original = await current()
  mode.routes.独立レビュー担当 = { model: 'luna', effort: 'medium' }
  await send({ action: 'reviewBoard', target })
  const updated = await current()
  assert.ok(authorized(updated))
  assert.deepEqual(updated.steps, original.steps)
  assert.equal(updated.executionPlan?.quality.独立レビュー担当?.effort, 'medium')
  assert.equal(updated.results[0].executionPlan?.quality.独立レビュー担当?.effort, 'low')
  const [meeting] = await db.priorMinutes(target)
  assert.deepEqual(
    meeting.rounds.map((d) => d.stage),
    ['monitor', 'pre', 'post'],
  )
  assert.deepEqual(meeting.rounds[0].proposal?.executionPlan, original.executionPlan)
  assert.deepEqual(meeting.rounds[1].proposal?.executionPlan, updated.executionPlan)
  assert.deepEqual(meeting.rounds[2].trial?.executionPlan, updated.executionPlan)
  assert.equal(inputs.filter((p) => p.担当 === '業務デザイナー').length, 0)
  assert.equal(selections(requests).length, 6)
  assert.match(JSON.stringify(selections(requests).at(-1).state), /推論回数/)
  mode.selectionReason = 'quality'
  await send({ action: 'reviewBoard', target })
  assert.equal(selections(requests).length, 9)
  assert.deepEqual(
    (await db.priorMinutes(target))[0].rounds.map((d) => d.stage),
    ['monitor'],
  )
  assert.deepEqual((await current()).executionPlan, updated.executionPlan)
})

test('選定役だけが廃止予定でも日次で検出し、許可済みの構造化出力へ二段階審議後に切り替える', async (t) => {
  const { db, register, send, current, target, requests } = await setup(t, false, {
    sol: true,
    routing: true,
  })
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '入力資料' })
  const original = await current()
  assert.equal(original.executionPlan?.router, 'Microsoft Decision-1.1')
  const catalog = currentCatalog()
  t.after(() => publishCatalog(catalog))
  const id = 'microsoft-decision-1.1'
  const retirement = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)
  publishCatalog({
    ...catalog,
    models: [{ id, provider: 'test', purpose: 'test', regions: [], retirement }],
  })
  requests.length = 0
  await send({ action: 'reviewBoard', target })
  const updated = await current()
  assert.ok(authorized(updated))
  assert.equal(updated.executionPlan?.router, 'GPT-6 Luna')
  assert.deepEqual(
    updated.executionPlan?.steps.map((c) => c.model),
    original.executionPlan?.steps.map((c) => c.model),
  )
  assert.equal(updated.results[0].executionPlan?.router, original.executionPlan?.router)
  assert.equal(selections(requests).length, 0)
  const [meeting] = await db.priorMinutes(target)
  assert.deepEqual(
    meeting.rounds.map((v) => v.stage),
    ['monitor', 'pre', 'post'],
  )
  assert.deepEqual(meeting.rounds[2].trial?.executionPlan, updated.executionPlan)
  publishCatalog({
    ...catalog,
    models: [{ id, provider: 'test', purpose: 'test', regions: [], retirement: '2000-01-01' }],
  })
  await send({ action: 'run', target, text: '入力資料' })
  assert.equal((await current()).results[0].executionPlan?.router, 'GPT-6 Luna')
  assert.equal(selections(requests).length, 0)
})

test('日次の議題・審議・選定は初期設定の共通モデルの廃止予定を検出し、個別計画の二段階承認後はその計画を優先する', async (t) => {
  const execution = 'gpt-6-terra'
  const { db, send, register, inputs, requests } = await setup(t, false, {
    sol: true,
    routing: true,
    extraExecution: execution,
  })
  const original = currentCatalog()
  t.after(() => publishCatalog(original))
  const retirement = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)
  const notices = [{ model: execution, retirement }]
  const grants = legacyGrants()
  const selected = {
    execution,
    board: 'gpt-6.1-sol',
    completedAt: new Date().toISOString(),
    bindings: Object.fromEntries(
      grants
        .filter((g) => ['gpt-6-luna', execution, 'gpt-6.1-sol'].includes(g.id))
        .map((g) => [g.id, g.binding!]),
    ),
  }
  applyGrants(grants)
  setSetup(selected)
  await register()
  const roster = await presetSeats(db.headquarters)
  const installed = await db.change('presets', (await db.read())!.seq, (prev) => {
    const state = { ...prev!, setup: selected, modelGrants: grants }
    ensurePresetAssignments(state, roster)
    return {
      state,
      teamChanges: state.assignments.filter((j) => j.presetApproval),
      event: { target: 'platform', actor: 'VIVANT', action: 'presets', label: '製品承認で登録' },
    }
  })
  publishCatalog({
    ...original,
    models: [{ id: execution, provider: 'test', purpose: 'test', regions: [], retirement }],
  })
  const daily = installed.state.assignments.find((j) => j.presetId === 'daily')!
  const target = daily.id
  const dashboard = await createPresets(db.presets).dashboard(installed.state)
  assert.match(dashboard.presets.find((j) => j.id === 'daily')!.summary, /廃止予定の利用モデル 1件/)
  async function agenda(state: Session) {
    return JSON.parse((await preparePreset(state, daily, t.signal)).text).業務 as {
      モデル移行候補: unknown[]
    }[]
  }
  const prior = await agenda(installed.state)
  assert.equal(prior.length, 6)
  for (const item of prior) assert.deepEqual(item.モデル移行候補, notices)
  const changed = await send({ action: 'reviewBoard', target })
  const approved = changed.state.assignments.find((j) => j.id === target)!
  assert.ok(authorized(approved))
  assert.deepEqual(
    (await db.priorMinutes(target))[0].rounds.map((r) => r.stage),
    ['monitor', 'pre', 'post'],
  )
  assert.equal(approved.executionPlan?.steps[0].model, 'gpt-6-luna')
  assert.deepEqual(changed.state.setup, selected)
  assert.deepEqual(changed.state.modelGrants, grants)
  const label = 'GPT-6 Terra・推論 medium'
  const votes = inputs.filter((p) => p.審議資料.段階 === 'monitor')
  assert.equal(votes.length, 5)
  for (const v of votes) {
    assert.deepEqual(v.廃止予定と移行対象, notices)
    assert.equal(v.審議資料.設計.実行モデル, label)
    assert.equal(v.審議資料.固定品質検査のモデル, label)
    assert.equal(v.審議資料.試行分析と審議のモデル, 'GPT-6.1 Sol')
    assert.equal(v.現在の移管状況.今回の設計負荷.固定品質検査[0].モデル, 'GPT-6 Terra')
  }
  const pre = inputs.find((p) => p.審議資料.段階 === 'pre')
  assert.equal(pre.審議資料.変更前の実行モデル, label)
  assert.deepEqual(pre.審議資料.設計.実行モデル, approved.executionPlan)
  assert.equal(selections(requests).length, 3)
  for (const s of selections(requests)) {
    assert.deepEqual(JSON.parse(s.state.retiring), notices)
    assert.equal(s.state.previous, 'GPT-6 Terra medium')
    assert.equal(s.questions.model.criteria.terra, undefined)
  }
  const next = await agenda(changed.state)
  assert.equal(next.filter((j) => j.モデル移行候補.length === 1).length, 5)
  inputs.length = 0
  await send({ action: 'reviewBoard', target })
  const monitor = inputs.find((p) => p.審議資料.段階 === 'monitor')
  assert.deepEqual(monitor.廃止予定と移行対象, [])
  assert.deepEqual(monitor.審議資料.設計.実行モデル, approved.executionPlan)

  // Retire the old default. Only the migrated routine may run, using its
  // approved agents and explicit plan. Neither mandatory channel is optional.
  publishCatalog({
    ...original,
    models: [{ id: execution, provider: 'test', purpose: 'test', regions: [], retirement: '2000-01-01' }],
  })
  const assigned = (await db.read())!.state.assignments.filter((j) => j.presetId)
  assert.equal(assigned.length, 6)
  assert.deepEqual(
    assigned.filter(authorized).map((j) => j.id),
    [target],
  )
  const ran = await send({ action: 'run', target, text: '' })
  const migrated = ran.state.assignments.find((j) => j.id === target)!
  assert.deepEqual(migrated.results[0].executionPlan, approved.executionPlan)
  assert.ok(migrated.results[0].agents?.every((a) => !a.model.includes('Terra')))
  for (const id of ['gpt-6-luna', selected.board]) {
    applyGrants(grants.filter((g) => g.id !== id))
    assert.equal(authorized(migrated), false)
    await assert.rejects(send({ action: 'run', target, text: '' }), Invalid)
  }
})

test('初期設定導入前の定例は組織の既定モデルの廃止を日次に通知し、選定接続がなければ変更しない', async (t) => {
  const { db, send, register, inputs, requests } = await setup(t, false, { sol: true })
  await register()
  const original = currentCatalog()
  t.after(() => publishCatalog(original))
  const model = 'gpt-6-luna'
  const retirement = new Date(Date.now() + 29 * 86400000).toISOString().slice(0, 10)
  publishCatalog({
    ...original,
    models: [{ id: model, provider: 'test', purpose: 'test', regions: [], retirement }],
  })
  const roster = await presetSeats(db.headquarters)
  const installed = await db.change('presets', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    ensurePresetAssignments(state, roster)
    return {
      state,
      teamChanges: state.assignments.filter((j) => j.presetApproval),
      event: { target: 'platform', actor: 'VIVANT', action: 'presets', label: '製品承認で登録' },
    }
  })
  assert.equal(installed.state.setup, undefined)
  const daily = installed.state.assignments.find((j) => j.presetId === 'daily')!
  const agenda = JSON.parse((await preparePreset(installed.state, daily, t.signal)).text)
  for (const row of agenda.業務) assert.deepEqual(row.モデル移行候補, [{ model, retirement }])
  const checked = await send({ action: 'reviewBoard', target: daily.id })
  const job = checked.state.assignments.find((j) => j.id === daily.id)!
  assert.equal(job.executionPlan, undefined)
  assert.equal(job.model, daily.model)
  assert.equal(job.board?.stage, 'monitor')
  assert.equal(selections(requests).length, 0)
  const votes = inputs.filter((p) => p.審議資料.段階 === 'monitor')
  assert.equal(votes.length, 5)
  for (const v of votes) {
    assert.deepEqual(v.廃止予定と移行対象, [{ model, retirement }])
    assert.equal(v.審議資料.設計.実行モデル, 'GPT-6 Luna')
  }
})

test('実行モデルを自動選定する場合はSolの審議経路がなければ他のモデルに投票させない', async (t) => {
  const { register, send, target, requests, current } = await setup(t, false, {
    sol: false,
    routing: true,
  })
  await register()
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.equal(requests.length, 0)
  assert.equal((await current()).candidate, undefined)
})

test('日次でモデルだけの変更を試行後に否決しても承認済みのモデルと既存成果を維持する', async (t) => {
  const { register, send, current, target, mode } = await setup(
    t,
    false,
    { sol: true, routing: true },
    creation,
  )
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '入力資料' })
  const original = await current()
  mode.routes.整理 = { model: 'sol61', effort: 'high' }
  mode.rejectPost = true
  mode.disposition = 'human'
  await send({ action: 'reviewBoard', target })
  const held = await current()
  assert.ok(authorized(held))
  assert.equal(held.lastReview?.stage, 'post')
  assert.equal(held.lastReview?.status, 'held')
  assert.equal(held.lastReview?.trial?.executionPlan?.steps[0].model, 'gpt-6.1-sol')
  assert.equal(held.lastReview?.trial?.executionPlan?.quality.ファクトチェッカー, undefined)
  assert.deepEqual(held.executionPlan, original.executionPlan)
  assert.deepEqual(held.results, original.results)
  assert.deepEqual(held.board, original.board)
})

test('再設計で改善指示を踏まえてモデルを選び直し、工程が同じでも別の版として再審議する', async (t) => {
  const { register, send, current, target, mode, requests } = await setup(t, false, {
    sol: true,
    routing: true,
  })
  await register()
  mode.rejectUntil = 1
  mode.identicalPlan = true
  mode.beforeVote = async () => {
    mode.routes.整理 = { model: 'sol61', effort: 'high' }
  }
  await send({ action: 'approve', target })
  const draft = await current()
  assert.equal(draft.candidate?.decision.round, 2)
  assert.equal(draft.candidate?.decision.proposal?.executionPlan?.steps[0].model, 'gpt-6.1-sol')
  assert.equal(selections(requests).length, 6)
  assert.match(JSON.stringify(selections(requests).at(-1).state), /照合してから提出/)
  await trialPending(send, draft)
  const updated = await current()
  assert.ok(authorized(updated))
  assert.equal(updated.executionPlan?.steps[0].model, 'gpt-6.1-sol')
})

test('純粋な創作への再設計で確認計画だけが変わっても再審議し、試行・納品でリツを維持、日次でシオリを再配置できる', async (t) => {
  const { register, send, target, current, mode, inputs, requests } = await setup(
    t,
    false,
    undefined,
    withFacts,
  )
  await register()
  mode.rejectUntil = 1
  mode.identicalPlan = true
  mode.factCheck = creation
  await send({ action: 'approve', target })
  const draft = await current()
  const permit = draft.candidate!.decision
  assert.deepEqual(draft.factCheck, withFacts)
  assert.deepEqual(permit.proposal?.factCheck, creation)
  assert.equal(permit.round, 2)
  const ballots = inputs.filter((p) => p.審議資料.審議回 === 2 && p.審議資料.審議)
  assert.equal(ballots.length, seats.length)
  for (const p of ballots) {
    assert.deepEqual(p.審議資料.設計.事実照合の計画, creation)
    const cost = p.現在の移管状況.今回の設計負荷
    assert.deepEqual(cost.固定品質検査, [{ 職務: '独立レビュー担当', 担当: 'AIリツ', 応答回数: 1 }])
    assert.deepEqual(cost.一件完走時の業務モデル応答回数, { 最小: 2, 上限: 20 })
  }
  assert.ok(requests.some((r) => r.includes('AIシオリの追加を改善指示')))
  await trialPending(send, draft)
  const approved = await current()
  assert.ok(authorized(approved))
  assert.deepEqual(approved.factCheck, creation)
  const trial = approved.board!.trial!
  assert.deepEqual(trial.factCheck, creation)
  assert.deepEqual(
    trial.quality?.map((q) => q.role),
    ['独立レビュー担当'],
  )
  assert.ok(qualityPassed(trial, [approved]))
  assert.equal(qualityPassed(trial, [{}]), false)
  assert.equal(qualityPassed(trial, [{ factCheck: withFacts }]), false)
  assert.equal(
    qualityPassed({ ...trial, factCheck: { required: false, reason: '変更後の理由' } }, [approved]),
    false,
  )
  assert.equal(authorized({ ...approved, factCheck: withFacts }), false)
  await send({ action: 'run', target, text: '入力資料' })
  mode.improve = true
  mode.factCheck = withFacts
  await send({ action: 'reviewBoard', target })
  const improved = await current()
  assert.ok(authorized(improved))
  assert.deepEqual(improved.results[0].factCheck, creation)
  assert.deepEqual(
    improved.results[0].quality?.map((q) => q.role),
    ['独立レビュー担当'],
  )
  assert.equal(improved.board?.kind, 'improvement')
  assert.deepEqual(improved.board?.proposal?.factCheck, withFacts)
  assert.deepEqual(improved.factCheck, withFacts)
  assert.deepEqual(
    improved.board?.trial?.quality?.map((q) => q.role),
    Object.keys(qualityPosts),
  )
})

test('創作でもリツの根拠不足を全員賛成で覆せず、棄却した計画は新しい設計に適用しない', async (t) => {
  const { register, send, target, current, mode } = await setup(t, false, undefined, withFacts)
  await register()
  mode.rejectUntil = 1
  mode.factCheck = creation
  mode.quality.独立レビュー担当 = 'insufficient'
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  const held = await current()
  assert.deepEqual(held.factCheck, withFacts)
  assert.deepEqual(held.lastReview?.proposal?.factCheck, creation)
  assert.deepEqual(
    held.lastReview?.trial?.quality?.map((q) => q.role),
    ['独立レビュー担当'],
  )
  assert.equal(held.lastReview?.status, 'held')
  assert.ok(held.lastReview?.votes.every((v) => v.approve))
  assert.equal(authorized(held), false)
})

test('創作の試行でリツが要修正とした後はシオリを含む版を再承認し、再試行が通るまで切り替えない', async (t) => {
  const { db, register, send, target, current, mode, inputs } = await setup(t, false, undefined, creation)
  await register()
  mode.identicalPlan = true
  mode.factCheck = withFacts
  await send({ action: 'approve', target })
  mode.quality.独立レビュー担当 = 'revise'
  mode.beforeVote = async () => {
    // Only the first trial's Ritsu assessment requests a correction.
    mode.quality.独立レビュー担当 = 'pass'
  }
  await trialPending(send, await current())
  const [meeting] = await db.priorMinutes(target)
  const [rejected, revised, final] = meeting.rounds
  assert.equal(rejected.status, 'held')
  assert.equal(rejected.trial?.quality?.[0].status, 'revise')
  assert.deepEqual(rejected.proposal?.factCheck, creation)
  assert.ok(rejected.votes.every((v) => v.approve))
  assert.equal(revised.stage, 'pre')
  assert.equal(revised.status, 'approved')
  assert.deepEqual(revised.proposal?.factCheck, withFacts)
  assert.equal(final.trial?.preId, revised.id)
  assert.deepEqual(
    final.trial?.quality?.map((q) => q.role),
    Object.keys(qualityPosts),
  )
  const changed = inputs.find((p) => p.担当 === '業務デザイナー')
  assert.deepEqual(changed.現在の移管状況.直近の試行.事実照合の計画, creation)
  const job = await current()
  assert.ok(authorized(job))
  assert.deepEqual(job.factCheck, withFacts)
})

test('再設計の計画が未指定なら以前の免除を引き継がず、理由の空欄も受理しない', async (t) => {
  const { register, send, target, current, mode } = await setup(t, false, undefined, creation)
  await register()
  mode.rejectUntil = 1
  mode.factCheck = { required: false, reason: '  ' }
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.equal((await current()).candidate, undefined)
  mode.factCheck = undefined
  await send({ action: 'approve', target })
  const draft = await current()
  assert.deepEqual(draft.factCheck, creation)
  assert.equal(draft.candidate!.decision.proposal?.factCheck, undefined)
  await trialPending(send, draft)
  const approved = await current()
  assert.ok(authorized(approved))
  assert.equal(approved.factCheck, undefined)
  assert.deepEqual(
    approved.board?.trial?.quality?.map((q) => q.role),
    Object.keys(qualityPosts),
  )
})

test('品質検査の根拠不足は分析担当の達成と全員賛成でも覆せず、試行のまま人へ返す', async (t) => {
  const { register, send, target, current, mode, inputs } = await setup(t)
  await register()
  mode.quality.ファクトチェッカー = 'insufficient'
  mode.assessment = 'met'
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  const job = await current()
  const last = job.lastReview!
  assert.equal(job.results.length, 0)
  assert.equal(last.stage, 'post')
  assert.equal(last.status, 'held')
  assert.equal(last.trial?.remedy, 'input')
  assert.equal(last.trial?.passed, false)
  assert.ok(last.votes.every((v) => v.approve))
  assert.ok(!authorized(job))
  const agenda = inputs.at(-1).審議資料.試行結果
  assert.equal(agenda.合格, false)
  assert.deepEqual(
    agenda.固定品質検査.map((q: { status: string }) => q.status),
    ['insufficient', 'pass'],
  )
  await assert.rejects(send({ action: 'run', target, text: '通常の資料' }), Invalid)
})

test('日次の接続根拠と長い判断理由は末尾の停止条件まで渡して保存する', async (t) => {
  const { target, register, send, mode, current, inputs, db } = await setup(t)
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '入力資料' })
  mode.rejectUntil = 1
  mode.policy = 'adopt'
  mode.details = '原文の記載と照合。'.repeat(125)
  mode.connectionReason = '記録 #9 を参照。'.padEnd(514, '根') + '権限未確認なら提出を必ず停止。'
  assert.equal(mode.connectionReason.length, 529)
  await send({ action: 'reviewBoard', target })
  assert.equal((await current()).board?.connection, mode.connectionReason)
  const votes = inputs.filter((p) => p.審議資料.審議 === 'improvement')
  for (const stage of ['pre', 'post']) {
    const roles = votes.filter((p) => p.審議資料.段階 === stage).map((p) => p.担当)
    assert.deepEqual(roles.toSorted(), seats.toSorted())
  }
  assert.ok(votes.every((p) => p.審議資料.接続根拠 === mode.connectionReason))
  const [meeting] = await db.priorMinutes(target)
  assert.equal(meeting.policy?.why, mode.details + '品質向上を検証')
  assert.equal(meeting.policy?.principle, mode.details + '必ず照合')
  assert.equal(meeting.rounds[0].analysis, mode.details + '分析結果。検証工程を見直す。')
  const hold = meeting.rounds[0].votes.find((v) => !v.approve)!
  assert.equal(hold.reason, mode.details + '根拠不足')
  assert.equal(hold.risk, mode.details + '見落とし')
  assert.equal(hold.directive, mode.details + '照合してから提出')
  mode.policy = 'keep'
  await send({ action: 'run', target, text: '変更後の資料' })
  mode.connectionReason = mode.details + '末尾の条件'
  await send({ action: 'reviewBoard', target })
  assert.equal((await current()).board?.connection, mode.connectionReason)
  inputs.length = 0
  await send({ action: 'run', target, text: '次の資料' })
  mode.connectionReason = '\0'
  await assert.rejects(send({ action: 'reviewBoard', target }), Invalid)
  assert.ok(authorized(await current()))
  assert.ok((await current()).reviewError)
  assert.ok(!inputs.some((p) => p.審議資料.審議 === 'improvement'))
})

test('Solの呼び出し失敗時は他モデルで審議せず未承認のままにする', async (t) => {
  const { register, send, target, current, mode, requests } = await setup(t, false, { sol: true })
  await register()
  mode.failSol = true
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.deepEqual(
    requests.map((raw) => JSON.parse(raw).model),
    ['gpt-6.1-sol'],
  )
  assert.equal((await current()).approved, false)
  assert.match((await current()).boardError ?? '', /503/)
})

for (const fixed of [false, true]) {
  test(
    fixed ? 'Sol承認後も固定モデルの業務は指定先で審議する' : 'Sol未承認の業務は既存のLunaで審議する',
    async (t) => {
      const { register, send, target, current, requests } = await setup(t, false, { sol: fixed, fixed })
      await register()
      await send({ action: 'approve', target })
      const job = await current()
      assert.ok(!authorized(job))
      assert.ok(
        job.candidate?.decision.agents.every((a) => a.model === (fixed ? model.name : 'GPT-6 Luna')),
      )
      assert.equal(requests.length, 2 + seats.length)
      for (const raw of requests) {
        const body = JSON.parse(raw)
        assert.equal(body.model, fixed ? model.model : 'gpt-6-luna')
        if (!fixed) assert.deepEqual(body.reasoning, { effort: 'low' })
      }
    },
  )
}

test('初期原則を必須にし、保留条件を3職に戻し再審議。実在する5人の試行後の承認で初めて配置', async (t) => {
  const { db, mode, register, target, inputs, current, send } = await setup(t)
  await assert.rejects(send({ action: 'approve', target }), /原則/)
  await register()
  await assert.rejects(send({ action: 'narrative', version: 0, fields }), /変更/)
  mode.rejectUntil = 1
  await send({ action: 'approve', target })
  const before = await current()
  assert.equal(before.candidate?.decision.round, 2)
  assert.ok(!authorized(before))
  assert.equal((await db.priorMinutes(target))[0].rounds[0].status, 'held')
  assert.equal((await db.directory.list()).filter((e) => e.scope === target).length, 0)
  await assert.rejects(send({ action: 'run', target, text: '先走り' }), Invalid)
  await trialPending(send, before)
  const job = await current()
  assert.ok(authorized(job))
  assert.equal(job.board?.stage, 'post')
  assert.ok(job.board?.trial?.passed)
  assert.equal(job.results.length, 0)
  await assert.rejects(trialPending(send, before), Invalid)
  assert.equal(job.steps[0].instruction, '検証を追加1')
  assert.equal(new Set(job.board?.votes.map((v) => v.employeeId)).size, 5)
  assert.deepEqual(
    job.board?.votes.map((v) => v.role),
    seats,
  )
  assert.ok(job.board?.agents.every((a) => a.runtime && a.outcome === 'completed'))
  assert.equal((await db.directory.list()).filter((e) => e.scope === target).length, 1)
  for (const role of ['業務デザイナー', '組織デザイナー', '接続設計担当']) {
    const material = inputs.filter((x) => x.担当 === role).at(-1).審議資料
    assert.match(JSON.stringify(material), /照合してから提出/)
  }
  await assert.rejects(
    send({ action: 'humanDecision', target, accept: true, reason: 'a', decision: job.board!.id }),
    Invalid,
  )
  await send({ action: 'narrative', version: 1, fields: { ...fields, values: '透明性' } })
  assert.equal((await current()).approved, false)
  assert.equal((await current()).boardQueue, 'launch')
  assert.equal((await db.directory.list()).find((x) => x.scope === target)?.status, 'suspended')
  await assert.rejects(send({ action: 'run', target, text: '内容' }), Invalid)
})

test('Webの試行用資料を取得できない理由を中断記録と画面に残し、試行の許可を再利用しない', async (t) => {
  const { register, target, current, send, db } = await setup(t, true)
  await register()
  await send({
    action: 'source',
    target,
    index: 0,
    source: {
      name: '売上発表',
      scope: 'プレスリリース',
      route: 'WEB',
      endpoint: 'vivant-web-page',
      operation: JSON.stringify({ url: 'https://public-board.demo.com/news' }),
    },
  })
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '127.0.0.1', family: 4 }])
  await send({ action: 'approve', target })
  const original = (await current()).candidate!.decision
  assert.equal(lookup.mock.callCount(), 0)
  const trial = () => send({ action: 'trial', target, decision: original.id, text: '' })
  await assert.rejects(trial(), /公開アドレスを確認できません.*自動再送していません/)
  const job = await current()
  assert.equal(job.approved, false)
  assert.equal(job.candidate, undefined)
  assert.match(job.boardError!, /公開アドレスを確認できません/)
  assert.equal(job.interruptedReview?.issue, job.boardError)
  assert.equal((await db.read())!.events[0].label, job.boardError)
  assert.doesNotMatch(job.boardError!, /127\.0\.0\.1|public-board/)
  await assert.rejects(trial(), Invalid)
  assert.equal(lookup.mock.callCount(), 1)
})

test('手渡しと登録先が混在しても、接続担当には後者だけを選択させる', async (t) => {
  const { db, register, target, current, send, inputs } = await setup(t, true)
  await register()
  await db.change('add-material', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    state.assignments[0].sources.unshift({
      name: '原典',
      scope: '本文',
      route: 'manual',
      endpoint: '',
      operation: '',
    })
    return { state, event: { action: 'source', target, label: '資料追加', actor: 'test' } }
  })
  await send({ action: 'approve', target })
  const [manual, external] = (await current()).candidate!.decision.proposal!.sources
  assert.equal(manual.endpoint, '')
  assert.equal(external.endpoint, api.id)
  const options = inputs.find((i) => i.担当 === '接続設計担当').審議資料.候補
  assert.deepEqual(
    options.map((e: { ID: string }) => e.ID),
    ['source_2'],
  )
})

test('新しい職務に既存社員の名前を付けた場合は配置を確定しない', async (t) => {
  const { mode, register, target, current, send } = await setup(t)
  await register()
  mode.stepCount = 2
  mode.rejectUntil = 1
  mode.reuseName = true
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.equal((await current()).approved, false)
  assert.equal((await current()).steps.length, 1)
})

test('8工程を2人で分担。1件でも割り当てに漏れがあれば反映せず、ID順に配置して全員で再審議', async (t) => {
  const { db, mode, register, target, current, send } = await setup(t)
  await register()
  mode.rejectUntil = 1
  mode.stepCount = 8
  mode.missingLast = true
  await assert.rejects(send({ action: 'approve', target }), Invalid)
  assert.equal((await current()).steps.length, 1)
  assert.equal((await current()).approved, false)
  mode.missingLast = false
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  const job = await current()
  assert.ok(authorized(job))
  assert.equal(job.board?.metrics.employees, 2)
  assert.equal((await db.directory.list()).filter((e) => e.scope === target).length, 2)
  assert.equal(job.steps.length, 8)
  for (const [index, step] of job.steps.entries()) {
    assert.equal(step.name, index % 2 ? 'AIアオ' : 'AIソラ')
    assert.equal(step.instruction, '検証を追加' + (9 + index))
  }
})

test('初回＋2回再設計しても意見が割れた場合だけ人間判断。過去の票と例外の理由は分離', async (t) => {
  const { db, mode, register, target, current, send } = await setup(t)
  await register()
  mode.rejectUntil = 3
  await send({ action: 'approve', target })
  const held = await current()
  assert.equal(held.approved, false)
  assert.equal(held.steps[0].instruction, '元の工程')
  const last = held.lastReview!
  assert.equal(last.round, 3)
  assert.deepEqual(last.risks, [{ role: 'CRO', risk: '見落とし', mitigation: '照合してから提出' }])
  assert.equal((await db.priorMinutes(target))[0].rounds.length, 3)
  assert.equal((await db.directory.list()).filter((e) => e.scope === target).length, 0)
  await assert.rejects(send({ action: 'run', target, text: 'x' }), Invalid)
  const judgment = {
    action: 'humanDecision',
    target,
    decision: last.id,
    accept: true,
    reason: '機密の判断理由'.repeat(100) + '本案に限る',
  } as const
  await assert.rejects(send({ ...judgment, decision: last.id + 'x' }), Invalid)
  await assert.rejects(send({ ...judgment, reason: ' ' }), Invalid)
  await send(judgment)
  const decided = await current()
  assert.ok(!authorized(decided))
  assert.equal(decided.boardQueue, 'launch')
  assert.equal(decided.lastReview?.status, 'held')
  assert.equal(decided.lastReview?.votes.filter((v) => v.approve).length, 4)
  await assert.rejects(send(judgment), Invalid)
  await assert.rejects(send({ action: 'run', target, text: '入力資料' }), Invalid)
  assert.equal((await current()).results.length, 0)
  const kb = await db.boardKnowledge()
  assert.equal(kb.minutes[0].kind, 'human')
  assert.equal(kb.minutes[0].rounds.at(-1)?.human?.reason, judgment.reason)
  assert.equal(kb.minutes[1].rounds.at(-1)?.human, undefined)
  assert.equal(kb.policies.length, 0)
})

test('最終案を人間が見送った場合は自動再開せず、同じ決議を後から上書きできない', async (t) => {
  const { db, mode, register, target, current, send, scheduler } = await setup(t)
  await register()
  mode.rejectUntil = 3
  await send({ action: 'approve', target })
  const decision = (await current()).lastReview!.id
  const review = {
    action: 'humanDecision',
    target,
    decision,
    accept: false,
    reason: '独立した検証が必要',
  } as const
  await send(review)
  await scheduler.check()
  const state = await current()
  assert.equal(state.approved, false)
  assert.equal(state.lastReview?.human?.accept, false)
  assert.equal(state.nextReviewAt, undefined)
  assert.equal(state.steps[0].instruction, '元の工程')
  assert.equal((await db.boardKnowledge()).policies.length, 0)
  assert.equal((await db.priorMinutes(target))[0].kind, 'human')
  await assert.rejects(send({ ...review, accept: true }), Invalid)
  await assert.rejects(send({ action: 'run', target, text: '実行しない' }), Invalid)
})

test('初回の明示委任、定例会議、改善・方針採択、次回への参照、方針のみ否決', async (t) => {
  const { db, mode, register, target, current, inputs, send, scheduler } = await setup(t, true)
  await register()
  await send({ action: 'approve', target, startAfterApproval: true })
  assert.equal(mode.reads, 1)
  await Promise.all([scheduler.check(), scheduler.check()])
  assert.equal((await current()).results.length, 1)
  assert.equal(mode.reads, 2)
  await scheduler.check()
  assert.equal((await db.boardKnowledge()).minutes.length, 1)
  mode.policy = 'adopt'
  mode.improve = true
  await db.change('due', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    state.assignments[0].nextReviewAt = new Date(0).toISOString()
    return { state, event: { action: 'due', target, label: '会期', actor: 'test' } }
  })
  await scheduler.check()
  const updated = await current()
  assert.equal(updated.board?.kind, 'improvement')
  assert.match(updated.board?.analysis ?? '', /分析結果/)
  assert.equal(updated.board?.metrics.runs, 1)
  assert.equal(updated.board?.period?.runs, 1)
  assert.ok(updated.board!.period!.turns > 0)
  assert.equal(updated.results.length, 1)
  assert.equal(mode.reads, 2)
  const kb = await db.boardKnowledge()
  assert.equal(kb.policies[0].version, 1)
  assert.equal(kb.minutes[0].rounds.length, 3)
  const daily = kb.minutes[0],
    launch = kb.minutes[1]
  assert.equal(daily.previousDecision, launch.rounds.at(-1)!.id)
  assert.ok(daily.staff?.length)
  assert.equal(daily.related?.find((link) => link.relation === 'prior')?.seq, launch.seq)
  assert.equal(launch.related?.find((link) => link.relation === 'review')?.seq, daily.seq)
  const recalled = (await db.organizationKnowledge((await db.read())!.state, { targets: [target] }))!
  assert.match(recalled, /日次の業務改善/)
  assert.match(recalled, /分析結果/)
  assert.match(recalled, /検証を追加/)
  assert.equal(JSON.parse(recalled).関連する判断[0].関連記録, '記録 #' + launch.seq)
  assert.ok(!recalled.includes(daily.staff[0].employeeId))
  mode.improve = false
  mode.policy = 'revise'
  mode.vetoPolicy = true
  await send({ action: 'reviewBoard', target })
  const later = await db.boardKnowledge()
  assert.equal(later.policies[0].version, 1)
  assert.deepEqual(later.minutes[0].rounds[0].period, {
    since: updated.board!.at,
    runs: 0,
    failed: 0,
    turns: 0,
  })
  const report = inputs.filter((i) => i.担当 === '分析担当').at(-1)
  assert.equal(report.現在の移管状況.その前の期間.runs, 1)
  assert.deepEqual(report.審議資料.直近の負荷, [])
  assert.equal(later.minutes[0].references[0].principle, '必ず照合')
  assert.equal(inputs.at(-1).現行の経営方針[0].経営方針, '必ず照合')
  assert.equal(inputs.at(-1).審議資料.過去の議事録.length, 2)
  assert.ok(authorized(await current()))
  assert.equal(mode.reads, 2)
})
test('欠票・応答異常で実行や人間例外に進めず、審議要求の再送でも二重起動しない', async (t) => {
  const { db, mode, register, target, current, inputs, send } = await setup(t)
  await register()
  mode.malformed = true
  const id = crypto.randomUUID(),
    seq = (await db.read())!.seq
  const request = () => apply(db, { action: 'approve', target }, id, seq, true)
  await assert.rejects(request, Invalid)
  const count = inputs.length
  await request()
  assert.equal(inputs.length, count)
  assert.equal((await current()).approved, false)
  assert.ok((await current()).boardError)
  const round = (await current()).interruptedReview?.rounds.at(-1)
  assert.equal(round?.votes.length, 4)
  assert.ok(!round.votes.some((v) => v.role === 'CAIO'))
  await assert.rejects(
    send({ action: 'humanDecision', target, decision: id, accept: true, reason: '承認' }),
    Invalid,
  )
})

test('提供価値でチームを作成・選択・解除しても承認、成果、配置を変えない', async (t) => {
  const { register, send, current, target, db } = await setup(t)
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '会議の記録' })
  const before = await current()
  const people = await db.directory.list()
  const group = { title: '会議の決定を実行に移す', outcome: '参加者に担当と期限を知らせる' }
  const action = 'setValueGroup' as const
  await assert.rejects(send({ action, target, group: { ...group, outcome: ' ' } }), Invalid)
  await send({ action, target, group })
  const first = (await current()).valueGroup!
  assert.ok(first.id && first.outcome === group.outcome)
  assert.ok(authorized(await current()))
  await assert.rejects(send({ action, target, group: { id: 'unknown' } }), Invalid)
  await send({ action, target, group: { id: first.id } })
  assert.deepEqual((await current()).valueGroup, first)
  await send({ action, target, group: null })
  assert.deepEqual(await current(), before)
  assert.deepEqual(await db.directory.list(), people)
})

test('試行待ちの要件変更は以前の試行許可を無効にする。長文に独自の文字数制限を設けない', async (t) => {
  const { register, send, current, target } = await setup(t)
  await register()
  await send({ action: 'approve', target })
  const before = await current()
  const text = '依頼の本文'.repeat(3000) + '末尾'
  await send({ action: 'rules', target, text })
  assert.equal((await current()).rules, text)
  await assert.rejects(trialPending(send, before), Invalid)
  assert.ok(!authorized(await current()))
})
for (const veto of [true, false])
  test(
    veto
      ? '日次の試行後に一人が反対しても現行社員と既存成果を維持'
      : '独立検査が判定不能なら全員賛成でも切り替えず、人の再検討依頼でも迂回しない',
    async (t) => {
      const { register, send, current, target, mode, db } = await setup(t)
      await register()
      await send({ action: 'approve', target })
      await trialPending(send, await current())
      await send({ action: 'run', target, text: '現行'.repeat(3000) })
      const before = await current()
      const roster = async () => (await db.directory.list()).filter((e) => e.scope === target)
      const active = await roster()
      mode.improve = true
      if (veto) mode.rejectPost = true
      else mode.assessment = 'unknown'
      await send({ action: 'reviewBoard', target })
      const held = await current()
      assert.equal(held.lastReview?.stage, 'post')
      assert.equal(held.lastReview?.status, 'held')
      assert.equal(held.lastReview?.votes.filter((v) => v.approve).length, veto ? 4 : 5)
      assert.equal(held.lastReview?.trial?.passed, veto)
      assert.ok(authorized(held))
      assert.deepEqual(held.steps, before.steps)
      assert.deepEqual(held.results, before.results)
      assert.deepEqual(held.board, before.board)
      assert.deepEqual(await roster(), active)
      await send({
        action: 'humanDecision',
        target,
        accept: true,
        decision: held.lastReview!.id,
        reason: '問題点の再検討',
      })
      assert.equal((await current()).boardQueue, 'monitor')
      assert.deepEqual((await current()).board, before.board)
      assert.equal((await db.priorMinutes(target))[0].kind, 'human')
    },
  )

test('長い職務名は切らずに組織デザイナーだけに形式補正を求める', async (t) => {
  const { register, send, current, target, mode, inputs } = await setup(t)
  await register()
  mode.malformedLabel = true
  mode.rejectUntil = 1
  mode.stepCount = 2
  await send({ action: 'approve', target })
  assert.equal((await current()).candidate?.decision.proposal?.steps[1].role, '確認')
  assert.equal(inputs.filter((r) => r.担当 === '組織デザイナー').length, 2)
  assert.equal(inputs.filter((r) => r.担当 === '業務デザイナー').length, 1)
  assert.equal(inputs.filter((r) => r.担当 === 'CRO').length, 2)
})

test('不足した資料で保留された日次改善は、再検討しても自動再送せず補足資料を待つ', async (t) => {
  const { register, send, current, target, mode, db } = await setup(t)
  await register()
  await send({ action: 'approve', target })
  await trialPending(send, await current())
  await send({ action: 'run', target, text: '一部の資料' })
  mode.improve = true
  mode.assessment = 'unknown'
  mode.remedy = 'input'
  await send({ action: 'reviewBoard', target })
  const held = await current()
  assert.equal(held.lastReview?.trial?.remedy, 'input')
  assert.equal(held.improvementFollowUp, undefined)
  assert.equal((await db.priorMinutes(target))[0].rounds.filter((r) => r.stage === 'post').length, 1)
  const info = await db.organizationKnowledge((await db.read())!.state, { targets: [target] })
  assert.match(info ?? '', /独立検査.*入力資料の補完/)
  await send({
    action: 'humanDecision',
    target,
    accept: true,
    decision: held.lastReview!.id,
    reason: '資料を補う',
  })
  await send({ action: 'reviewBoard', target })
  assert.equal((await current()).candidate?.decision.stage, 'pre')
  assert.ok(authorized(await current()))
})

test('手渡しの入力待ちで自動再設計の回数をリセットしない', async (t) => {
  const { register, send, current, target, mode, inputs } = await setup(t)
  await register()
  mode.rejectUntil = 2
  await send({ action: 'approve', target })
  assert.equal((await current()).candidate?.revisions, 2)
  mode.rejectPost = true
  await trialPending(send, await current())
  assert.equal(inputs.filter((i) => i.担当 === '組織デザイナー').length, 2)
  assert.equal((await current()).lastReview?.stage, 'post')
  assert.ok(!authorized(await current()))
})

// Model a pre-upgrade installation to retain coverage of the optional,
// full re-approval path independently of the new product approval.
function pausePresetsForBoardReview(state: Session) {
  ensurePresetAssignments(state)
  for (const preset of state.assignments.filter((j) => j.presetId)) {
    preset.approved = false
    delete preset.presetApproval
    delete preset.nextReviewAt
  }
}

test('経営ブログは役員の隔離試行・独立レビュー保留・形式不備を非掲載とし、再実行合格で当日一度だけ記録する', async (t) => {
  const { publishedBlog } = await import('./blog.ts')
  const { authorForDay } = await import('./blogAuthor.ts')
  const { japanDate } = await import('./businessDay.ts')
  const { register, send, db, mode, requests, inputs } = await setup(t, false, { sol: true })
  await register()
  const seeded = await db.change('blog', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    pausePresetsForBoardReview(state)
    const job = state.assignments.find((j) => j.presetId === 'blog')!
    return { state, event: { actor: 'VIVANT', action: 'preset', label: '登録', target: job.id } }
  })
  const target = seeded.events[0].target
  const state = async () => (await db.read())!.state
  const job = async () => (await state()).assignments.find((j) => j.id === target)!
  const run = () => send({ action: 'run', target, text: '' })
  const good = '一つの問い\n\nもし、今の作業を減らすなら何を確かめますか。'
  mode.workOutput = good
  await assert.rejects(run(), Invalid)
  await send({ action: 'approve', target })
  assert.ok(authorized(await job()))
  assert.equal((await job()).board?.stage, 'post')
  const beforeTrial = inputs.filter((p) => p.審議資料.段階 === 'pre')
  assert.ok(beforeTrial.length >= 5)
  const reviews = () =>
    requests.flatMap((line) => {
      const body = JSON.parse(line)
      const check = body.input && JSON.parse(body.input).品質確認
      return check ? [check] : []
    })
  const [fact, review] = reviews()
  assert.match(fact.照合番号, /^[a-f0-9]{64}$/)
  assert.match(fact.現在の工程, /事実照合.*独立レビューはこの判定後/)
  assert.equal(review.現在の工程, undefined)
  assert.equal(fact.事実照合記録, undefined)
  assert.equal(fact.確認対象, good)
  assert.equal(review.確認対象, good)
  assert.equal(review.今回の入力, fact.今回の入力)
  assert.match(review.業務.編集時の照合, /優先順位/)
  assert.deepEqual(review.送信前の照合, fact.送信前の照合)
  assert.equal(fact.送信前の照合.生成本文の代表的な伏字記号, '検出なし')
  assert.deepEqual(fact.送信前の照合.原稿との比較.同じ位置で一致しない段落, [])
  assert.deepEqual(review.事実照合記録, { 照合番号: fact.照合番号, 担当: 'AIシオリ', 実施済み: true })
  assert.match((await job()).board!.trial!.evidence, new RegExp(fact.照合番号))
  for (const p of beforeTrial) {
    const load = p.現在の移管状況.今回の設計負荷
    assert.deepEqual(load.一件完走時の業務モデル応答回数, { 最小: 4, 上限: 27 })
    assert.equal(load.原稿の準備.推論強度, 'high')
    assert.match(p.審議資料.基盤の点検結果, /原稿準備は試行外.*合計4〜6応答/)
  }
  assert.deepEqual(publishedBlog(await state()), [])
  await assert.rejects(send({ action: 'run', target, text: '未検証の記事' }), Invalid)
  mode.workOutput = '集計での実績を断定する題名\n\n' + good
  mode.quality['ファクトチェッカー'] = 'revise'
  await assert.rejects(run(), Invalid)
  assert.equal(reviews().at(-1).送信前の照合.原稿との比較.題名一致, false)
  assert.equal(reviews().at(-1).事実照合記録.実施済み, true)
  assert.equal(reviews().at(-1).事実照合記録.判定, undefined)
  assert.equal((await job()).lastQualityHold?.quality[0].status, 'revise')
  mode.workOutput = good
  assert.deepEqual(publishedBlog(await state()), [])
  mode.quality = {}
  mode.quality['独立レビュー担当'] = 'revise'
  await assert.rejects(run(), Invalid)
  assert.deepEqual(publishedBlog(await state()), [])
  mode.quality = {}
  mode.workOutput = '題名だけ'
  await assert.rejects(run(), Invalid)
  assert.deepEqual(publishedBlog(await state()), [])
  mode.workOutput = good
  await run()
  const entry = (await job()).results[0]
  const day = japanDate(Date.parse(entry.at))
  const seat = authorForDay(day)
  assert.equal(entry.blogAuthor?.agent.employeeId, (await db.headquarters(seat)).employeeId)
  const [post] = publishedBlog(await state())
  assert.equal(post.role, seat)
  assert.equal(post.title, '一つの問い')
  assert.equal(post.body, good.split('\n\n')[1])
  assert.equal(post.id, entry.reference)
  assert.equal((await db.presets.read()).jobs.find((p) => p.id === 'blog')!.status, 'done')
  const count = requests.length
  await assert.rejects(run(), /掲載済み/)
  assert.equal(requests.length, count)
  await send({ action: 'reopen', target })
  assert.deepEqual(publishedBlog(await state()), [post])
  await assert.rejects(send({ action: 'trashJob', target }), Invalid)
})

test('単価の定例委託は試行・保留では原本を更新せず、審議後の通常実行で原本を保存し、日次改善後も削除・横断対象外を守る', async (t) => {
  const { currentRates, publishRates, pricedAt } = await import('./modelRegistry.ts')
  const { portfolioTargets } = await import('./portfolioOperations.ts')
  const { register, send, db, mode, requests } = await setup(t, false, { sol: true })
  const before = currentRates(),
    date = pricedAt()
  t.after(() => publishRates(before, date))
  const fixture = (await import('./officialRatesSnapshot.json', { with: { type: 'json' } })).default
  const entry = (fixture as typeof before).find((r) => r.model === 'gpt-6-luna' && r.kind === 'input')!
  publishRates([entry], date)
  await register()
  const seeded = await db.change('preset', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    pausePresetsForBoardReview(state)
    const job = state.assignments.find((j) => j.presetId === 'prices')!
    job.steps[0].name = 'AIソラ'
    return { state, event: { actor: 'VIVANT', action: 'preset', label: '登録', target: job.id } }
  })
  const target = seeded.events[0].target
  const job = async () => (await db.read())!.state.assignments.find((j) => j.id === target)!
  assert.equal((await job()).valueGroup?.id, 'vivant-operations')
  await assert.rejects(send({ action: 'setValueGroup', target, group: null }), Invalid)
  const provider = globalThis.fetch
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!String(url).startsWith('https://prices.azure.com/')) return provider(url, init)
    reads++
    return Response.json({
      NextPageLink: null,
      Items: [
        {
          serviceName: 'Foundry Models',
          productName: 'Azure OpenAI GPT6',
          meterName: entry.meter,
          skuName: entry.meter.replace(/ 1M Tokens$/, ''),
          meterId: entry.meterId,
          unitOfMeasure: '1M',
          retailPrice: entry.yen + reads,
          armRegionName: entry.region,
          effectiveStartDate: entry.effective,
          tierMinimumUnits: 0,
          type: 'Consumption',
          currencyCode: 'JPY',
        },
      ],
    })
  })
  await assert.rejects(send({ action: 'trashJob', target }), Invalid)
  await assert.rejects(send({ action: 'run', target, text: '' }), Invalid)
  assert.equal(reads, 0)
  await send({ action: 'approve', target })
  assert.ok(authorized(await job()))
  assert.equal((await job()).board?.stage, 'post')
  assert.equal(reads, 1)
  assert.equal((await db.presets.read()).feeds.length, 0)
  assert.equal(currentRates()[0].yen, entry.yen)
  await assert.rejects(send({ action: 'run', target, text: '偽の単価' }), Invalid)
  mode.quality['独立レビュー担当'] = 'revise'
  await assert.rejects(send({ action: 'run', target, text: '' }), Invalid)
  assert.equal((await job()).results.length, 0)
  assert.equal((await db.presets.read()).feeds.length, 0)
  mode.quality = {}
  await send({ action: 'run', target, text: '' })
  const result = await job()
  assert.equal(reads, 3)
  assert.equal(currentRates()[0].yen, entry.yen + 3)
  const approved = result.results[0]
  assert.deepEqual(approved.priceReview?.rows[0].current, currentRates()[0])
  assert.equal(approved.priceReview?.rows[0].previous?.yen, entry.yen)
  assert.match(approved.reviewDigest!, /^[0-9a-f]{64}$/)
  const input = (await db.read())!.state.portfolioInputs![target]
  assert.ok(!input.text.includes(entry.meterId))
  assert.equal(JSON.parse(input.text).前回比.値上げ, 1)
  assert.deepEqual((await db.presets.read()).feeds[0].data, currentRates())
  assert.deepEqual(
    result.results[0].quality?.map((c) => c.role),
    Object.keys(qualityPosts),
  )
  assert.ok(!portfolioTargets((await db.read())!.state).includes(target))
  mode.improve = true
  mode.factCheck = { required: false, reason: '省略不可の検証' }
  await send({ action: 'reviewBoard', target })
  const after = await job()
  assert.ok(authorized(after))
  assert.equal(after.presetId, 'prices')
  assert.equal(after.factCheck?.required, true)
  assert.notEqual(after.steps[0].instruction, result.steps[0].instruction)
  assert.equal(after.board?.stage, 'post')
  assert.equal(reads, 3)
  const requestsWithPrices = requests.filter((body) => body.includes('検証済み明細'))
  assert.ok(requestsWithPrices.length >= 16)
  for (const body of requestsWithPrices) {
    assert.ok(!body.includes(entry.meterId))
    assert.ok(!body.includes(entry.effective))
    assert.ok(!body.includes(String(entry.yen + 3)))
    assert.ok(body.includes('伏字'))
    assert.ok(body.includes('検証と所見の分担'))
  }
  const reviews = requestsWithPrices
    .map((r) => JSON.parse(JSON.parse(r).input).品質確認)
    .filter((r) => r?.照合番号 === approved.reviewDigest)
  assert.equal(reviews.length, 2)
  assert.deepEqual(reviews[0].今回の入力, input.text)
  assert.deepEqual(reviews[1].今回の入力, input.text)
  await assert.rejects(send({ action: 'trashJob', target }), Invalid)
})

function deferredAdvisory() {
  return {
    ...advisoryFixture(),
    題名: '接続の追加を見送る',
    経営要旨: '対象と根拠を確認してから再検討する。',
    人の判断: { R3: '資料を使える条件と比較対象が明確になったら再検討する。' },
    準備手順: {
      R1: '台帳で対象を確認し、資料の入手手順と作業時間を調べる。',
      R2: '既存機能で対応できる範囲を確認する。',
      R3: '対象と根拠がそろうまで試験を見送る。',
    },
    検証と撤回: {
      R1: '再検討時は同じ資料による精度と作業時間の比較を計画する。',
      R2: '費用と停止方法を調べる。接続は行わない。',
      R3: '効果の根拠がそろわなければ現行手順を維持する。',
      R4: '試験を行わないため新たな権限を付与しない。',
    },
  }
}

test('接続改善は分析・設計と全役員の別セッションで検討し、納品検査後にだけ人向けの準備資料を保存する', async (t) => {
  const { validAdvisory } = await import('./advisory.ts')
  const { advisoryOutput, reportFrom } = await import('./advisoryReport.ts')
  const {
    register,
    send,
    db,
    mode,
    requests,
    target: ordinary,
    current,
  } = await setup(t, false, { sol: true })
  await register()
  const seeded = await db.change('add-advisory', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    pausePresetsForBoardReview(state)
    const job = state.assignments.find((j) => j.presetId === 'advisory')!
    return { state, event: { actor: 'VIVANT', action: 'preset', label: '定例登録', target: job.id } }
  })
  const target = seeded.events[0].target
  const state = async () => (await db.read())!.state
  const job = async () => (await state()).assignments.find((j) => j.id === target)!
  const run = () => send({ action: 'run', target, text: '' })
  await assert.rejects(run(), Invalid)
  mode.workOutput = deferredAdvisory()
  await send({ action: 'approve', target })
  assert.ok(authorized(await job()))
  assert.equal((await job()).results.length, 0)
  await assert.rejects(send({ action: 'run', target, text: '外部入力' }), Invalid)
  await run()
  const held = (await job()).results[0]
  assert.equal(reportFrom(held)!.decision, '追加を見送り')
  assert.equal(held.advisory!.candidate, false)
  assert.equal(held.advisory!.votes.length, 5)
  assert.ok(held.advisory!.votes.every((v) => !v.support))
  const articles = requests
    .map((r) => JSON.parse(JSON.parse(r).input))
    .filter((p) => p.外部接続の改善提案会議)
  assert.equal(articles.length, 14)
  const inspections = requests.map((r) => JSON.parse(JSON.parse(r).input).品質確認).filter(Boolean)
  assert.equal(inspections.length, 4)
  for (const { 送信前の照合, 業務, 確認対象 } of inspections) {
    assert.deepEqual(確認対象, mode.workOutput)
    assert.equal(送信前の照合.生成本文の代表的な伏字記号, '検出なし')
    assert.deepEqual(Object.keys(送信前の照合.役割の定義).sort(), ['R1', 'R2', 'R3', 'R4'])
    assert.match(業務.検証と所見の分担, /工程番号・資料番号/)
  }
  assert.ok(articles.every((p) => p.外部接続の改善提案会議.台帳.対象件数 === 0))
  mode.workOutput = '内部成果物本文'
  await send({ action: 'approve', target: ordinary })
  await trialPending(send, await current())
  const before = await current()
  assert.ok(authorized(before))
  mode.workOutput = advisoryFixture()
  await run()
  const result = (await job()).results[0]
  const report = reportFrom(result)!
  assert.equal(report.decision, '検討を提案')
  assert.equal(report.parts.題名, '資料の受け渡しを簡素化する')
  assert.equal(result.advisory!.agents.length, 7)
  assert.equal(new Set(result.advisory!.agents.map((a) => a.runtime?.sessionId)).size, 7)
  assert.ok(validAdvisory(await job(), result))
  const changed = structuredClone(result)
  changed.advisory!.agents[2].employeeId = 'unknown'
  assert.equal(validAdvisory(await job(), changed), false)
  const material = (await state()).portfolioInputs![target].text
  const output = reportText(mode.workOutput)
  assert.equal(result.steps.at(-1)!.output, output)
  assert.ok(advisoryOutput(output, material))
  assert.equal(advisoryOutput(output + '<script>alert(1)</script>', material), undefined)
  assert.equal(advisoryOutput(output, '{}'), undefined)
  assert.equal(advisoryOutput(output, material.replace('検討を提案', '追加を見送り')), undefined)
  assert.equal((await db.presets.read()).jobs.find((p) => p.id === 'advisory')?.status, 'done')
  mode.advisoryDissent = true
  mode.workOutput = deferredAdvisory()
  await run()
  const no = (await job()).results[0]
  assert.equal(reportFrom(no)!.decision, '追加を見送り')
  assert.equal(no.advisory!.votes.filter((v) => v.support).length, 4)
  assert.equal(no.advisory!.candidate, true)
  mode.quality['独立レビュー担当'] = 'revise'
  await assert.rejects(run(), Invalid)
  mode.quality = {}
  mode.workOutput = '【題名】構造の欠落'
  await assert.rejects(run(), Invalid)
  assert.equal((await job()).results.length, 3)
  assert.equal((await job()).results[0].reference, no.reference)
  assert.equal(mode.reads, 0)
  assert.deepEqual(await current(), before)
})

async function installPresets(db: Awaited<ReturnType<typeof setup>>['db']) {
  const roster = await presetSeats(db.headquarters)
  const installed = await db.change('install', (await db.read())!.seq, (prev) => {
    const state = structuredClone(prev!)
    ensurePresetAssignments(state, roster)
    return {
      state,
      teamChanges: state.assignments.filter((j) => j.presetApproval),
      event: { target: 'platform', actor: 'VIVANT', action: 'presets', label: '製品承認で登録' },
    }
  })
  return { roster, installed }
}

async function routineImprovement(
  t: TestContext,
  remedy: 'input' | 'measurement',
  technicalObjection = '',
) {
  const { register, send, db, mode, requests } = await setup(t, false, { sol: true })
  await register()
  const { installed } = await installPresets(db)
  const target = installed.state.assignments.find((j) => j.presetId === 'daily')!.id
  const read = async () => (await db.read())!.state.assignments.find((j) => j.id === target)!
  const run = () => send({ action: 'run', target, text: '' })
  const inspect = () => send({ action: 'reviewBoard', target })
  const latest = async () => (await db.priorMinutes(target))[0]
  const trials = () =>
    requests.map((raw) => JSON.parse(JSON.parse(raw).input).審議資料?.隔離試行).filter(Boolean)

  mode.workOutput = '初回の点検報告'
  await run()
  const before = await read()
  mode.workOutput = '見直し後の試行報告'
  mode.improve = true
  mode.assessment = 'unknown'
  mode.remedy = remedy
  mode.rejectPost = true
  mode.disposition = remedy
  mode.technicalObjection = technicalObjection
  await inspect()
  const current = await read()
  const meeting = await latest()
  assert.deepEqual(
    meeting.rounds.map((r) => [r.stage, r.status]),
    [
      ['monitor', 'approved'],
      ['pre', 'approved'],
      ['post', 'held'],
    ],
  )
  const [monitor, pre, post] = meeting.rounds
  assert.equal(post.trial?.preId, pre.id)
  assert.equal(post.trial?.passed, false)
  assert.equal(post.trial?.remedy, remedy)
  assert.deepEqual(
    post.votes
      .filter((v) => !v.approve)
      .map((v) => v.remedy)
      .sort(),
    [remedy, technicalObjection].filter(Boolean).sort(),
  )
  assert.ok(authorized(current))
  assert.deepEqual(current.steps, before.steps)
  assert.deepEqual(current.results, before.results)
  assert.deepEqual(current.board, before.board)
  assert.deepEqual(current.presetApproval, before.presetApproval)
  assert.equal(current.candidate, undefined)
  assert.equal(trials().length, 1)
  assert.equal(trials()[0].現行成果, '初回の点検報告')
  return { db, read, run, inspect, latest, trials, current, mode, monitor, post }
}

test('定例改善の資料不足は現行版を継続し、新しい正常納品まで再試行せず、その納品と比較して切り替える', async (t) => {
  const { read, run, inspect, latest, trials, current, mode, monitor, post } = await routineImprovement(
    t,
    'input',
    'measurement',
  )
  assert.equal(current.lastReview, undefined)
  assert.deepEqual(current.improvementFollowUp, { monitorId: monitor.id, decision: post })
  assert.ok(current.nextReviewAt)

  // Keep the improvement directive active. A replay would now pass, so the
  // absence of an extra trial must come from the evidence check.
  mode.assessment = 'met'
  mode.remedy = 'none'
  mode.rejectPost = false
  mode.technicalObjection = ''
  await inspect()
  const waiting = await read()
  assert.ok(authorized(waiting))
  assert.equal(waiting.lastReview, undefined)
  assert.deepEqual(waiting.improvementFollowUp, current.improvementFollowUp)
  assert.deepEqual(waiting.steps, current.steps)
  assert.deepEqual(
    (await latest()).rounds.map((r) => [r.stage, r.status]),
    [['monitor', 'approved']],
  )
  assert.equal(mode.counts, 1)
  assert.equal(trials().length, 1)

  mode.workOutput = '新しい点検報告'
  await run()
  const delivered = await read()
  assert.equal(delivered.results.length, 2)
  assert.deepEqual(delivered.improvementFollowUp, current.improvementFollowUp)
  mode.workOutput = '次の改善案による試行報告'
  await inspect()
  const updated = await read()
  assert.ok(authorized(updated))
  assert.equal(updated.lastReview, undefined)
  assert.equal(updated.improvementFollowUp, undefined)
  assert.equal(updated.board?.stage, 'post')
  assert.equal(updated.board?.trial?.passed, true)
  assert.deepEqual(
    (await latest()).rounds.map((r) => r.stage),
    ['monitor', 'pre', 'post'],
  )
  assert.equal(trials().length, 2)
  assert.equal(trials()[1].現行成果, '新しい点検報告')
  assert.equal(updated.steps[0].instruction, '検証を追加2')
  assert.deepEqual(updated.results, delivered.results)
})

test('定例改善の測定不足でも不合格の決議を残し、現行の実行に人の判断を求めない', async (t) => {
  const { db, current, monitor, post, latest, mode, inspect, read, trials } = await routineImprovement(
    t,
    'measurement',
  )
  assert.equal(current.lastReview, undefined)
  assert.deepEqual(current.improvementFollowUp, { monitorId: monitor.id, decision: post })
  const { restoreFollowUps } = await import('./improvementFollowUp.ts')
  const { pendingDecision } = await import('../src/overview.ts')
  const original = await latest()
  const state = (await db.read())!.state
  const routine = state.assignments.find((j) => j.id === current.id)!
  // Reconstruct an old snapshot without changing the ledger or inventing a new vote.
  delete routine.improvementFollowUp
  routine.lastReview = structuredClone(post)
  assert.equal(pendingDecision(routine)?.id, post.id)
  for (const variation of ['monitor', 'charter', 'pre', 'roster', 'objection', 'target', 'missing']) {
    const minute = structuredClone(original)
    const [health, before] = minute.rounds
    if (variation === 'monitor') health.votes[0].approve = false
    if (variation === 'charter') health.charter = 99
    if (variation === 'pre') before.id = 'different-pre'
    if (variation === 'roster') health.votes[0].revision++
    if (variation === 'objection') minute.rounds.at(-1)!.votes[0].reason = '別の指摘'
    if (variation === 'target') minute.target = 'another-job'
    const priorMinutes = async () => (variation === 'missing' ? [] : [minute])
    assert.deepEqual(
      await restoreFollowUps(state, { headquarters: db.headquarters, priorMinutes }),
      [],
      variation,
    )
    assert.deepEqual(routine.lastReview, post)
  }
  assert.deepEqual(await restoreFollowUps(state, db), [routine.id])
  assert.deepEqual(await restoreFollowUps(state, db), [])
  assert.equal(pendingDecision(routine), undefined)
  assert.deepEqual(routine, current)
  assert.deepEqual(await latest(), original)

  // A subsequent veto of the current design must not start an improvement
  // trial on the same evidence, or inherit the earlier vote to continue.
  mode.rejectUntil = 1
  mode.disposition = 'redesign'
  await inspect()
  const vetoed = await read()
  assert.equal(vetoed.improvementFollowUp, undefined)
  assert.equal(pendingDecision(vetoed)?.stage, 'monitor')
  assert.equal(trials().length, 1)
})

test('定例改善で人の判断を要する反対票が混じれば、資料不足だけの再点検に振り替えない', async (t) => {
  const { current, post, inspect } = await routineImprovement(t, 'input', 'human')
  assert.equal(current.improvementFollowUp, undefined)
  assert.deepEqual(current.lastReview, post)
  await assert.rejects(inspect(), Invalid)
})

test('経営ブログの根拠不足を当番が書き直し、編集と両検査をやり直して合格した版だけを掲載する', async (t) => {
  const { publishedBlog } = await import('./blog.ts')
  const { register, send, db, mode, requests } = await setup(t, false, { sol: true })
  await register()
  const { installed } = await installPresets(db)
  const target = installed.state.assignments.find((j) => j.presetId === 'blog')!.id
  const title = '確認のひと手間'
  const reason = '原稿の条件が伏字で読めないため、どの工程の作業を減らすか具体化してください。'
  const body = 'もし作成時の確認を一つ省くなら、提出後の修正が増えないか確かめます。'
  mode.workOutput = title + '\n\n'
  mode.blogRevision = { reason, body }
  const { state } = await send({ action: 'run', target, text: '' })

  const calls = requests.map((line) => JSON.parse(JSON.parse(line).input))
  const writers = calls.filter((c) => c.経営ブログ)
  const editors = calls.filter((c) => c.変更できる段落番号)
  const checks = calls.filter((c) => c.品質確認)
  assert.equal(writers.length, 2)
  assert.equal(editors.length, 4)
  assert.deepEqual(
    checks.map((c) => c.担当),
    [...Object.keys(qualityPosts), ...Object.keys(qualityPosts)],
  )
  const [fact, review, revisedFact, revisedReview] = checks.map((c) => c.品質確認)
  const draft = JSON.parse(fact.今回の入力)
  const revised = JSON.parse(revisedFact.今回の入力)
  assert.equal(writers[1].担当, writers[0].担当)
  assert.deepEqual(writers[1].経営ブログ, draft)
  assert.ok(writers[1].修正指摘.includes(reason))
  assert.deepEqual(revised, { ...draft, 原稿: { ...draft.原稿, body } })
  assert.equal(editors[2].今回の入力, revisedFact.今回の入力)
  assert.equal(editors[2].補足.品質指摘への対応.前案, review.確認対象)
  assert.ok(editors[2].補足.品質指摘への対応.指摘.includes(reason))
  assert.notEqual(revisedFact.照合番号, fact.照合番号)
  assert.equal(revisedReview.事実照合記録.照合番号, revisedFact.照合番号)
  for (const check of [revisedFact, revisedReview]) {
    assert.equal(check.確認対象, title + '\n\n' + body)
    assert.equal(check.送信前の照合.原稿との比較.題名一致, false)
    assert.deepEqual(check.送信前の照合.原稿との比較.同じ位置で一致しない段落, [])
    assert.ok(!JSON.stringify(check).includes(reason))
    assert.ok(!JSON.stringify(check).includes(draft.原稿.body))
  }

  const job = state.assignments.find((j) => j.id === target)!
  assert.equal(job.lastQualityHold, undefined)
  assert.equal(job.results.length, 1)
  const result = job.results[0]
  const history = result.qualityHistory!
  assert.equal(history.stop, 'passed')
  assert.equal(history.rounds.length, 2)
  assert.equal(history.rounds[0].checks[1].status, 'insufficient')
  assert.equal(history.rounds[0].checks[1].correction, 'draft')
  assert.deepEqual(history.rounds[1].checks, result.quality)
  assert.ok(result.quality!.every((c) => c.status === 'pass'))
  assert.equal(history.revisions.length, 2)
  assert.equal(result.blogAuthor!.agent.id, history.revisions[0].id)
  assert.equal(result.steps[0].id, history.revisions[1].id)
  assert.equal(result.reviewDigest, revisedFact.照合番号)
  assert.equal(state.portfolioInputs?.[target].text, revisedFact.今回の入力)
  const posts = publishedBlog(state)
  assert.equal(posts.length, 1)
  assert.equal(posts[0].role, writers[0].担当)
  assert.equal(posts[0].title, title)
  assert.equal(posts[0].body, body)
})

test('製品承認で6件を配置し、会社登録後は開始投票を経ずに執筆・品質検査・掲載・定例点検ができる', async (t) => {
  const { publishedBlog } = await import('./blog.ts')
  const { register, send, db, mode, inputs, requests } = await setup(t, false, { sol: true })
  const { roster, installed } = await installPresets(db)
  const presets = installed.state.assignments.filter((j) => j.presetId)
  assert.equal(presets.length, 6)
  assert.ok(presets.every((job) => job.approved && !job.board && !authorized(job)))
  const target = presets.find((j) => j.presetId === 'blog')!.id
  const run = () => send({ action: 'run', target, text: '' })
  await assert.rejects(run(), Invalid)
  await register()
  const state = async () => (await db.read())!.state
  const job = async () => (await state()).assignments.find((j) => j.id === target)!
  const active = (await state()).assignments.filter((j) => j.presetId)
  assert.ok(active.every((j) => !j.boardQueue && !j.board && authorized(j)))
  for (const j of active) assert.deepEqual(await db.directory.steps(j), j.steps)
  assert.equal(requests.length, 0)
  mode.workOutput = '一つの問い\n\nもし、今の作業を減らすなら何を確かめますか。'
  mode.quality['独立レビュー担当'] = 'revise'
  await assert.rejects(run(), Invalid)
  assert.deepEqual(publishedBlog(await state()), [])
  mode.quality = {}
  await run()
  assert.equal(publishedBlog(await state()).length, 1)
  assert.equal((await job()).board, undefined)
  assert.equal((await db.boardKnowledge()).total, 0)
  assert.equal(inputs.length, 0)
  const result = (await job()).results[0]
  assert.deepEqual(
    result.quality?.map((q) => q.role),
    Object.keys(qualityPosts),
  )
  await send({ action: 'reviewBoard', target })
  const checked = await job()
  assert.ok(authorized(checked))
  assert.equal(checked.board?.stage, 'monitor')
  assert.equal(checked.board?.votes.length, 5)
  assert.equal(checked.board?.period?.runs, 1)
  assert.equal(checked.board?.period?.failed, 1)
  assert.equal((await db.boardKnowledge()).total, 1)
  const paused = (await send({ action: 'reopen', target })).state
  assert.equal(ensurePresetAssignments(paused, roster), false)
  assert.equal(paused.assignments.find((j) => j.id === target)!.approved, false)
})

test('接続改善は役割名が伏せられても会議を再開催せず、担当別の準備手順を直して両検査に合格した版だけ納品する', async (t) => {
  const { validAdvisory } = await import('./advisory.ts')
  const { reportFrom } = await import('./advisoryReport.ts')
  const { register, send, db, mode, requests } = await setup(t, false, { sol: true })
  await register()
  const { installed } = await installPresets(db)
  const target = installed.state.assignments.find((j) => j.presetId === 'advisory')!.id
  const first = advisoryFixture()
  const revised = advisoryFixture()
  revised.準備手順.R1 = '比較資料ごとに正しい値を記録し、元の文書と照合する。'
  const reason = '準備手順のR1で伏せられた作業を、比較に使う資料と確認方法で言い換えてください。'
  mode.workOutput = first
  mode.advisoryRevision = { reason, revised }
  const { state } = await send({ action: 'run', target, text: '' })

  const calls = requests.map((line) => JSON.parse(JSON.parse(line).input))
  const meeting = calls.filter((call) => call.外部接続の改善提案会議)
  assert.equal(meeting.length, 7)
  assert.equal(new Set(meeting.map((call) => call.担当)).size, 7)
  const drafts = calls.filter((call) => call.turn === 1)
  assert.equal(drafts.length, 2)
  assert.equal(drafts[1].今回の入力, drafts[0].今回の入力)
  assert.equal(drafts[1].補足.品質指摘への対応.修正回, 1)
  assert.deepEqual(drafts[1].補足.品質指摘への対応.前案, first)
  assert.ok(drafts[1].補足.品質指摘への対応.指摘.includes(reason))
  const checks = calls.filter((call) => call.品質確認)
  assert.deepEqual(
    checks.map((call) => call.担当),
    [...Object.keys(qualityPosts), ...Object.keys(qualityPosts)],
  )
  const [fact, review, newFact, newReview] = checks.map((call) => call.品質確認)
  for (const [check, expected] of [
    [fact, first],
    [review, first],
    [newFact, revised],
    [newReview, revised],
  ]) {
    assert.deepEqual(check.確認対象, expected)
    assert.equal(check.今回の入力, drafts[0].今回の入力)
    const masked = maskAdvisory(check)
    assert.deepEqual(Object.keys(masked.送信前の照合.役割の定義).sort(), ['R1', 'R2', 'R3', 'R4'])
    assert.match(masked.送信前の照合.役割の定義.R1, /業務/)
    assert.match(masked.送信前の照合.役割の定義.R4, /権限/)
    assert.equal(masked.確認対象.準備手順.R2, first.準備手順.R2)
    assert.equal(masked.確認対象.準備手順.R3, first.準備手順.R3)
    assert.ok(!JSON.stringify(check).includes(reason))
    assert.doesNotMatch(JSON.stringify(check), /原文との一致を検証/)
  }
  assert.match(maskAdvisory(reportText(first)), /R1（＊＊）/)
  assert.match(maskAdvisory(review).確認対象.準備手順.R1, /＊＊/)
  assert.equal(maskAdvisory(newReview).確認対象.準備手順.R1, revised.準備手順.R1)
  assert.equal(review.事実照合記録.照合番号, fact.照合番号)
  assert.equal(newReview.事実照合記録.照合番号, newFact.照合番号)
  assert.notEqual(fact.照合番号, newFact.照合番号)
  const job = state.assignments.find((j) => j.id === target)!
  assert.equal(job.results.length, 1)
  const [result] = job.results
  assert.ok(validAdvisory(job, result))
  assert.equal(result.advisory?.votes.length, 5)
  assert.equal(result.steps.at(-1)!.output, reportText(revised))
  assert.equal(result.reviewDigest, newFact.照合番号)
  const history = result.qualityHistory!
  assert.equal(history.stop, 'passed')
  assert.equal(history.revisions.length, 1)
  assert.equal(history.rounds.length, 2)
  assert.equal(history.rounds[0].checks[1].status, 'insufficient')
  assert.equal(history.rounds[0].checks[1].correction, 'clarify')
  assert.deepEqual(history.rounds[1].checks, result.quality)
  assert.equal(
    new Set(history.rounds.flatMap((r) => r.checks.map((c) => c.agent.runtime!.sessionId))).size,
    4,
  )
  const report = reportFrom(result)!
  assert.equal(report.decision, '検討を提案')
  assert.ok(report.tasks.準備手順 && report.tasks.検証と撤回)
  assert.deepEqual(report.tasks.準備手順[0], { id: 'R1', label: '業務側', text: revised.準備手順.R1 })
  assert.equal(report.tasks.検証と撤回[3].id, 'R4')
  assert.equal(report.tasks.検証と撤回[3].text, revised.検証と撤回.R4)

  mode.advisoryRevision = undefined
  mode.improve = true
  const trial = advisoryFixture()
  trial.準備手順.R1 = '比較前に確認する項目を定め、正しい値を記録する。'
  mode.workOutput = trial
  const checked = await send({ action: 'reviewBoard', target })
  const followUp = requests.slice(calls.length).map((line) => JSON.parse(JSON.parse(line).input))
  assert.ok(!followUp.some((call) => call.外部接続の改善提案会議))
  const comparisons = followUp.map((call) => call.審議資料?.隔離試行).filter(Boolean)
  assert.equal(comparisons.length, 1)
  assert.deepEqual(comparisons[0].現行成果, revised)
  assert.deepEqual(comparisons[0].試行成果, trial)
  const updated = checked.state.assignments.find((j) => j.id === target)!
  assert.equal(updated.board?.stage, 'post')
  assert.deepEqual(updated.results, job.results)
})

test('標準承認の接続改善会議は実在する役員5名の意見を照合し、架空の開始決議を作らない', async (t) => {
  const { validAdvisory } = await import('./advisory.ts')
  const { register, send, db, mode } = await setup(t, false, { sol: true })
  await register()
  const { installed } = await installPresets(db)
  const target = installed.state.assignments.find((j) => j.presetId === 'advisory')!.id
  mode.workOutput = advisoryFixture()
  const record = await send({ action: 'run', target, text: '' })
  const job = record.state.assignments.find((j) => j.id === target)!
  assert.equal(job.board, undefined)
  assert.equal((await db.boardKnowledge()).total, 0)
  assert.ok(validAdvisory(job, job.results[0]))
  assert.equal(job.results[0].advisory?.votes.length, 5)
  job.presetApproval!.seats[0].employeeId = 'other'
  assert.equal(validAdvisory(job, job.results[0]), false)
})

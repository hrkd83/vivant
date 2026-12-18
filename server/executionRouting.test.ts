import priceFixture from './officialRatesSnapshot.json' with { type: 'json' }
import * as meterFixture from './modelRegistry.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  aiTextId,
  assetCredential,
  deploymentProfile,
  initAIConfig,
  installLocalFoundry,
  modelCatalog,
  speechConfigured,
  speechCredential,
} from './ai-config.ts'
import { foundryCatalog } from './legacyCatalog.ts'
import { synthesizeJapanese, transcribeJapanese } from './speech.ts'
import { designDigest } from './boardPolicy.ts'
import { assertExecutionPlan, proposeExecutionPlan } from './executionRouting.ts'
import { completeExecution } from './gateway.ts'
import { evaluateText } from './modelEvaluation.ts'
import type { Assignment } from './schema.ts'

const route = { resource: 'local-routing', keyResourceGroup: 'test' }
const profile = {
  text: { ...route, deployment: 'gpt-6-luna' },
  voice: { ...route, deployment: 'gpt-live-1' },
  decision: { ...route, deployment: 'decision-1-1' },
  organization: {
    text: 'local-routing/gpt-6-luna',
    voice: 'local-routing/gpt-live-1',
    sol: 'local-routing/gpt-6.1-sol',
  },
  executionModels: ['gpt-6-luna', 'gpt-6-sol', 'gpt-6-astra', 'gpt-6.1-sol'],
  assetModels: [
    'text-embedding-3-small',
    'text-embedding-3-large',
    'gpt-image-2.5-flare',
    'gpt-image-2.5-sunburst',
  ],
  unavailableModels: ['gpt-6-terra', 'gpt-6.1-terra', 'gpt-6.1-luna', 'gpt-6.1-astra'],
}
const signal = new AbortController().signal
function setup(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const set = (data: object) =>
    installLocalFoundry(JSON.stringify(data), 'not-a-real-azure-key-for-testing')
  t.after(() => initAIConfig())
  set(profile)
  const job: Assignment = {
    id: 'local-sensitive-id',
    model: aiTextId,
    brief: '構成案の検討',
    outcome: '提出案',
    rules: '外部送信しない',
    approved: false,
    sources: [
      {
        name: 'private-source',
        scope: '原文',
        endpoint: 'secret-endpoint',
        route: 'manual',
        operation: '',
      },
    ],
    steps: [
      { role: '編集', name: 'AIアオ', instruction: '本文を整理' },
      { role: '編集', name: 'AIアオ', instruction: '複数の条件を比較' },
    ],
    results: [
      {
        model: aiTextId,
        at: '2026-01-01',
        steps: [{ role: '編集', id: 'entry', instruction: 'draft', output: 'private-output' }],
      },
    ],
    discussion: [{ model: aiTextId, question: 'private-question', answer: 'private-answer' }],
  }
  return { set, job }
}

test('モデルを用途と配備状態で分離し、許可リストだけをマネージドID構成に移す', async (t) => {
  setup(t)
  const c = modelCatalog()
  assert.equal(c.length, 16)
  for (const id of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra'])
    assert.equal(c.find((m) => m.id === id)?.status, 'unconfigured')
  assert.equal(new Set(foundryCatalog.models.map((m) => m.id)).size, foundryCatalog.models.length)
  assert.ok(foundryCatalog.models.every((m) => m.regions.length && m.provider && m.purpose))
  assert.equal(c.filter((m) => m.status === 'ready').length, 9)
  assert.equal(c.filter((m) => m.efforts.length).length, 4)
  assert.deepEqual(
    c
      .filter((m) => m.status === 'unavailable')
      .map((m) => m.id)
      .sort(),
    profile.unavailableModels.toSorted(),
  )
  assert.doesNotMatch(JSON.stringify(c), /local-routing|test|keyResourceGroup|api-key/)
  const converted = deploymentProfile(JSON.stringify(profile))
  assert.deepEqual(converted.executionModels, profile.executionModels)
  assert.deepEqual(converted.assetModels, profile.assetModels)
  assert.doesNotMatch(JSON.stringify(converted), /keyResourceGroup/)
  const standalone = deploymentProfile(JSON.stringify({ ...profile, decision: undefined }))
  assert.equal(standalone.decision, undefined)
  assert.deepEqual(standalone.executionModels, profile.executionModels)
  for (const change of [
    { decision: { ...profile.decision, resource: 'other-rg' } },
    { executionModels: ['gpt-image-2.5-sunburst'] },
    { executionModels: ['gpt-6-luna', 'gpt-6-luna'] },
    { executionModels: ['gpt-6.1-astra'] },
    { executionModels: ['gpt-6-luna', 'https://other.invalid'] },
    { assetModels: ['gpt-6-sol'] },
    { organization: { ...profile.organization, text: 'other/gpt-6-luna' } },
  ])
    assert.throws(() => deploymentProfile(JSON.stringify({ ...profile, ...change })))
  for (const [id, kind, path] of [
    ['text-embedding-3-large', 'embedding', 'embeddings'],
    ['gpt-image-2.5-flare', 'image', 'images/generations'],
  ] as const) {
    const auth = await assetCredential(id, kind, signal)
    assert.equal(auth.model, id)
    assert.equal(auth.url, 'https://local-routing.openai.azure.com/openai/v1/' + path)
  }
  await assert.rejects(assetCredential('text-embedding-3-small', 'image', signal))
})

test('Azure Speechは明示した共有リソースだけを使用し、SSMLをエスケープして合成と認識を分離する', async (t) => {
  const { set } = setup(t)
  assert.equal(speechConfigured(), false)
  await assert.rejects(speechCredential('tts', signal))
  for (const speech of [null, false, 'https://other.invalid', { url: 'https://other.invalid' }])
    assert.throws(() => set({ ...profile, speech }))
  set({ ...profile, speech: true })
  assert.equal(speechConfigured(), true)
  assert.equal(deploymentProfile(JSON.stringify({ ...profile, speech: true })).speech, true)
  const call = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).hostname, 'local-routing.cognitiveservices.azure.com')
    assert.equal(init.redirect, 'error')
    assert.ok(new Headers(init.headers).has('Ocp-Apim-Subscription-Key'))
    if (url.includes('/tts/')) {
      assert.match(String(init.body), /&lt;voice&gt;&amp;/)
      return new Response('OggStest')
    }
    assert.match(url, /\/stt\/speech\/recognition\//)
    return Response.json({ RecognitionStatus: 'Success', DisplayText: '確認' })
  })
  const audio = await synthesizeJapanese('<voice>&', signal)
  assert.equal(await transcribeJapanese(audio, signal), '確認')
  await assert.rejects(transcribeJapanese(Buffer.from('text'), signal))
  assert.equal(call.mock.callCount(), 2)
})

test('Decisionに工程の要件だけを渡し、同一担当の別工程を分離する。未許可先や理由文だけの変更を区別する', async (t) => {
  const { job, set } = setup(t)
  const seen: string[] = []
  let rationale = 'precision'
  const call = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(
      url,
      /^https:\/\/local-routing\.services\.ai\.azure\.com\/providers\/microsoft\/v1\/systemone$/,
    )
    assert.doesNotMatch(
      String(init.body),
      /private-|secret-endpoint|sensitive-id|AIアオ|sunburst|embedding|terra/,
    )
    const { questions, state } = JSON.parse(String(init.body))
    assert.deepEqual(Object.keys(questions.model.criteria).sort(), ['astra', 'luna', 'sol', 'sol61'])
    seen.push(state.role)
    return Response.json({
      model: 'microsoft-decision-1.1',
      answers: {
        model: { choice: state.step === '1/2' ? 'luna' : 'astra' },
        effort: { choice: state.step === '1/2' ? 'low' : 'high' },
        ...(questions.capability && { capability: { choice: 'generate' } }),
        route: { choice: rationale },
      },
    })
  })
  const plan = await proposeExecutionPlan(job, signal)
  assert.ok(plan)
  assert.deepEqual(seen, ['編集', '編集', 'ファクトチェッカー', '独立レビュー担当'])
  assert.deepEqual(
    plan.steps.map((c) => c.model),
    ['gpt-6-luna', 'gpt-6-astra'],
  )
  job.executionPlan = plan
  const digest = designDigest(job)
  rationale = 'complexity'
  assert.deepEqual(await proposeExecutionPlan(job, signal), plan)
  const reordered = JSON.parse(
    JSON.stringify(plan, (_k, v) =>
      v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v,
    ),
  )
  assert.equal(designDigest({ ...job, executionPlan: reordered }), digest)
  reordered.steps[0].effort = 'high'
  assert.notEqual(designDigest({ ...job, executionPlan: reordered }), digest)
  const other = { ...job, model: 'arbitrary-llm', executionPlan: undefined }
  assert.equal(await proposeExecutionPlan(other, signal), undefined)
  const count = call.mock.callCount()
  set({ ...profile, executionModels: ['gpt-6-luna'] })
  assert.throws(() => assertExecutionPlan(job))
  await assert.rejects(completeExecution(plan.steps[1], 'system', 'test', { signal, schema: {} }))
  assert.equal(call.mock.callCount(), count)
  set({ ...profile, executionModels: undefined })
  assert.equal(await proposeExecutionPlan({ ...job, executionPlan: undefined }, signal), undefined)
  await assert.rejects(proposeExecutionPlan(job, signal))
})

test('Decisionの回答にないモデル・不正強度・通信断で実行計画を自動補完しない', async (t) => {
  const { job } = setup(t)
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.ok(url.endsWith('systemone'))
    return Response.json({
      model: 'microsoft-decision-1.1',
      answers: { model: { choice: 'unknown' }, effort: { choice: 'max' }, route: { choice: 'unknown' } },
    })
  })
  await assert.rejects(proposeExecutionPlan(job, signal), /Decision/)
  assert.equal(requests.mock.callCount(), 3)
  requests.mock.mockImplementation(async () => {
    throw Error('network error')
  })
  await assert.rejects(proposeExecutionPlan(job, signal), /Decision/)
  assert.equal(job.executionPlan, undefined)
})

test('固定の合成ケースを両判断器に渡し、正答数・費用の順で選ぶ。根拠と分岐の改変も承認対象', async (t) => {
  const priorRates = meterFixture.currentRates(),
    priorDate = meterFixture.pricedAt()
  t.after(() => meterFixture.publishRates(priorRates, priorDate))
  meterFixture.publishRates(priceFixture as import('./schema.ts').OfficialRate[], '2026-12-18')
  const { job } = setup(t)
  job.steps = [job.steps[0]]
  const probes = [
    { input: '荷物が来ない', expected: '配送' },
    { input: '返金したい', expected: '返品' },
    { input: '相談があります', expected: '要確認' },
  ]
  const options = [
    { label: '配送', criterion: '配達について' },
    { label: '返品', criterion: '返品や返金について' },
  ]
  const runs: string[] = []
  let poor = false
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body))
    if (b.questions?.model) {
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: {
          model: { choice: 'luna' },
          effort: { choice: 'low' },
          route: { choice: 'efficient' },
          ...(b.questions.capability && { capability: { choice: 'classify' } }),
        },
      })
    }
    const { evidence } = b.state ?? JSON.parse(b.input)
    assert.deepEqual(Object.keys(b.state ?? JSON.parse(b.input)), ['evidence'])
    assert.doesNotMatch(String(init.body), /private-|社員番号|expected|secret-endpoint/)
    runs.push(evidence)
    const i = probes.findIndex((p) => p.input === evidence)
    const route = ['c0', 'c1', 'uncertain'][i]
    const usage = { input_tokens: 100, output_tokens: 8 }
    return b.state
      ? Response.json({
          model: 'microsoft-decision-1.1',
          usage,
          answers: { route: { choice: poor ? 'c1' : route } },
        })
      : Response.json({
          usage,
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: JSON.stringify({ route }) }],
            },
          ],
        })
  })
  const design = async (_: string, data: object) => {
    assert.doesNotMatch(JSON.stringify(data), /private-|secret-endpoint/)
    return {
      steps: [
        {
          step: 1,
          question: 'どの窓口か',
          options,
          tools: [],
          probes,
          branches: [
            { label: '配送', next: 0, maxRepeats: 0 },
            { label: '返品', next: 0, maxRepeats: 0 },
            { label: '要確認', next: -1, maxRepeats: 0 },
          ],
        },
      ],
    }
  }
  const plan = await proposeExecutionPlan(job, signal, '', design)
  assert.ok(plan)
  assert.equal(plan.steps[0].evaluation?.winner, 'microsoft-decision-1.1')
  assert.deepEqual(runs.sort(), [...probes, ...probes].map((t) => t.input).sort())
  assert.equal(plan.steps[0].evaluation?.scores[0].correct, 3)
  assert.ok(
    plan.steps[0].evaluation!.scores[0].estimatedYen! < plan.steps[0].evaluation!.scores[1].estimatedYen!,
  )
  job.executionPlan = plan
  const digest = designDigest(job)
  const changed = structuredClone(job)
  changed.executionPlan!.steps[0].decision!.options[0].criterion = '別基準'
  assert.notEqual(designDigest(changed), digest)
  const rerouted = structuredClone(job)
  rerouted.executionPlan!.steps[0].branches![0].next = 'hold'
  assert.notEqual(designDigest(rerouted), digest)
  poor = true
  const second = await proposeExecutionPlan(job, signal, '', design)
  assert.equal(second?.steps[0].evaluation?.winner, 'gpt-6-luna')
  assert.notEqual(second, plan)
  probes.pop()
  await assert.rejects(proposeExecutionPlan(job, signal, '', design), /合成例/)
})

test('比較対象を匿名化し、合成例の基準を満たす文章モデルへの変更だけを許す', async (t) => {
  const { job } = setup(t)
  job.steps = [job.steps[0]]
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body))
    if (b.questions?.model)
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: {
          model: { choice: 'luna' },
          effort: { choice: 'low' },
          route: { choice: 'efficient' },
          ...(b.questions.capability && { capability: { choice: 'generate' } }),
        },
      })
    calls++
    assert.doesNotMatch(b.input, /正解例|private-|secret-endpoint/)
    const value = b.model === 'gpt-6-luna' ? '不足' : '合格'
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify({ value }) }],
        },
      ],
    })
  })
  const plan = await proposeExecutionPlan(job, signal, '', async (_, data) => {
    if ('工程別の単体評価' in data)
      return {
        steps: [
          {
            step: 1,
            question: '',
            options: [],
            branches: [],
            tools: [],
            probes: [
              { input: '代表例', expected: '正解例' },
              { input: '境界例', expected: '正解例2' },
            ],
          },
        ],
      }
    assert.doesNotMatch(JSON.stringify(data), /gpt-|luna|sol/)
    assert.deepEqual(
      (data.単体評価の採点 as { a: string }[]).map((c) => c.a),
      ['不足', '合格'],
    )
    return {
      verdicts: [
        { a: false, b: true },
        { a: true, b: false },
      ],
    }
  })
  assert.equal(calls, 4)
  assert.equal(plan?.steps[0].model, 'gpt-6.1-sol')
  assert.equal(plan?.steps[0].comparisons?.[0].scores[1].correct, 2)
})

test('合成例の比較は両候補の終了を待ち、失敗した例とHTTP状態だけを審議に残す', async (t) => {
  setup(t)
  let calls = 0
  let finished = false
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls++
    if (JSON.parse(String(init.body)).model === 'gpt-6-luna')
      return new Response('private-response', { status: 429 })
    await new Promise((resolve) => setTimeout(resolve, 15))
    finished = true
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify({ value: 'private-result' }) }],
        },
      ],
    })
  })
  await assert.rejects(
    evaluateText(
      { name: 'GPT-6 Luna', model: 'gpt-6-luna', effort: 'low', reason: '単体評価' },
      { role: '編集', instruction: '本文を整理' },
      [{ input: 'private-test', expected: 'private-expected' }],
      async () => assert.fail('片方の応答だけで採点しない'),
      signal,
    ),
    (error: Error) => {
      assert.match(error.message, /合成例1.*GPT-6 Luna.*HTTP 429/)
      assert.doesNotMatch(error.message, /private-|azure-key/)
      return true
    },
  )
  assert.equal(finished, true)
  assert.equal(calls, 2)
})

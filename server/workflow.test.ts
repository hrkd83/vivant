import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import { createAgents } from './agentRuntime.ts'
import { agentNameFor } from './agentTypes.ts'
import { checkPath, FlowHold } from './flow.ts'
import { executeWorkflow } from './workflow.ts'
import type { ExecutionChoice, ExecutionPlan } from './schema.ts'

const job = {
  brief: '依頼の要点整理',
  outcome: '確認用の一覧',
  sources: [{ name: 'メモ', scope: '本文', route: 'manual' as const, operation: '', endpoint: '' }],
  rules: '提出前に人が確認',
}
const model = { id: aiTextId, name: 'テスト用' }
const sequence = [
  { role: '整理', name: 'AIトワ', instruction: '要点を抽出', employeeId: '内部の社員番号' },
  { role: '校正', name: 'AIリツ', instruction: '内容を確認' },
  { role: '整理', name: 'AIトワ', instruction: '一覧に整える' },
]

function routed(t: TestContext, tools = false) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const route = { resource: 'workflow-test', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      decision: { ...route, deployment: 'decision-1-1' },
      executionModels: ['gpt-6-luna', 'gpt-6.1-sol'],
      ...(tools && { speech: true, assetModels: ['text-embedding-3-small'] }),
      organization: { text: 'workflow-test/gpt-6-luna', voice: 'workflow-test/gpt-live-1' },
    }),
    'fake-key-only-for-workflow-tests',
  )
  t.after(() => initAIConfig())
  const luna: ExecutionChoice = { model: 'gpt-6-luna', name: 'GPT-6 Luna', effort: 'low', reason: '抽出' }
  const sol: ExecutionChoice = { model: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', effort: 'high', reason: '比較' }
  const executionPlan: ExecutionPlan = {
    router: 'Microsoft Decision-1.1',
    steps: [sol, luna, { ...luna, effort: 'medium' }],
    quality: { ファクトチェッカー: sol, 独立レビュー担当: sol },
  }
  const runtime = createAgents(t.signal)
  t.after(() => runtime.close())
  return { runtime, model, job: { ...job, model: aiTextId, executionPlan }, sequence, text: 'テスト入力' }
}

test('承認されたモデルだけを呼び、同じ社員の別工程も推論強度と各回の提示内容を記録する', async (t) => {
  const options = routed(t)
  const log: { index: number; model: string; payload: string }[] = []
  const requests: string[][] = []
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    assert.equal(url, 'https://workflow-test.openai.azure.com/openai/v1/responses')
    const body = JSON.parse(String(init.body))
    const item = log.at(-1)!
    assert.equal(body.input, item.payload)
    assert.doesNotMatch(body.input, /内部の社員番号|GPT-6|Microsoft Decision|executionPlan/)
    requests.push([body.model, body.reasoning.effort])
    const answer = JSON.parse(body.input).draft
      ? { action: 'accept', value: null }
      : { action: 'propose', value: '作業' + item.index }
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
  const outputs = await executeWorkflow({
    ...options,
    beforeRequest: (index, payload, model) => log.push({ index, payload, model }),
  })
  assert.deepEqual(
    requests,
    options.job.executionPlan.steps.flatMap(({ model, effort }) => [
      [model, effort],
      [model, effort],
    ]),
  )
  assert.deepEqual(
    log.map((l) => l.index),
    [0, 0, 1, 1, 2, 2],
  )
  assert.match(log[0].model, /GPT-6.1 Sol.*high/)
  assert.match(log[5].model, /GPT-6 Luna.*medium/)
  assert.equal(outputs[0].id, outputs[2].id)
  assert.deepEqual(JSON.parse(log[4].payload).memory, ['作業0'])
})

test('割当の欠落・未登録モデル・推論の差し替えを事前に拒否し、モデル障害時は再送や代替を行わない', async (t) => {
  const options = routed(t)
  const plan = options.job.executionPlan
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).model)
    return new Response(null, { status: 503 })
  })
  for (const broken of [
    { ...plan, steps: plan.steps.slice(0, 2) },
    { ...plan, quality: { 独立レビュー担当: plan.steps[0] } },
    { ...plan, steps: [{ ...plan.steps[0], model: 'not-approved' }, ...plan.steps.slice(1)] },
  ])
    await assert.rejects(executeWorkflow({ ...options, job: { ...options.job, executionPlan: broken } }))
  await assert.rejects(executeWorkflow({ ...options, infer: async () => '別経路' }))
  assert.deepEqual(requests, [])
  assert.deepEqual(options.runtime.snapshots(), [])
  await assert.rejects(executeWorkflow(options))
  assert.deepEqual(requests, ['gpt-6.1-sol'])
  assert.equal(options.runtime.snapshots()[0].outcome, 'failed')
})

test('親経由の推論でも実行担当が下書きと検証を行い、前工程だけを別の社員に渡す', async (t) => {
  const ids = new Map(sequence.map((step) => [step.role, crypto.randomUUID()]))
  const runtime = createAgents(new AbortController().signal, async (role) => {
    const employeeId = ids.get(role)!
    return { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } }
  })
  t.after(() => runtime.close())
  const requests: string[] = []
  const stages: string[] = []
  const outputs = await executeWorkflow({
    runtime,
    job,
    sequence,
    model,
    text: '共有されたメモ',
    track: (index) => async (actor) => {
      stages.push(index + '-' + actor.state)
    },
    async infer(_, payload, schema) {
      assert.equal(schema.additionalProperties, false)
      assert.ok(!payload.includes('内部の社員番号'))
      const data = JSON.parse(payload)
      requests.push(payload)
      if (data.draft !== undefined) return JSON.stringify({ action: 'accept', value: null })
      return JSON.stringify({ action: 'propose', value: data.担当.instruction + '済み' })
    },
  })
  assert.equal(requests.length, 6)
  assert.deepEqual(stages, [
    '0-working',
    '0-checking',
    '1-working',
    '1-checking',
    '2-working',
    '2-checking',
  ])
  assert.equal(JSON.parse(requests[2]).前工程, outputs[0].output)
  assert.deepEqual(JSON.parse(requests[2]).memory, [])
  assert.equal(JSON.parse(requests[4]).前工程, outputs[1].output)
  assert.deepEqual(JSON.parse(requests[4]).memory, [outputs[0].output])
  assert.equal(outputs[0].id, outputs[2].id)
  assert.notEqual(outputs[0].id, outputs[1].id)
  assert.ok(runtime.snapshots().every((v) => v.state === 'released' && v.outcome === 'completed'))
})

test('親での推論が失敗しても別のモデルで再送せず、次工程に進まない', async (t) => {
  const runtime = createAgents(new AbortController().signal)
  t.after(() => runtime.close())
  let calls = 0
  await assert.rejects(
    executeWorkflow({
      runtime,
      job,
      sequence,
      model,
      text: '共有されたメモ',
      async infer() {
        calls++
        throw Error('推論エラー')
      },
    }),
  )
  assert.equal(calls, 1)
  assert.equal(runtime.snapshots().length, 1)
  assert.equal(runtime.snapshots()[0].outcome, 'failed')
  assert.equal(runtime.snapshots()[0].state, 'released')
})

// Two short Ogg pages for transport checks. Speech and model requests stay in the test process.
const audio =
  'T2dnUwAAAAAAAAAAAAAAAAAAAAAAAAAAAAABE09wdXNIZWFkAQEAAAAAAAAAAABPZ2dTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAED+P/+'
function branched(t: TestContext, choices: string[], useLuna = false) {
  const options = routed(t, true)
  const plan = options.job.executionPlan
  const [sol, luna, final] = plan.steps
  const sequence = [
    options.sequence[0],
    options.sequence[1],
    { role: '資料照合', name: 'AIアオ', instruction: '発言の根拠を原文から確認' },
    options.sequence[2],
  ]
  plan.steps = [
    sol,
    {
      ...luna,
      decision: {
        question: '要点は揃っていますか？',
        options: [
          { label: '差戻し', criterion: '要点が欠けている' },
          { label: '要照合', criterion: '発言の裏取りが必要' },
          { label: '整理済み', criterion: '内容に不足なし' },
        ],
      },
      ...(useLuna && {
        evaluation: {
          winner: luna.model,
          cases: 1,
          basis: '分類を確認',
          scores: [{ model: luna.model, correct: 1, meanMs: 10 }],
        },
      }),
      branches: [
        { label: '差戻し', next: 1, maxRepeats: 1 },
        { label: '要照合', next: 3 },
        { label: '整理済み', next: 4 },
        { label: '要確認', next: 'hold' },
      ],
    },
    {
      ...sol,
      tools: [
        { kind: 'stt', model: 'speech:stt', reason: '調査対象の発言を文字起こし' },
        { kind: 'embedding', model: 'text-embedding-3-small', reason: '関連箇所を検索' },
      ],
    },
    { ...final, tools: [{ kind: 'tts', model: 'speech:tts', reason: '確定した要点を読み上げ' }] },
  ]
  const urls: string[] = []
  const judgeInputs: unknown[] = []
  const steps: { model: string; effort: string; input: string }[] = []
  const speech: string[] = []
  let drafts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    urls.push(url)
    if (url.includes('/tts/')) {
      speech.push(String(init.body))
      return new Response(Buffer.from(audio, 'base64'))
    }
    if (url.includes('/stt/'))
      return Response.json({ RecognitionStatus: 'Success', DisplayText: '受付は金曜日です。' })
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/embeddings'))
      return Response.json({
        data: body.input.map((part: string, index: number) => ({
          index,
          embedding: part.includes('発言') || part.includes('金曜日') ? [1, 0] : [0, 1],
        })),
      })
    if (url.endsWith('/systemone')) {
      judgeInputs.push(body.state)
      return Response.json({
        model: 'microsoft-decision-1.1',
        answers: { route: { choice: choices.shift() } },
      })
    }
    assert.equal(url, 'https://workflow-test.openai.azure.com/openai/v1/responses')
    const payload = JSON.parse(body.input)
    let answer: unknown
    if (payload.evidence) {
      judgeInputs.push(payload)
      answer = { route: choices.shift() }
    } else if (payload.判定) answer = { evidence: '抽出した要点の状態' }
    else if (payload.draft) answer = { action: 'accept', value: null }
    else {
      steps.push({ model: body.model, effort: body.reasoning.effort, input: body.input })
      answer = { action: 'propose', value: '作業結果' + ++drafts }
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
  const run = () => executeWorkflow({ ...options, sequence, audio })
  return { run, plan, urls, judgeInputs, steps, speech, runtime: options.runtime }
}

test('Decisionで差戻し後に再判定し、不要な工程を飛ばして同じ社員が別モデルで納品用の音声を作る', async (t) => {
  const { run, plan, urls, judgeInputs, steps, speech, runtime } = branched(t, ['c0', 'c2'])
  const results = await run()
  assert.deepEqual(checkPath(plan, results), [0, 1, 0, 1, 3])
  assert.deepEqual(
    results.map((s) => s.stepNumber),
    [1, 2, 1, 2, 4],
  )
  assert.deepEqual(
    results.map((s) => s.output),
    ['作業結果1', '差戻し', '作業結果2', '整理済み', '作業結果3'],
  )
  assert.equal(results[0].id, results[2].id)
  assert.equal(results[0].id, results[4].id)
  assert.equal(results[1].id, results[3].id)
  assert.notEqual(results[0].id, results[1].id)
  assert.deepEqual(
    steps.map((s) => [s.model, s.effort]),
    [
      ['gpt-6.1-sol', 'high'],
      ['gpt-6.1-sol', 'high'],
      ['gpt-6-luna', 'medium'],
    ],
  )
  assert.deepEqual(JSON.parse(steps[1].input).memory, ['作業結果1'])
  assert.equal(JSON.parse(steps[1].input).前工程, '差戻し')
  assert.deepEqual(JSON.parse(steps[2].input).memory, ['作業結果1', '作業結果2'])
  assert.deepEqual(JSON.parse(steps[2].input).補足.通過工程, [1, 2, 1, 2])
  assert.equal(JSON.parse(steps[2].input).補足.判定前の成果, '作業結果2')
  assert.deepEqual(judgeInputs, [{ evidence: '抽出した要点の状態' }, { evidence: '抽出した要点の状態' }])
  assert.equal(urls.filter((url) => url.endsWith('/systemone')).length, 2)
  assert.ok(urls.every((url) => !url.includes('/stt/') && !url.endsWith('/embeddings')))
  assert.equal(speech.length, 1)
  assert.match(speech[0], />作業結果3</)
  assert.deepEqual(
    results.flatMap((s) => s.assets ?? []),
    [{ kind: 'tts', model: 'speech:tts', mime: 'audio/ogg', base64: audio }],
  )
  assert.equal(runtime.snapshots().length, 2)
  assert.ok(
    runtime.snapshots().every((agent) => agent.state === 'released' && agent.outcome === 'completed'),
  )
})

test('Lunaが選ばれた判定で照合に分岐した場合だけ、文字起こしと検索抜粋を担当に渡す', async (t) => {
  const { run, plan, urls, judgeInputs, steps } = branched(t, ['c1'], true)
  const results = await run()
  assert.deepEqual(checkPath(plan, results), [0, 1, 2, 3])
  assert.deepEqual(judgeInputs, [{ evidence: '抽出した要点の状態' }])
  assert.ok(urls.every((url) => !url.endsWith('/systemone')))
  assert.equal(urls.filter((url) => url.includes('/stt/')).length, 1)
  assert.equal(urls.filter((url) => url.endsWith('/embeddings')).length, 1)
  assert.equal(results[2].transcript, '受付は金曜日です。')
  const task = JSON.parse(steps[1].input)
  assert.equal(task.補足.文字起こし, results[2].transcript)
  assert.equal(JSON.parse(task.補足.検索結果[0].text)[0].text, results[2].transcript)
  assert.equal(JSON.parse(steps[2].input).補足.文字起こし, results[2].transcript)
  assert.ok(steps.every((s) => !s.input.includes(audio)))
  assert.equal(results[3].assets?.[0].mime, 'audio/ogg')
})

test('繰り返し回数の超過で納品を保留し、追加の再実行や音声生成を行わない', async (t) => {
  const { run, steps, judgeInputs, speech } = branched(t, ['c0', 'c0'])
  await assert.rejects(run(), (e) => e instanceof FlowHold && /繰り返し回数/.test(e.message))
  assert.equal(steps.length, 2)
  assert.equal(judgeInputs.length, 2)
  assert.deepEqual(speech, [])
})

test('判断材料が足りないときは承認された保留先で止め、以降の工程を呼ばない', async (t) => {
  const { run, steps, judgeInputs, speech } = branched(t, ['uncertain'])
  await assert.rejects(run(), (e) => e instanceof FlowHold && /要確認/.test(e.message))
  assert.equal(steps.length, 1)
  assert.equal(judgeInputs.length, 1)
  assert.deepEqual(speech, [])
})

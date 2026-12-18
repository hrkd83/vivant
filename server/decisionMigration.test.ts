import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { applyGrants, initAIConfig, setRoleBindings, withTrialRole } from './ai-config.ts'
import { decisionTurn } from './businessDecision.ts'
import { chooseDecision } from './decision.ts'
import { migrationNotices, planModels, currentCatalog, publishCatalog } from './modelRegistry.ts'
import { decisionId, routeHash, textId } from './pluginBindings.ts'
import { flushCharges, recordCharges } from './usage.ts'
import { evaluateDecision } from './modelEvaluation.ts'
import type { ExecutionChoice } from './schema.ts'

// Synthetic version solely to verify that no provider release is hardcoded.
const future = 'microsoft-decision-9.9'
function grant(id: string, deployment: string) {
  const connection = {
    endpoint: 'https://test.openai.azure.com',
    deployment,
    auth: 'key' as const,
    keyEnv: 'VIVANT_MODEL_KEY_FAKE',
  }
  return { id, deployment, connection, binding: routeHash(id, connection), enabled: true }
}
function setup(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', VIVANT_MODEL_KEY_FAKE: 'offline-key' })
  const grants = [grant(decisionId, 'previous'), grant(future, 'candidate'), grant(textId, 'text')]
  const original = currentCatalog()
  initAIConfig()
  applyGrants(grants)
  const charges: string[] = []
  recordCharges(async (row) => {
    charges.push(row.model)
  })
  t.after(async () => {
    await flushCharges()
    recordCharges()
    publishCatalog(original)
    initAIConfig()
  })
  return { grants, charges }
}
const question = {
  question: 'どの窓口か',
  options: [
    { label: '相談', criterion: '質問' },
    { label: '受付', criterion: '申請' },
  ],
}
const state = { evidence: '質問' }
const choices = { route: { instructions: '分類', criteria: { c0: '質問', c1: '申請' } } }
const step: ExecutionChoice = {
  name: 'GPT-6 Luna',
  model: textId,
  effort: 'low',
  reason: '抽出',
  decision: question,
}
const secondTurn = {
  task: {},
  turn: 2,
  remaining: 1,
  tools: [],
  memory: [],
  observations: [],
  draft: '質問',
}

test('選定役を別のDecisionに移しても承認済みの分類器や課金先をすり替えない', async (t) => {
  const { grants, charges } = setup(t)
  const calls: string[] = []
  let mismatch = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.endsWith('/systemone'))
    const { model } = JSON.parse(String(init.body))
    calls.push(model)
    return Response.json({
      model: model === 'candidate' && !mismatch ? future : decisionId,
      answers: { route: { choice: 'c0' } },
      usage: { input_tokens: 13 },
    })
  })
  const ask = () => chooseDecision(state, choices, t.signal)
  await withTrialRole('decision', future, ask)
  await ask()
  setRoleBindings({ decision: { model: future, binding: grants[1].binding } })
  await ask()
  const old = await decisionTurn(step, question, secondTurn, t.signal, 'Microsoft Decision-1.1')
  assert.deepEqual(old, { action: 'finish', value: '相談' })
  await decisionTurn(
    { ...step, evaluation: { winner: future, basis: '試験', scores: [], cases: 3 } },
    question,
    secondTurn,
    t.signal,
    'Microsoft Decision-1.1',
  )
  await flushCharges()
  assert.deepEqual(calls, ['candidate', 'previous', 'candidate', 'previous', 'candidate'])
  assert.deepEqual(charges, [future, decisionId, future, decisionId, future])
  mismatch = true
  await assert.rejects(ask(), /応答/)
  applyGrants([grants[0], grant(future, 'changed'), grants[2]])
  await assert.rejects(ask(), /未設定/)
  assert.equal(calls.length, 6)
})

test('選定役・判定役・補助・検査の廃止を重複なく検出し、単体評価で敗れた候補は対象外', () => {
  const value = planModels(
    {
      router: 'Microsoft Decision-9.9',
      quality: { 独立レビュー担当: { ...step, model: 'review', decision: undefined } },
      steps: [
        {
          ...step,
          tools: [{ kind: 'tts', model: 'speech:tts', reason: '読み上げ' }],
          evaluation: {
            winner: decisionId,
            cases: 2,
            scores: [{ model: 'unused', correct: 0, meanMs: 1 }],
            basis: '試験',
          },
        },
        step,
      ],
    },
    'unusedDefault',
  )
  assert.deepEqual(new Set(value), new Set([textId, decisionId, future, 'speech:tts', 'review']))
  assert.equal(value.length, 5)
})

test('旧Decisionを廃止前の新規比較から除外し、許可済みResponsesが一つでも全ラベルの合成例を検証する', async (t) => {
  const { grants } = setup(t)
  const retirement = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10)
  publishCatalog({
    ...currentCatalog(),
    models: [{ id: decisionId, provider: 'test', purpose: 'test', regions: [], retirement }],
  })
  assert.deepEqual(migrationNotices({ router: 'Microsoft Decision-1.1', steps: [step], quality: {} }), [
    { model: decisionId, retirement },
  ])
  applyGrants([grants[0], grants[2]])
  setRoleBindings({ decision: { model: textId, binding: grants[2].binding } })
  const outputs = ['c0', 'c1', 'uncertain', 'unapproved']
  const request = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body))
    assert.equal(data.model, 'text')
    assert.ok(url.endsWith('/responses'))
    assert.deepEqual(Object.keys(JSON.parse(data.input)), ['evidence'])
    const text = JSON.stringify({ route: outputs.shift() })
    return Response.json({
      output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text }] }],
    })
  })
  const evaluation = await evaluateDecision(
    question,
    [
      { input: '質問', expected: '相談' },
      { input: '申請', expected: '受付' },
      { input: '不明', expected: '要確認' },
    ],
    t.signal,
    'GPT-6 Luna',
  )
  assert.equal(evaluation?.winner, textId)
  assert.deepEqual(
    evaluation?.scores.map((s) => s.correct),
    [3],
  )
  await assert.rejects(chooseDecision(state, choices, t.signal), /応答/)
  applyGrants([grants[0], grant(textId, 'another')])
  await assert.rejects(chooseDecision(state, choices, t.signal), /未設定/)
  assert.equal(request.mock.callCount(), 4)
})

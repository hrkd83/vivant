import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  advisorCredential,
  aiCredential,
  aiTextId,
  allowedExecution,
  applyGrants,
  assetCredential,
  boardRoute,
  decisionCredential,
  executionCredential,
  initAIConfig,
  initialVersionBindings,
  modelCatalog,
  newExecutionCandidates,
  organizationAccess,
  presetModel,
  setRoleBindings,
  setSetup,
  setupOptions,
  textEndpoint,
  voiceNameForDisplay,
} from './ai-config.ts'
import { textClassifier } from './decisionModels.ts'
import { assertExecutionPlan, proposeExecutionPlan } from './executionRouting.ts'
import { routeHash, textId } from './pluginBindings.ts'
import type { Assignment, ModelApi, ModelGrant } from './schema.ts'
import { availableTools } from './workTools.ts'

const endpoint = 'https://gateway.example.org'
function grant(id: string, api: ModelApi, deployment = 'route-' + api): ModelGrant {
  const connection = {
    deployment,
    endpoint,
    gateway: true as const,
    auth: 'key' as const,
    keyEnv: 'VIVANT_APIM_KEY_TEST',
    api,
  }
  return { id, deployment, connection, enabled: true, binding: routeHash(id, connection) }
}

function fixture(t: TestContext) {
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '',
    VIVANT_MODEL_GATEWAY_ORIGIN: endpoint,
    VIVANT_APIM_KEY_TEST: 'offline-key',
  })
  initAIConfig()
  t.after(() => initAIConfig())
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('外部通信は不要です'))
  const grants = [
    grant(textId, 'text', 'chat'),
    grant('Example/Writer', 'text'),
    grant('gpt-image-2.6-sunburst', 'image'),
    grant('Example/Index', 'embedding'),
    grant('Example/Agent', 'voice'),
    grant('Example/Router', 'decision'),
  ]
  setSetup({
    completedAt: '2026-01-01',
    execution: grants[1].id,
    board: grants[1].id,
    bindings: Object.fromEntries(grants.map((g) => [g.id, g.binding!])),
  })
  applyGrants(grants)
  setRoleBindings(initialVersionBindings(grants))
  return { grants, request }
}

test('台帳外モデルは利用を許可した API に対応する業務だけで配備名を解決する', async (t) => {
  const { grants, request } = fixture(t)
  assert.deepEqual(
    newExecutionCandidates().map((m) => m.id),
    [textId, 'Example/Writer'],
  )
  assert.ok(setupOptions().board.includes('Example/Writer'))
  assert.equal(boardRoute()?.name, 'Example/Writer')
  assert.equal((await advisorCredential('sol')).model, 'route-text')
  const choice = presetModel()!
  assert.equal(choice.model, 'Example/Writer')
  assert.equal((await executionCredential(choice, t.signal)).model, 'route-text')
  assert.ok(allowedExecution(textClassifier(choice.model)!))
  assert.equal(voiceNameForDisplay(), 'Example/Agent')
  assert.equal((await aiCredential('voice')).model, 'route-voice')
  assert.equal((await decisionCredential(t.signal)).model, 'route-decision')
  assert.deepEqual(
    availableTools().map((m) => m.model),
    ['gpt-image-2.6-sunburst', 'Example/Index'],
  )
  const image = await assetCredential('gpt-image-2.6-sunburst', 'image', t.signal)
  assert.equal(image.model, 'route-image')
  assert.equal(image.url, endpoint + '/models/openai-images/v1/generations')
  await assert.rejects(assetCredential('Example/Index', 'image', t.signal))
  await assert.rejects(assetCredential('Example/Writer', 'embedding', t.signal))
  applyGrants(grants.slice(0, 1))
  assert.ok(!allowedExecution(choice))
  assert.equal(boardRoute(), undefined)
  assert.equal(availableTools().length, 0)
  await assert.rejects(aiCredential('voice'))
  await assert.rejects(decisionCredential(t.signal))
  assert.equal(request.mock.callCount(), 0)
})

test('判断用APIは台帳にないテキスト候補を選べる。再設定後に異なるAPIへ工程を転送しない', async (t) => {
  const { grants, request } = fixture(t)
  request.mock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
    assert.ok(String(url).endsWith('/systemone'))
    const { model, questions } = JSON.parse(String(init?.body))
    assert.equal(model, 'route-decision')
    const [label] = Object.entries(questions.model.criteria).find(([, x]) =>
      String(x).startsWith('Example/Writer'),
    )!
    assert.match(label, /^m\d+$/)
    return Response.json({
      model: 'Example/Router',
      answers: {
        model: { choice: label },
        route: { choice: 'precision' },
        effort: { choice: 'medium' },
        ...(questions.capability && { capability: { choice: 'generate' } }),
      },
    })
  })
  const job: Assignment = {
    id: 'example',
    model: aiTextId,
    brief: '検討',
    rules: '合成例',
    outcome: '提出案',
    approved: false,
    sources: [],
    steps: [{ role: '編集', name: '担当', instruction: '要約' }],
    results: [],
    discussion: [],
  }
  job.executionPlan = await proposeExecutionPlan(job, t.signal)
  assert.equal(job.executionPlan?.steps[0].model, 'Example/Writer')
  assert.equal(job.executionPlan?.router, 'Example/Router')
  assertExecutionPlan(job)
  applyGrants([grant('Example/Writer', 'image'), ...grants.filter((g) => g.id !== 'Example/Writer')])
  assert.throws(() => assertExecutionPlan(job))
  assert.equal(boardRoute(), undefined)
})

test('従来の会話用モデルIDでも保存したAPIが画像ならテキストを送らない', async (t) => {
  const { request } = fixture(t)
  applyGrants([grant(textId, 'image')])
  assert.equal(organizationAccess().model, undefined)
  assert.equal(textEndpoint(), undefined)
  assert.equal(textClassifier(textId), undefined)
  assert.equal(modelCatalog().find((m) => m.id === textId)?.kind, 'image')
  await assert.rejects(aiCredential('text'))
  assert.equal(request.mock.callCount(), 0)
})

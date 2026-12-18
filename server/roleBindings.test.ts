import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  advisorCredential,
  advisorName,
  aiCredential,
  aiTextId,
  applyGrants,
  boardRoute,
  changeGrants,
  decisionCredential,
  decisionEndpoint,
  initAIConfig,
  initialVersionBindings,
  modelCatalog,
  modelPlugins,
  organizationAccess,
  presetModel,
  presetReady,
  previousTextAnchor,
  roleCandidates,
  roleModel,
  setRoleBindings,
  setSetup,
  setupOptions,
  textEndpoint,
  textTarget,
  voiceConfigured,
  voiceNameForDisplay,
  withTrialRole,
} from './ai-config.ts'
import { bindingIdentity } from './gateway.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { billingModel, decisionId, liveId, routeHash, textId } from './pluginBindings.ts'
import type { ModelGrant, ModelRole, RoleBindings } from './schema.ts'

const replacements = {
  text: 'gpt-6.1-luna',
  voice: 'gpt-live-9.9',
  decision: 'microsoft-decision-9.9',
  board: 'gpt-6.2-sol',
  astra: 'gpt-6.3-astra',
  execution: 'gpt-6.1-terra',
}
const current = {
  text: textId,
  voice: liveId,
  decision: decisionId,
  board: 'gpt-6.1-sol',
  astra: 'gpt-6.2-astra',
  execution: 'gpt-6-terra',
}
const roles = Object.keys(current) as ModelRole[]
const grant = (id: string, deployment = 'alias-' + id) => {
  const connection = {
    endpoint: 'https://fake.openai.azure.com',
    deployment,
    auth: 'key' as const,
    keyEnv: 'VIVANT_MODEL_KEY_T',
  }
  return { id, deployment, enabled: true, binding: routeHash(id, connection), connection }
}
function setup(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', VIVANT_MODEL_KEY_T: 'isolated-test-key' })
  t.mock.method(globalThis, 'fetch', async () => assert.fail('外部通信は禁止'))
  initAIConfig()
  const prior = currentCatalog()
  t.after(() => {
    initAIConfig()
    publishCatalog(prior)
  })
  const original = Object.values(current).map((id) => grant(id))
  const newer = Object.values(replacements).map((id) => grant(id))
  const grants = [...original, ...newer]
  setSetup({
    execution: current.execution,
    board: current.board,
    completedAt: '2026-01-01',
    bindings: Object.fromEntries(original.map((g) => [g.id, g.binding])),
  })
  applyGrants(original)
  const pinned = initialVersionBindings(original)
  setRoleBindings(pinned)
  applyGrants(grants)
  const publish = (retiring: string[]) =>
    publishCatalog({
      region: 'global',
      source: 'test',
      asOf: '2026-01-01',
      models: grants.map((g) => ({
        id: g.id.replace('microsoft-decision', 'Microsoft-Decision'),
        provider: 'test',
        purpose: 'test',
        regions: [],
        globalStandard: true,
        retirement: retiring.includes(g.id) ? '2000-01-01' : undefined,
      })),
    })
  publish([])
  const rotation: RoleBindings = {}
  for (const role of roles) {
    const model = replacements[role]
    rotation[role] = {
      model,
      binding: grant(model).binding,
      ...(role === 'text' && { anchor: previousTextAnchor() }),
    }
  }
  return { original, newer, grants, pinned, publish, rotation }
}

test('公式台帳の数値版を個別に登録でき、権限を与えただけでは既存の経路を変更しない', async (t) => {
  const { grants, original, newer, pinned, publish } = setup(t)
  const next = initialVersionBindings(grants, pinned)
  assert.deepEqual(next, pinned)
  for (const role of roles) {
    assert.equal(roleModel(role), current[role])
    assert.ok(roleCandidates(role).includes(replacements[role]))
  }
  assert.ok(!roleCandidates('board').includes(current.astra))
  assert.ok(!roleCandidates('voice').includes(replacements.decision))
  assert.equal(roleCandidates('decision')[0], replacements.decision)
  assert.equal(roleCandidates('execution')[0], replacements.execution)
  assert.equal(roleCandidates('text')[0], replacements.text)
  const candidates = modelPlugins(original)
  for (const kind of ['voice', 'decision'] as const) {
    const id = replacements[kind]
    const candidate = candidates.find((m) => m.id === id)
    assert.ok(candidate?.configurable && candidate.status === 'candidate')
    assert.equal(candidate.kind, kind)
  }
  assert.ok(modelCatalog().find((m) => m.id === replacements.decision && m.status === 'ready'))
  setRoleBindings(initialVersionBindings(newer))
  applyGrants(newer)
  assert.equal(roleModel('decision'), replacements.decision)
  assert.equal(voiceNameForDisplay(), 'GPT-Live 9.9')
  assert.equal((await aiCredential('voice')).model, grant(replacements.voice).deployment)
  publish(Object.values(current))
  assert.ok(!modelPlugins(newer).some((m) => m.id === current.voice || m.id === current.decision))
  assert.match(modelPlugins(grants).find((m) => m.id === current.decision)!.reason!, /廃止済み/)
})

test('新規導入で新しい判定モデルだけを有効化。別の版を追加しても無断で変えず、廃止済みの再登録も拒否', async (t) => {
  const { publish } = setup(t)
  initAIConfig()
  let ledger: ModelGrant[] = []
  const target = replacements.decision
  const register = (id: string) =>
    changeGrants(ledger, {
      action: 'modelPlugin',
      target: id,
      operation: 'register',
      connection: grant(id).connection,
    })
  const enable = (id: string) =>
    changeGrants(ledger, { action: 'modelPlugin', target: id, operation: 'enable' })
  ledger = register(target)!
  assert.equal(decisionEndpoint(), undefined)
  ledger = enable(target)!
  applyGrants(ledger)
  const first = initialVersionBindings(ledger)
  setRoleBindings(first)
  assert.equal(decisionEndpoint()?.name, 'Microsoft Decision-9.9')
  assert.equal((await decisionCredential(t.signal)).model, grant(target).deployment)
  ledger = register(current.decision)!
  ledger = enable(current.decision)!
  applyGrants(ledger)
  setRoleBindings(initialVersionBindings(ledger, first))
  await withTrialRole('decision', current.decision, async () => {
    assert.equal((await decisionCredential(t.signal)).model, grant(current.decision).deployment)
  })
  assert.equal(roleModel('decision'), target)
  publish([current.decision])
  await assert.rejects(decisionCredential(t.signal, current.decision))
  ledger = changeGrants(ledger, { action: 'modelPlugin', operation: 'disable', target: current.decision })!
  assert.equal(enable(current.decision), undefined)
  ledger = changeGrants(ledger, { action: 'modelPlugin', operation: 'remove', target: current.decision })!
  assert.equal(register(current.decision), undefined)
  applyGrants(ledger)
  assert.equal((await decisionCredential(t.signal)).model, grant(target).deployment)
})

test('試行は並行する実運用の経路に漏れず、資格情報と費用のモデル識別子も試行先で一致', async (t) => {
  setup(t)
  const trial = withTrialRole('text', replacements.text, async () => {
    const auth = await aiCredential('text')
    assert.equal(auth.model, grant(replacements.text).deployment)
    assert.equal(billingModel(auth.headers, auth.model), replacements.text)
    assert.equal(textEndpoint()?.name, 'GPT-6.1 Luna')
    assert.ok(presetReady())
    assert.equal(roleModel('voice'), current.voice)
  })
  assert.equal((await aiCredential('text')).model, grant(current.text).deployment)
  await trial
  assert.equal(roleModel('text'), current.text)
  await assert.rejects(withTrialRole('voice', replacements.text, async () => undefined))
  await assert.rejects(withTrialRole('board', 'gpt-6-sol', async () => undefined))
})

test('切替後は旧モデル廃止後も稼働し、承認ハッシュを維持。別の配備に変更された場合は元に戻さず拒否', async (t) => {
  const { original, newer, rotation, publish } = setup(t)
  const web = bindingIdentity('vivant-web-search')
  const before = bindingIdentity(aiTextId)
  setRoleBindings(rotation)
  publish(Object.values(current))
  assert.equal(presetModel()?.model, replacements.execution)
  assert.equal(setupOptions().activeBoard, replacements.board)
  assert.equal(voiceNameForDisplay(), 'GPT-Live 9.9')
  assert.equal(boardRoute()?.effort, 'high')
  assert.equal(advisorName('sol'), 'GPT-6.2 Sol')
  assert.equal(advisorName('astra'), 'GPT-6.3 Astra')
  assert.equal((await advisorCredential('sol')).model, grant(replacements.board).deployment)
  assert.equal((await aiCredential('voice')).model, grant(replacements.voice).deployment)
  assert.equal((await aiCredential('text')).model, grant(replacements.text).deployment)
  assert.equal((await decisionCredential(t.signal)).model, grant(replacements.decision).deployment)
  assert.deepEqual(bindingIdentity(aiTextId), before)
  assert.deepEqual(bindingIdentity('vivant-web-search'), web)
  assert.notDeepEqual(textTarget(), before)
  publish([])
  const changed: ModelGrant[] = newer.map((g) => grant(g.id, 'different-' + g.id))
  applyGrants([...original, ...changed])
  assert.equal(boardRoute(), undefined)
  assert.equal(organizationAccess().model, undefined)
  assert.equal(voiceConfigured(), false)
  assert.equal(decisionEndpoint(), undefined)
  assert.equal(presetReady(), false)
  assert.equal(bindingIdentity(aiTextId), undefined)
  await assert.rejects(aiCredential('text'))
  await assert.rejects(decisionCredential(t.signal))
  await assert.rejects(aiCredential('voice'))
})

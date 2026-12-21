import assert from 'node:assert/strict'
import test from 'node:test'
import { initAIConfig, modelPlugins } from './ai-config.ts'
import { initialDiscovery, installDefaults, savePlugin } from './installation.ts'
import { openLedger } from './ledger.ts'
import { createPresets } from './presets.ts'
import { initial } from './platform.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { customRoute, setBindings } from './pluginBindings.ts'
import type { PluginCommand } from './modelPlugins.ts'
import type { Session, OfficialCatalog, AzureService } from './schema.ts'

const directService = {
  endpoint: `https://test-${crypto.randomUUID()}.cognitiveservices.azure.com`,
  deployment: '',
  auth: 'entra' as const,
}
const serviceSource = 'https://learn.microsoft.com/en-us/azure/ai-services/what-are-ai-services'
const service = (id: string, name: string, state: AzureService['state'] = 'available'): AzureService => ({
  id,
  name,
  state,
  url: serviceSource,
})
const feed = {
  services: [
    service('speech', 'Speech'),
    service('document-intelligence', 'Document Intelligence'),
    service('language', 'Language'),
    service('example', 'Example'),
    service('obsolete', 'Obsolete', 'retired'),
  ],
  servicesAsOf: '2026-12-18',
  serviceSource,
}

test('既存台帳のサービス一覧を補完。モデル・許可・定例の実績を変えず、公式表にあるサービスだけを候補にする', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  initAIConfig()
  t.after(() => initAIConfig())
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const presets = createPresets(db.presets)
  await presets.init()
  await db.change('init', 0, initial)
  await installDefaults(db)
  const catalog: OfficialCatalog = {
    asOf: '2026-12-01',
    source: 'test',
    region: 'global',
    models: [{ id: 'gpt-6-luna', regions: [], purpose: 'text', provider: 'test', globalStandard: true }],
  }
  const before = await initialDiscovery(db, { prices: async () => [], catalog: async () => catalog })(
    'discover',
    t.signal,
  )
  const candidates = () => modelPlugins([]).filter((p) => p.service)
  assert.deepEqual(candidates(), [])
  const baseline = currentCatalog()
  const prior = (await db.presets.read()).jobs
  const backfill = initialDiscovery(db, undefined, async () => feed)
  const after = await backfill('service-import', t.signal, before.seq)
  assert.equal(after.events[0].action, 'serviceDiscovery')
  assert.deepEqual(after.state.modelGrants, before.state.modelGrants)
  assert.deepEqual((await db.presets.read()).jobs, prior)
  assert.deepEqual(currentCatalog().models, baseline.models)
  assert.equal(currentCatalog().services?.length, 5)
  await presets.init()
  assert.deepEqual(currentCatalog().services, feed.services)
  assert.equal(currentCatalog().asOf, catalog.asOf)
  assert.deepEqual(
    candidates().map((p) => p.id),
    ['speech:tts', 'speech:stt', 'azure:document-read', 'azure:language', 'azure:catalog:example'],
  )
  assert.equal(candidates().at(-1)?.configurable, false)
  await assert.rejects(backfill('service-again', t.signal, after.seq), /初回取得/)
  let r = after
  for (const target of ['azure:document-read', 'azure:language', 'speech:tts', 'speech:stt']) {
    r = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation: 'register', connection: directService },
      'register-' + target,
      r.seq,
    )
    assert.equal(customRoute(target), undefined)
    r = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation: 'enable' },
      'enable-' + target,
      r.seq,
    )
    assert.equal(customRoute(target)?.auth, 'entra')
  }
  const full = currentCatalog()
  publishCatalog({
    ...full,
    services: [service('speech', 'Speech', 'retired'), service('language', 'Language', 'retiring')],
  })
  assert.deepEqual(candidates(), [])
  assert.equal(customRoute('speech:tts'), undefined)
  assert.equal(customRoute('speech:stt'), undefined)
  const saved = modelPlugins(r.state.modelGrants!)
  assert.match(saved.find((p) => p.id === 'speech:tts')!.reason!, /廃止/)
  assert.equal(saved.find((p) => p.id === 'azure:document-read')!.status, 'enabled')
  assert.equal(customRoute('azure:language')?.auth, 'entra')
})

test('Document Intelligenceの3モデルを1件の接続として一括登録・有効化・変更・解除する', async (t) => {
  const endpoint = 'https://gateway.example.com'
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_MODEL_GATEWAY_ORIGIN: endpoint,
    VIVANT_APIM_KEY_TEST: 'synthetic-test-subscription',
  })
  const original = currentCatalog()
  initAIConfig()
  t.after(() => {
    initAIConfig()
    publishCatalog(original)
  })
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await createPresets(db.presets).init()
  await db.change('init', 0, initial)
  let record = await installDefaults(db)
  publishCatalog({ ...currentCatalog(), ...feed })
  const target = 'azure:document-read'
  const models = ['read', 'layout', 'invoice']
  const connection = {
    endpoint,
    gateway: true as const,
    deployment: '',
    auth: 'key' as const,
    keyEnv: 'VIVANT_APIM_KEY_TEST',
  }
  const change = async (operation: PluginCommand['operation'], extra: Partial<PluginCommand> = {}) => {
    record = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation, ...extra },
      crypto.randomUUID(),
      record.seq,
    )
    assert.match(record.events[0].label, /Read・Layout・Invoice/)
    const stored = (await db.read())!.state.modelGrants!
    const item = modelPlugins(stored).find((p) => p.id === target)!
    if (operation === 'remove') {
      assert.deepEqual(stored, [])
      assert.equal(item.documentModels, undefined)
      assert.equal(customRoute(target), undefined)
      return
    }
    assert.equal(stored.length, 1)
    assert.deepEqual(stored[0].documentModels, models)
    assert.deepEqual(item.documentModels, models)
    assert.equal(item.status, operation === 'enable' ? 'enabled' : 'registered')
    assert.equal(!!customRoute(target), operation === 'enable')
  }
  await assert.rejects(change('register'))
  const forged = { connection, documentModels: ['invoice'] }
  await assert.rejects(change('register', forged))
  await change('register', { connection })
  await change('enable')
  const legacy = structuredClone(record.state.modelGrants!)
  delete legacy[0].documentModels
  assert.deepEqual(modelPlugins(legacy).find((p) => p.id === target)?.documentModels, models)
  const restore = setBindings(legacy)
  assert.equal(customRoute(target)?.endpoint, endpoint)
  legacy[0].documentModels = ['read']
  setBindings(legacy)
  assert.equal(customRoute(target), undefined)
  assert.ok(modelPlugins(legacy).find((p) => p.id === target)?.reason)
  restore()
  await assert.rejects(change('update', { connection }))
  await change('disable')
  await change('update', { connection: directService })
  await change('enable')
  assert.equal(customRoute(target)?.auth, 'entra')
  await change('disable')
  await change('remove')
})

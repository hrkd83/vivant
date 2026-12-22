import test from 'node:test'
import assert from 'node:assert/strict'
import { fixtureNarrative } from '../scripts/fixtures/board.ts'
import {
  applyGrants,
  boardRoute,
  presetModel,
  presetReady,
  setupOptions,
  decisionEndpoint,
  initAIConfig,
  installLocalFoundry,
  modelCatalog,
  modelPlugins,
  organizationAccess,
  speechConfigured,
  textEndpoint,
  voiceConfigured,
  aiCredential,
} from './ai-config.ts'
import { initial, apply } from './platform.ts'
import {
  initialDiscovery,
  installDefaults,
  retrySetupRates,
  savePlugin,
  saveSetup,
} from './installation.ts'
import { openLedger } from './ledger.ts'
import { createPresets } from './presets.ts'
import { acceptInventory, currentCatalog, currentRates, publishCatalog } from './modelRegistry.ts'
import { authorized } from './boardPolicy.ts'
import type { Session, OfficialCatalog, OfficialRate } from './schema.ts'

import { ensurePresetAssignments } from './presetAssignments.ts'

const text = 'gpt-6-luna',
  sol = 'gpt-6.1-sol',
  voice = 'gpt-live-1',
  decision = 'microsoft-decision-1.1'
function bind(resource = 'plugin-test') {
  const account = { resource, keyResourceGroup: 'tests' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...account, deployment: text },
      voice: { ...account, deployment: voice },
      decision: { ...account, deployment: 'decision-1-1' },
      organization: {
        text: resource + '/' + text,
        voice: resource + '/' + voice,
        sol: resource + '/' + sol,
      },
      executionModels: [text, sol],
      assetModels: ['text-embedding-3-small'],
      speech: true,
    }),
    'isolated-test-account-not-a-secret',
  )
}
const catalog: OfficialCatalog = {
  region: 'global',
  asOf: '2026-12-18',
  source: 'test',
  servicesAsOf: '2026-12-18',
  serviceSource: 'https://learn.microsoft.com/en-us/azure/ai-services/what-are-ai-services',
  services: [
    {
      id: 'speech',
      name: 'Speech',
      state: 'available',
      url: 'https://learn.microsoft.com/en-us/azure/ai-services/speech-service/',
    },
  ],
  models: [
    text,
    sol,
    voice,
    'Microsoft-Decision-1.1',
    'gpt-6-astra',
    'future-model',
    'text-embedding-3-small',
  ].map((id) => ({ id, provider: 'test', purpose: 'test', regions: [], globalStandard: true })),
}
const feeds = { prices: async () => [], catalog: async () => catalog }
const rate: OfficialRate = {
  model: text,
  kind: 'input',
  region: 'eastus2',
  unit: '1M',
  meterId: crypto.randomUUID(),
  meter: 'input',
  effective: '2024-01-01T00:00:00Z',
  yen: 100,
  perMillion: 100,
}

test('初回に台帳と単価を順に照合してから候補を表示し、単価の正式な更新・利用許可は行わない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  initAIConfig()
  t.after(() => initAIConfig())
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const presets = createPresets(db.presets)
  await presets.init()
  await db.change('init', 0, initial)
  const before = await installDefaults(db)
  const priceJob = (state: Session) => state.assignments.find((j) => j.presetId === 'prices')!
  const order: string[] = []
  const sources = {
    catalog: async () => {
      order.push('catalog')
      return catalog
    },
    prices: async () => {
      order.push('prices')
      assert.equal(currentCatalog().models.length, 0)
      return [rate]
    },
  }
  await assert.rejects(retrySetupRates(db, 'early', before.seq, t.signal, sources))
  const result = await initialDiscovery(db, sources)('discover', t.signal)
  assert.deepEqual(order, ['catalog', 'prices'])
  assert.deepEqual(result.state.setupRates?.data, [rate])
  assert.ok(Date.parse(result.state.setupRates!.asOf) > 0)
  assert.equal(result.state.setupRatesIssue, undefined)
  assert.deepEqual(result.state.modelGrants, [])
  assert.deepEqual(priceJob(result.state), priceJob(before.state))
  assert.deepEqual(
    (await db.presets.read()).feeds.map((f) => f.id),
    ['catalog'],
  )
  await presets.init()
  const restored = await installDefaults(db)
  assert.deepEqual(restored.state.setupRates, result.state.setupRates)
  assert.deepEqual(currentRates(), [])
  assert.ok(currentCatalog().models.length)
  await assert.rejects(retrySetupRates(db, 'again', restored.seq, t.signal, sources))
  assert.deepEqual(order, ['catalog', 'prices'])
})

test('公開単価に失敗しても台帳は利用でき、未完了の初期設定で単価だけを再取得できる', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  initAIConfig()
  t.after(() => initAIConfig())
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await createPresets(db.presets).init()
  await db.change('init', 0, initial)
  await installDefaults(db)
  const first = await initialDiscovery(db, {
    ...feeds,
    prices: async () => {
      throw Error('内部の応答')
    },
  })('discover', t.signal)
  assert.ok(currentCatalog().models.length)
  assert.equal(first.state.catalogIssue, undefined)
  assert.equal(first.state.setupRates, undefined)
  assert.match(first.state.setupRatesIssue!, /公開単価/)
  assert.doesNotMatch(JSON.stringify(first), /内部の応答/)
  const sources = {
    catalog: t.mock.fn(async () => catalog),
    prices: t.mock.fn(async () => [rate]),
  }
  await assert.rejects(retrySetupRates(db, 'old', first.seq - 1, t.signal, sources))
  await assert.rejects(retrySetupRates(db, 'abort', first.seq, AbortSignal.abort(), sources))
  assert.equal(sources.prices.mock.callCount(), 0)
  const invalid = await retrySetupRates(db, 'invalid', first.seq, t.signal, feeds)
  assert.equal(invalid.state.setupRates, undefined)
  assert.ok(invalid.state.setupRatesIssue)
  const recovered = await retrySetupRates(db, 'retry', invalid.seq, t.signal, sources)
  assert.equal(sources.prices.mock.callCount(), 1)
  assert.equal(sources.catalog.mock.callCount(), 0)
  assert.deepEqual(recovered.state.setupRates?.data, [rate])
  assert.equal(recovered.state.setupRatesIssue, undefined)
  assert.deepEqual(recovered.state.assignments, first.state.assignments)
  assert.deepEqual(currentRates(), [])
  assert.deepEqual(
    (await db.presets.read()).feeds.map((f) => f.id),
    ['catalog'],
  )
})

function individualRoute(deployment: string) {
  const endpoint = 'https://example-test.openai.azure.com'
  return { endpoint, deployment, auth: 'key' as const }
}

test('台帳外のテキスト接続を明示選択して運用を開始し、利用許可が切れても別の配備に切り替えない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', VIVANT_MODEL_KEY_TEST: 'offline-test-key' })
  t.mock.method(globalThis, 'fetch', async () => assert.fail('外部通信は不要です'))
  initAIConfig()
  t.after(() => initAIConfig())
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await createPresets(db.presets).init()
  await db.change('init', 0, initial)
  await installDefaults(db)
  let result = await initialDiscovery(db, feeds)('discover', t.signal)
  const custom = 'Example/Writer'
  const alternate = 'Example/Editor'
  const image = 'Example/Image'
  async function register(
    target: string,
    deployment: string,
    operation: 'register' | 'update' = 'register',
  ) {
    result = await savePlugin(
      db,
      {
        action: 'modelPlugin',
        target,
        operation,
        connection: {
          api: target === image ? 'image' : 'text',
          ...individualRoute(deployment),
          keyEnv: 'VIVANT_MODEL_KEY_TEST',
        },
      },
      crypto.randomUUID(),
      result.seq,
    )
  }
  async function permit(target: string, operation: 'enable' | 'disable') {
    result = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation },
      crypto.randomUUID(),
      result.seq,
    )
  }
  async function choose(text: string) {
    result = await saveSetup(
      db,
      { action: 'setup', operation: 'conversation', text },
      crypto.randomUUID(),
      result.seq,
      false,
    )
  }
  async function select() {
    result = await saveSetup(
      db,
      {
        action: 'setup',
        operation: 'select',
        execution: custom,
        board: custom,
      },
      crypto.randomUUID(),
      result.seq,
      false,
    )
  }
  await register(custom, 'writer')
  await assert.rejects(choose(custom))
  await permit(custom, 'enable')
  await register(image, 'image')
  await permit(image, 'enable')
  await assert.rejects(choose(image))
  assert.equal(textEndpoint(), undefined)
  assert.equal(organizationAccess().model, undefined)
  await choose(custom)
  assert.equal(setupOptions().text, custom)
  assert.equal((await aiCredential('text')).model, 'writer')
  assert.ok(result.state.assignments.every((job) => job.model === 'vivant-text'))
  await select()
  await choose(custom)
  assert.equal(result.state.setup?.execution, custom)
  await permit(custom, 'disable')
  assert.equal(result.state.setup?.conversation?.model, custom)
  assert.equal(result.state.setup?.execution, undefined)
  await register(custom, 'writer-next', 'update')
  await permit(custom, 'enable')
  assert.equal(textEndpoint(), undefined)
  await assert.rejects(aiCredential('text'))
  await choose(custom)
  assert.equal((await aiCredential('text')).model, 'writer-next')
  await select()
  await register(alternate, 'editor')
  await permit(alternate, 'enable')
  assert.equal(setupOptions().text, custom)
  await choose(alternate)
  assert.equal(result.state.setup?.execution, undefined)
  assert.equal(result.state.setup?.board, undefined)
  await select()
  result = await db.change('charter', result.seq, (state) => ({
    state: { ...state!, narrative: fixtureNarrative },
    event: { action: 'narrative', actor: 'test', target: 'platform', label: '企業の原則' },
  }))
  result = await saveSetup(
    db,
    { action: 'setup', operation: 'start' },
    crypto.randomUUID(),
    result.seq,
    true,
  )
  assert.ok(result.state.assignments.every(authorized))
  await assert.rejects(choose(custom))
  initAIConfig()
  result = await installDefaults(db)
  assert.equal((await aiCredential('text')).model, 'editor')
  assert.ok(presetReady())
  await register(text, 'luna')
  await permit(text, 'enable')
  await permit(alternate, 'disable')
  assert.equal(textEndpoint(), undefined)
  assert.equal(setupOptions().text, alternate)
  await assert.rejects(aiCredential('text'))
  assert.equal(presetReady(), false)
})

test('初回は公式表から候補だけを取得、許可するまで全経路が閉じている。無効化と廃止が実行時にも反映される', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  t.after(() => {
    initAIConfig()
    acceptInventory(undefined)
  })
  initAIConfig()
  bind()
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await createPresets(db.presets).init()
  await db.change('init', 0, initial)
  const created = await installDefaults(db)
  assert.equal(created.state.assignments.length, 6)
  assert.ok(created.state.assignments.every((j) => j.approved && !!j.presetApproval && !j.board))
  assert.deepEqual(created.state.modelGrants, [])
  assert.equal(currentCatalog().models.length, 0)
  assert.deepEqual(modelCatalog(), [])
  assert.deepEqual(modelPlugins(created.state.modelGrants!), [])
  assert.equal(voiceConfigured(), false)
  assert.equal(decisionEndpoint(), undefined)
  assert.equal(textEndpoint(), undefined)
  assert.equal(speechConfigured(), false)
  assert.equal(boardRoute(), undefined)
  await assert.rejects(aiCredential('text'))
  const failed = await initialDiscovery(db, {
    ...feeds,
    catalog: async () => {
      throw Error('failure')
    },
  })('failed', t.signal)
  assert.ok(failed.state.catalogIssue)
  assert.equal((await db.presets.read()).feeds.length, 0)
  const run = initialDiscovery(db, feeds)
  let result = await run('discover', t.signal, failed.seq)
  assert.equal(result.state.catalogIssue, undefined)
  assert.equal(result.events[0].action, 'catalogDiscovery')
  assert.ok(result.state.assignments.find((j) => j.presetId === 'catalog')?.presetBootstrapAt)
  assert.deepEqual(
    (await db.presets.read()).feeds.map((f) => f.id),
    ['catalog'],
  )
  await assert.rejects(run('again', t.signal))
  const candidates = () => modelPlugins(result.state.modelGrants!)
  assert.deepEqual(
    candidates()
      .filter((p) => p.service)
      .map((p) => p.id)
      .sort(),
    ['speech:stt', 'speech:tts'],
  )
  assert.ok(
    candidates()
      .filter((p) => p.service)
      .every((p) => p.status === 'candidate'),
  )
  assert.equal(setupOptions().text, text)
  assert.equal(setupOptions().voice, voice)
  assert.equal(setupOptions().automatic, false)
  assert.ok(setupOptions().boardCandidates.includes(sol))
  assert.equal(candidates().find((x) => x.id === 'gpt-6-astra')?.reasoningProfile, 'deep')
  assert.equal(candidates().find((x) => x.id === voice)?.reasoningProfile, undefined)
  assert.equal(candidates().find((x) => x.id === text)?.status, 'candidate')
  const change = async (
    target: string,
    operation: 'register' | 'enable' | 'disable' | 'remove',
    deployment?: string,
  ) => {
    result = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation, ...(deployment && { deployment }) },
      crypto.randomUUID(),
      result.seq,
    )
  }
  await assert.rejects(change(text, 'enable', text))
  await assert.rejects(change(text, 'register', 'https://another.invalid'))
  await assert.rejects(change('not-in-catalog', 'register'))
  await assert.rejects(change('future-model', 'register'))
  await change('gpt-6-astra', 'register')
  await assert.rejects(change('gpt-6-astra', 'enable', 'gpt-6-astra'))
  await change('gpt-6-astra', 'remove')
  await change(text, 'register', text)
  assert.equal(textEndpoint(), undefined)
  await change(text, 'enable', text)
  assert.ok(organizationAccess().model)
  assert.equal((await aiCredential('text')).model, text)
  assert.ok(result.state.assignments.every((j) => j.model === 'vivant-text'))
  assert.equal(boardRoute(), undefined)
  assert.equal(decisionEndpoint(), undefined)
  assert.equal(voiceConfigured(), false)
  for (const [id, name] of [
    [sol, sol],
    [voice, voice],
    [decision, 'decision-1-1'],
    ['speech:tts', 'speech:tts'],
  ]) {
    await change(id, 'register', name)
    await change(id, 'enable', name)
  }
  assert.ok(boardRoute())
  assert.ok(decisionEndpoint())
  assert.equal(setupOptions().automatic, true)
  assert.ok(voiceConfigured())
  assert.ok(speechConfigured('tts'))
  assert.ok(!speechConfigured('stt'))
  assert.equal(modelCatalog().filter((m) => m.status === 'ready').length, 3)
  const saved = await apply(
    db,
    {
      action: 'narrative',
      version: 0,
      research: {
        url: 'https://company.demo.com/',
        scope: '企業単体',
        profile: [{ label: '事業形態', value: '法人', confidence: 'high', evidence: '確認済み' }],
        strategy: [
          {
            name: '中期計画',
            url: 'https://company.demo.com/plan.pdf',
            quote: '製品開発に注力します。',
            text: '製品開発に注力',
            page: 3,
          },
        ],
      },
      sources: [
        {
          name: '中期計画',
          url: 'https://company.demo.com/plan.pdf',
          kind: 'pdf',
          quotes: { values: '信頼を大切に' },
          pages: { values: 2 },
        },
      ],
      fields: {
        mission: '点検',
        vision: '安全',
        values: '信頼',
        story: '事業開始',
        priorities: '品質',
        boundaries: '公開禁止',
      },
    },
    crypto.randomUUID(),
    result.seq,
    true,
  )
  const start = { action: 'setup', operation: 'start' } as const
  const select = { action: 'setup', operation: 'select', execution: sol, board: sol } as const
  await assert.rejects(
    saveSetup(
      db,
      { action: 'setup', operation: 'conversation', text },
      crypto.randomUUID(),
      saved.seq,
      false,
    ),
  )
  assert.deepEqual(saved.state.setup, {})
  const registered = (await db.read())!.state.narrative!
  assert.equal(registered.research?.reviewedAt, registered.at)
  assert.equal(registered.research?.scope, '企業単体')
  assert.equal(registered.research?.strategy[0].page, 3)
  assert.equal(registered.sources?.[0].pages?.values, 2)
  assert.equal(setupOptions().researchModel, undefined)
  assert.ok(saved.state.assignments.every((j) => !authorized(j)))
  await assert.rejects(
    apply(
      db,
      { action: 'run', target: saved.state.assignments[0].id, text: '' },
      crypto.randomUUID(),
      saved.seq,
      true,
    ),
    /初期設定/,
  )
  await assert.rejects(saveSetup(db, start, crypto.randomUUID(), saved.seq, true))
  await assert.rejects(
    saveSetup(db, { ...select, execution: decision }, crypto.randomUUID(), saved.seq, false),
  )
  await assert.rejects(saveSetup(db, { ...select, board: text }, crypto.randomUUID(), saved.seq, false))
  result = await saveSetup(db, select, crypto.randomUUID(), saved.seq, false)
  assert.equal(setupOptions().researchModel?.id, sol)
  assert.equal(setupOptions().researchModel?.effort, 'high')
  assert.equal(presetReady(), false)
  assert.ok(result.state.assignments.every((j) => !authorized(j)))
  await assert.rejects(saveSetup(db, start, crypto.randomUUID(), result.seq, false))
  result = await installDefaults(db)
  assert.equal(result.state.setup?.execution, sol)
  assert.ok(setupOptions().board.includes(sol))
  result = await saveSetup(db, start, crypto.randomUUID(), result.seq, true)
  assert.ok(result.state.assignments.every(authorized))
  assert.equal(presetModel()?.model, sol)
  assert.ok(result.state.setup?.completedAt)
  await assert.rejects(retrySetupRates(db, 'after-setup', result.seq, t.signal, feeds))
  assert.ok(result.state.assignments.every((j) => !j.board && !j.boardQueue && !j.executionPlan))
  await assert.rejects(saveSetup(db, start, crypto.randomUUID(), result.seq, true))

  await change(voice, 'disable')
  assert.equal(voiceConfigured(), false)
  await assert.rejects(aiCredential('voice'))
  result = await installDefaults(db)
  assert.ok(boardRoute())
  assert.equal(voiceConfigured(), false)
  assert.equal(candidates().find((x) => x.id === voice)?.status, 'registered')
  await change(voice, 'remove')
  await change(decision, 'disable')
  assert.equal(decisionEndpoint(), undefined)
  assert.equal(setupOptions().automatic, false)
  assert.equal((await executionCredential(presetModel()!, t.signal)).model, sol)
  await change(sol, 'disable')
  assert.equal(setupOptions().researchModel, undefined)
  assert.equal(presetReady(), false)
  assert.throws(() => presetModel())
  assert.ok(result.state.assignments.every((j) => !authorized(j)))
  await change(sol, 'enable', sol)
  assert.equal(presetReady(), true)
  await change(text, 'disable')
  assert.equal(textEndpoint(), undefined)
  await change(text, 'enable', text)
  bind('different-resource')
  applyGrants(result.state.modelGrants!)
  assert.equal(textEndpoint(), undefined)
  bind()
  applyGrants(result.state.modelGrants!)
  assert.ok(textEndpoint())
  publishCatalog({ ...catalog, models: catalog.models.map((m) => ({ ...m, retirement: '2000-01-01' })) })
  assert.equal(textEndpoint(), undefined)
  await assert.rejects(change(voice, 'register', voice))
})

test('導入済み接続だけを一度移行。再起動しても解除した許可は復活しない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  t.after(() => initAIConfig())
  initAIConfig()
  bind()
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  publishCatalog(catalog)
  await db.change('legacy', 0, () => {
    const start = initial()
    ensurePresetAssignments(start.state)
    for (const job of start.state.assignments) {
      delete job.presetApproval
      job.approved = false
      delete job.nextReviewAt
    }
    return start
  })
  await db.presets.availability([{ model: text, available: true, reason: '既存接続' }])
  const migrated = await installDefaults(db)
  assert.equal(migrated.state.setup, undefined)
  assert.equal(migrated.state.modelGrants?.length, 1)
  assert.equal(voiceConfigured(), false)
  assert.ok(migrated.state.modelGrants?.length)
  assert.ok(textEndpoint())
  await savePlugin(
    db,
    { action: 'modelPlugin', operation: 'disable', target: text },
    crypto.randomUUID(),
    migrated.seq,
  )
  await installDefaults(db)
  assert.equal(textEndpoint(), undefined)
})

import { pluginVault } from './pluginSecrets.ts'
import { billingModel, registerKeyStore } from './pluginBindings.ts'
import {
  advisorCredential,
  assetCredential,
  decisionCredential,
  executionCredential,
  speechCredential,
} from './ai-config.ts'
import type { PluginCommand } from './modelPlugins.ts'

test('管理プロファイルなしで各社の配備を選ぶ。個別の利用許可・鍵・配備名と公式台帳を分離する', async (t) => {
  const key = 'local-only-credential-for-automated-checks'
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '',
    VIVANT_DATA: 'memory://',
    VIVANT_MODEL_KEY_TEST: key,
  })
  initAIConfig()
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  t.after(() => {
    initAIConfig()
    registerKeyStore(undefined)
    acceptInventory(undefined)
  })
  registerKeyStore(await pluginVault(), db.readPluginKey)
  const presets = createPresets(db.presets)
  await presets.init()
  await db.change('init', 0, initial)
  await installDefaults(db)
  let record = await initialDiscovery(db, feeds)('collect', t.signal)
  const initialCatalog = structuredClone(currentCatalog())
  const change = async (
    target: string,
    operation: PluginCommand['operation'],
    extra: Partial<PluginCommand> = {},
  ) => {
    record = await savePlugin(
      db,
      { action: 'modelPlugin', target, operation, ...extra },
      crypto.randomUUID(),
      record.seq,
    )
    assert.ok(!JSON.stringify(record).includes(key))
  }
  const connection = individualRoute('my-luna')
  const { endpoint } = connection
  await assert.rejects(
    change(text, 'register', {
      connection: { ...connection, endpoint: 'https://example.org' },
      apiKey: key,
    }),
  )
  await assert.rejects(change(text, 'register', { connection, apiKey: 'short' }))
  assert.equal(await db.readPluginKey(text), undefined)
  await change(text, 'register', { connection, apiKey: key })
  const token = await db.readPluginKey(text)
  const originalSeq = record.seq
  await db.recordModelCheck(text, true, originalSeq)
  assert.equal((await db.modelChecks()).get(text)?.ok, true)
  assert.equal((await db.read())?.seq, originalSeq)
  assert.ok(token && !token.includes(key) && !JSON.stringify(record).includes(token))
  await assert.rejects(aiCredential('text'))
  await assert.rejects(change(text, 'enable', { deployment: 'wrong' }))
  await change(text, 'enable')
  await assert.rejects(change(text, 'update', { connection, apiKey: key }))
  const res = await aiCredential('text')
  assert.equal(res.model, connection.deployment)
  assert.equal(res.headers['api-key'], key)
  assert.equal(res.url, endpoint + '/openai/v1/responses')
  assert.equal(billingModel(res.headers, res.model), text)
  assert.ok(record.state.assignments.every((a) => a.model === 'vivant-text'))
  const embed = 'text-embedding-3-small'
  for (const [id, deployment] of [
    [sol, 'my-board'],
    [voice, 'my-live'],
    [decision, 'my-decision'],
    [embed, 'my-vector'],
    ['speech:tts', ''],
  ]) {
    await change(id, 'register', {
      connection: { ...connection, deployment, keyEnv: 'VIVANT_MODEL_KEY_TEST' },
    })
    await change(id, 'enable')
  }
  assert.ok(boardRoute())
  assert.ok(organizationAccess().voice)
  assert.equal((await advisorCredential('sol')).model, 'my-board')
  assert.equal((await aiCredential('voice')).headers.Authorization, 'Bearer ' + key)
  assert.equal((await decisionCredential(t.signal)).model, 'my-decision')
  assert.equal((await assetCredential(embed, 'embedding', t.signal)).model, 'my-vector')
  assert.equal((await speechCredential('tts', t.signal)).headers['Ocp-Apim-Subscription-Key'], key)
  assert.equal(
    (
      await executionCredential(
        { model: sol, name: 'GPT-6.1 Sol', effort: 'high', reason: 'test' },
        t.signal,
      )
    ).model,
    'my-board',
  )
  assert.deepEqual(initialCatalog, currentCatalog())
  acceptInventory([])
  initAIConfig()
  record = await installDefaults(db)
  assert.equal((await aiCredential('text')).model, 'my-luna')
  const snapshot = await presets.dashboard(record.state)
  const status = snapshot.availability.find((m) => m.model === text)
  assert.ok(status?.available && !status.checkedAt)
  assert.deepEqual(snapshot.officialCatalog, initialCatalog)
  await change(text, 'disable')
  await assert.rejects(aiCredential('text'))
  await change(text, 'update', { connection: { ...connection, auth: 'entra' } })
  assert.equal((await db.modelChecks()).has(text), false)
  await db.recordModelCheck(text, true, originalSeq)
  assert.equal((await db.modelChecks()).has(text), false)
  await db.recordModelCheck(text, false, record.seq)
  assert.equal((await db.modelChecks()).get(text)?.ok, false)
  assert.equal(await db.readPluginKey(text), undefined)
  await change(text, 'enable')
  assert.ok(textEndpoint())
  await change(text, 'disable')
  await change(text, 'update', { connection, apiKey: key })
  assert.ok(await db.readPluginKey(text))
  await change(text, 'remove')
  assert.equal(await db.readPluginKey(text), undefined)
  assert.equal((await db.modelChecks()).has(text), false)
  assert.deepEqual(currentCatalog(), initialCatalog)
})

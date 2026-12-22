import assert from 'node:assert/strict'
import test from 'node:test'
import { inferModelApi, validModelId } from './modelApi.ts'
import { checkModelConnection } from './modelConnectionCheck.ts'
import { plugins, nextGrants } from './modelPlugins.ts'
import { routeHash, setBindings, customRoute, verifiedConnection } from './pluginBindings.ts'
import { modelEndpoint, pluginRoute, requestURL } from './pluginRoute.ts'
import { publishCatalog, currentCatalog } from './modelRegistry.ts'
import type { ModelRoute, OfficialCatalog } from './schema.ts'

const endpoint = 'https://gateway.example.org'
const gateway = endpoint + '/team'
const target = 'provider/new-model'
const command = { action: 'modelPlugin', target } as const
const connection: ModelRoute = {
  endpoint,
  deployment: 'new-deployment',
  gateway: true,
  auth: 'key',
  keyEnv: 'VIVANT_APIM_KEY_TEST',
}
const catalog: OfficialCatalog = {
  source: 'synthetic',
  asOf: '2026-01-01',
  region: 'global',
  models: [
    {
      id: 'gpt-image-2.6-sunburst',
      regions: ['eastus'],
      provider: 'test',
      purpose: 'test',
      globalStandard: false,
      offerings: [{ type: 'Data Zone Standard', version: '1', regions: ['eastus'] }],
    },
    { id: 'from-provider', regions: [], provider: 'test', purpose: 'test', interfaces: ['Embeddings API'] },
    { id: 'other', regions: [], provider: 'test', purpose: 'test' },
  ],
}

test('提供形態や台帳のAPI欄の有無で接続設定を制限しない', () => {
  const rows = plugins({}, [], catalog)
  assert.deepEqual(
    rows.map((p) => p.suggestedApi),
    ['image', 'embedding', undefined],
  )
  assert.ok(rows.every((p) => p.configurable && p.apim && !p.reason && p.status === 'candidate'))
  assert.equal(inferModelApi('gpt-7-test', ['Images API', 'Responses API']), undefined)
  assert.equal(inferModelApi('gpt-7-test', ['Chat Completions API']), undefined)
  assert.equal(inferModelApi('gpt-7-test'), 'text')
  assert.equal(inferModelApi('gpt-7-realtime'), undefined)
  assert.equal(inferModelApi('gpt-image-2.6-sunburst', ['Responses API']), 'text')
})

test('APIのURLは既知の経路だけを分解し、任意のパスやクエリを実行に使わない', () => {
  for (const api of ['text', 'image', 'embedding', 'voice', 'decision'] as const) {
    const url = requestURL(gateway, api, true)!
    const result = modelEndpoint(url, true)
    assert.equal(result.api, api)
    assert.equal(requestURL(result.endpoint, api, true), url)
  }
  for (const suffix of ['?key=bad', '/../responses', '%20', '#token']) {
    assert.equal(modelEndpoint(gateway + '/models/openai/v1/responses' + suffix, true).api, undefined)
  }
  assert.throws(() => pluginRoute({ ...connection, api: 'image' }, 'text'))
  assert.throws(() => pluginRoute({ ...connection, api: 'read' as never }, 'read'))
})

test('台帳外の接続を無効で保存し、API指定、利用許可、変更の順に確認する', (t) => {
  t.mock.property(process, 'env', {
    VIVANT_MODEL_GATEWAY_ORIGIN: endpoint,
    VIVANT_APIM_KEY_TEST: 'fake-subscription-key',
  })
  const before = currentCatalog()
  publishCatalog(catalog)
  try {
    const create = { ...command, operation: 'register', connection } as const
    for (const id of [
      '',
      '../unsafe',
      'https://bad.test',
      'azure:language',
      'speech:new',
      'vivant-text',
      '__proto__',
      'constructor',
      'x'.repeat(161),
    ]) {
      assert.equal(validModelId(id), false)
      assert.equal(nextGrants({}, [], { ...create, target: id }), undefined)
    }
    assert.ok(validModelId(target))
    const pending = nextGrants({}, [], create)!
    assert.equal(pending[0].enabled, false)
    assert.equal(plugins({}, pending).find((p) => p.id === target)?.operation, undefined)
    const enable = { ...command, operation: 'enable' } as const
    assert.equal(nextGrants({}, pending, enable), undefined)
    assert.equal(nextGrants({}, pending, { ...create, target: 'Provider/New-Model' }), undefined)
    const approved = { ...connection, api: 'image' } as const
    const updated = nextGrants({}, pending, { ...create, connection: approved, operation: 'update' })!
    const enabled = nextGrants({}, updated, enable)!
    assert.ok(enabled[0].enabled)
    const restore = setBindings(enabled)
    try {
      assert.equal(customRoute(target)?.api, 'image')
      assert.notEqual(routeHash(target, approved), routeHash(target, { ...approved, api: 'text' }))
      const undo = setBindings([{ ...enabled[0], connection: { ...approved, api: 'text' } }])
      assert.equal(customRoute(target), undefined)
      undo()
      assert.equal(nextGrants({}, enabled, { ...create, operation: 'update' }), undefined)
    } finally {
      restore()
    }
    assert.ok(verifiedConnection('gpt-6-luna', connection))
    const fromCatalog = nextGrants({}, [], { ...create, target: 'from-provider' })!
    assert.equal(fromCatalog[0].connection?.api, 'embedding')
    const ambiguous = 'gpt-7-multi'
    publishCatalog({
      ...catalog,
      models: [{ ...catalog.models[1], id: ambiguous, interfaces: ['Responses API', 'Images API'] }],
    })
    const undecided = nextGrants({}, [], { ...create, target: ambiguous })!
    assert.equal(undecided[0].connection?.api, null)
    publishCatalog({ ...catalog, models: [] })
    assert.equal(plugins({}, fromCatalog)[0].operation, 'embedding')
    assert.equal(nextGrants({}, undecided, { ...enable, target: ambiguous }), undefined)
  } finally {
    publishCatalog(before)
  }
})

test('台帳外のゲートウェイで指定されたAPIだけを確認し、設定や権限を追加しない', async (t) => {
  t.mock.property(process, 'env', {
    VIVANT_MODEL_GATEWAY_ORIGIN: endpoint,
    VIVANT_APIM_KEY_TEST: 'fake-subscription-key',
  })
  const route: ModelRoute = { ...connection, api: 'text' }
  let sent = 0
  const send: typeof fetch = async (url, init) => {
    sent++
    assert.equal(url, route.endpoint + '/models/openai/v1/responses')
    assert.equal(JSON.parse(String(init?.body)).model, connection.deployment)
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
    })
  }
  assert.equal((await checkModelConnection({ target, connection: route }, [], t.signal, send)).ok, true)
  for (const patch of [{ api: undefined }, { endpoint: gateway }, { api: 'read' as never }])
    assert.equal(
      (await checkModelConnection({ target, connection: { ...route, ...patch } }, [], t.signal, send)).ok,
      false,
    )
  assert.equal(sent, 1)
  assert.equal(customRoute(target), undefined)
  for (const api of ['voice', 'decision'] as const) {
    const saved = nextGrants({}, [], {
      ...command,
      operation: 'register',
      connection: { ...route, api },
    })!
    assert.equal(saved[0].connection?.deployment, connection.deployment)
    assert.equal(verifiedConnection(target, saved[0].connection!)?.api, api)
  }
})

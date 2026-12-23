import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { initAIConfig } from './ai-config.ts'
import { runAzureService } from './azureServiceCall.ts'
import { interactiveServices, type InteractiveService } from './azureServices.ts'
import { checkModelConnection } from './modelConnectionCheck.ts'
import { nextGrants, plugins, type PluginCommand } from './modelPlugins.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { connectionDigest, setBindings } from './pluginBindings.ts'
import type { ModelGrant, ModelRoute } from './schema.ts'
import { recordCharges } from './usage.ts'

const subdomain = 'test-' + crypto.randomUUID()
const endpoint = `https://${subdomain}.cognitiveservices.azure.com`
const keyEnv = 'VIVANT_MODEL_KEY_TEST'
const key = crypto.randomUUID()
const token = crypto.randomUUID()
const direct: ModelRoute = { endpoint, deployment: '', auth: 'key', keyEnv }
const reader: ModelRoute = { endpoint, deployment: '', auth: 'entra' }
const projectId = crypto.randomUUID()
const project = { projectId, publishedName: 'Line 1', prediction: 'classify' } as const
const search = {
  ...direct,
  endpoint: 'https://sample.search.windows.net',
  serviceOptions: { knowledgeBase: 'manuals' },
}
const png = {
  mime: 'image/png',
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR4nO3MQREAAAwCIPuX1hD77SAA6VEEAoFAIBAIBAKBQCAQfA8Gpwvw4pr3blgAAAAASUVORK5CYII=',
}
const job = crypto.randomUUID()
const resultPath = '/contentunderstanding/analyzerResults/' + job
const input = { text: 'こんにちは', to: 'en' }
const translation = () => Response.json([{ translations: [{ to: 'en', text: 'Hello' }] }])

function fixture(t: TestContext) {
  const original = currentCatalog()
  const restore = setBindings([])
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    [keyEnv]: key,
    VIVANT_READER_SUBDOMAIN: subdomain,
    VIVANT_READER_CLIENT_ID: crypto.randomUUID(),
    VIVANT_READER_TENANT_ID: crypto.randomUUID(),
    VIVANT_READER_CLIENT_SECRET: crypto.randomUUID(),
    AZURE_CLIENT_ID: crypto.randomUUID(),
    AZURE_TENANT_ID: crypto.randomUUID(),
    AZURE_CLIENT_SECRET: crypto.randomUUID(),
  })
  const scopes: string[] = []
  const login: typeof fetch = async (url, init) => {
    assert.equal(new URL(String(url)).origin, 'https://login.microsoftonline.com')
    assert.ok(init?.body instanceof URLSearchParams)
    scopes.push(init.body.get('scope')!)
    return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 3600 })
  }
  t.mock.method(globalThis, 'fetch', login)
  t.mock.method(timers, 'setTimeout', async () => {})
  initAIConfig()
  publishCatalog({
    asOf: '2026-12-01',
    source: 'test',
    region: 'global',
    models: [],
    services: Object.values(interactiveServices).map(({ service }) => ({
      id: service,
      name: service,
      state: 'available',
      url: 'https://learn.microsoft.com/en-us/azure/ai-services/',
    })),
  })
  const charges: string[] = []
  recordCharges(async ({ model }) => {
    charges.push(model)
  })
  t.after(() => {
    recordCharges()
    publishCatalog(original)
    restore()
  })
  return { scopes, charges }
}

function change(
  target: string,
  operation: PluginCommand['operation'],
  grants: ModelGrant[],
  connection?: ModelRoute,
) {
  const next = nextGrants({}, grants, { action: 'modelPlugin', target, operation, connection })
  assert.ok(next, target + ' ' + operation)
  setBindings(next)
  return next
}

type Example = {
  route: ModelRoute
  input: Parameters<typeof runAzureService>[0]['input']
  path: string
  header?: string
  reply: () => Response
  expected?: RegExp
}

const examples: Record<InteractiveService, Example> = {
  translator: {
    route: { ...direct, serviceOptions: { region: 'japaneast' } },
    input,
    path: '/translator/text/v3.0/translate',
    reply: translation,
    expected: /Hello/,
  },
  contentSafety: {
    route: direct,
    input: { text: '安全な例文' },
    path: '/contentsafety/text:analyze',
    reply: () =>
      Response.json({
        categoriesAnalysis: ['Hate', 'SelfHarm', 'Sexual', 'Violence'].map((category) => ({
          category,
          severity: 0,
        })),
      }),
    expected: /安全/,
  },
  foundryIQ: {
    route: search,
    input: { text: '手順' },
    path: "/knowledgebases('manuals')/retrieve",
    header: 'api-key',
    reply: () => Response.json({ response: [] }),
    expected: /該当する資料はありません/,
  },
  vision: {
    route: direct,
    input: png,
    path: '/computervision/imageanalysis:analyze',
    reply: () => Response.json({ tagsResult: { values: [{ name: 'cat', confidence: 0.8 }] } }),
    expected: /cat/,
  },
  customVision: {
    route: { ...direct, serviceOptions: project },
    input: png,
    header: 'Prediction-Key',
    path: '/customvision/v3.0/Prediction/' + projectId + '/classify/iterations/Line%201/image/nostore',
    reply: () => Response.json({ predictions: [{ tagName: 'vehicle', probability: 0.85 }] }),
    expected: /vehicle/,
  },
  contentUnderstanding: {
    route: direct,
    input: png,
    path: '/contentunderstanding/analyzers/prebuilt-layout:analyzeBinary',
    reply: () => new Response(null, { status: 202, headers: { 'Operation-Location': resultPath } }),
    expected: /抽出結果/,
  },
  immersiveReader: {
    route: reader,
    input: {},
    path: '/immersivereader/webapp/v1.0/reader',
    reply: () => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
  },
}

for (const op of Object.keys(examples) as InteractiveService[]) {
  const { id: target } = interactiveServices[op]
  test(target + ' の登録・接続確認・利用許可・実行・無効化', async (t) => {
    const { scopes, charges } = fixture(t)
    const { route, input, path, header, reply, expected } = examples[op]
    const item = plugins({}, []).find((p) => p.id === target)!
    assert.ok(item.configurable && !item.reason)
    assert.equal(item.operation, op)
    const saved = change(target, 'register', [], route)
    assert.equal(saved[0].enabled, false)
    const calls: string[] = []
    const send: typeof fetch = async (url, init) => {
      const dest = new URL(String(url))
      calls.push(dest.pathname)
      assert.equal(
        dest.origin,
        op === 'contentUnderstanding' ? `https://${subdomain}.services.ai.azure.com` : route.endpoint,
      )
      assert.equal(init?.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      const headers = new Headers(init.headers)
      if (op === 'immersiveReader') {
        assert.equal(init.method, 'GET')
        assert.ok(!headers.has('Authorization'))
        return reply()
      }
      assert.equal(headers.get(header ?? 'Ocp-Apim-Subscription-Key'), key)
      if (op === 'translator') assert.equal(headers.get('Ocp-Apim-Subscription-Region'), 'japaneast')
      if (init.method === 'GET') {
        return Response.json({
          id: job,
          status: 'Succeeded',
          result: {
            analyzerId: 'prebuilt-layout',
            apiVersion: dest.searchParams.get('api-version'),
            contents: [{ markdown: '抽出結果' }],
          },
        })
      }
      assert.equal(init.method, 'POST')
      return reply()
    }
    const check = await checkModelConnection({ target }, saved, t.signal, send)
    assert.ok(check.ok, check.message)
    assert.deepEqual(calls.splice(0), [path])
    assert.equal(connectionDigest(target), undefined)
    assert.deepEqual(charges, [])
    const enabled = change(target, 'enable', saved)
    const call = { target, binding: enabled[0].binding!, input }
    const answer = await runAzureService(call, enabled, t.signal, send)
    if (expected) {
      assert.ok(answer.ok && 'result' in answer && typeof answer.result === 'string')
      assert.match(answer.result, expected)
      assert.deepEqual(calls, op === 'contentUnderstanding' ? [path, resultPath] : [path])
      assert.deepEqual(charges, [target])
      assert.deepEqual(scopes, [])
    } else {
      assert.deepEqual(answer, { ok: true, session: { subdomain, token } })
      const withText = { ...call, input: { text: 'ブラウザーからのみ渡す文書' } }
      assert.equal((await runAzureService(withText, enabled, t.signal, send)).ok, false)
      assert.deepEqual(calls, [])
      assert.deepEqual(scopes, Array(2).fill('https://cognitiveservices.azure.com/.default'))
    }
    const count = calls.length + scopes.length
    const disabled = change(target, 'disable', enabled)
    assert.equal((await runAzureService(call, disabled, t.signal, send)).ok, false)
    assert.equal(calls.length + scopes.length, count)
    assert.equal(connectionDigest(target), undefined)
  })
}

test('解析を受け付けた後に結果取得に失敗しても、利用記録を1件残す', async (t) => {
  const { charges } = fixture(t)
  const target = interactiveServices.contentUnderstanding.id
  const enabled = change(target, 'enable', change(target, 'register', [], direct))
  const call = { target, binding: enabled[0].binding!, input: png }
  const result = await runAzureService(call, enabled, t.signal, async (_, init) =>
    init?.method === 'POST' ? examples.contentUnderstanding.reply() : new Response(null, { status: 429 }),
  )
  assert.ok(!result.ok && 'message' in result && result.message.includes('429'))
  assert.deepEqual(charges, [target])
})

test('サービス別の必須設定・認証方式・送信先を登録時に確認する', (t) => {
  fixture(t)
  const invalid: [InteractiveService, ModelRoute][] = [
    ['translator', { ...direct, serviceOptions: { region: 'Japan East' } }],
    ['vision', { ...direct, serviceOptions: { region: 'japaneast' } }],
    ['contentSafety', { ...direct, api: 'text' }],
    ['contentUnderstanding', { ...direct, endpoint: 'https://example.org' }],
    ['immersiveReader', direct],
    ['customVision', direct],
    ['customVision', { ...reader, serviceOptions: project }],
    ['customVision', { ...direct, serviceOptions: { ...project, publishedName: '../other' } }],
    ['foundryIQ', { ...search, serviceOptions: undefined }],
    ['foundryIQ', { ...search, endpoint }],
    ['foundryIQ', { ...search, serviceOptions: { knowledgeBase: 'bad/name' } }],
  ]
  for (const [op, connection] of invalid) {
    const target = interactiveServices[op].id
    assert.equal(
      nextGrants({}, [], { action: 'modelPlugin', operation: 'register', target, connection }),
      undefined,
      op,
    )
  }
})

test('同じ Search でナレッジベースを変更すると旧画面から送信できず、Entra の認証先は Search に限定される', async (t) => {
  const { scopes } = fixture(t)
  const target = interactiveServices.foundryIQ.id
  const route: ModelRoute = { ...reader, endpoint: search.endpoint, serviceOptions: search.serviceOptions }
  const first = change(target, 'enable', change(target, 'register', [], route))
  const disabled = change(target, 'disable', first)
  const updated = change(target, 'update', disabled, {
    ...route,
    serviceOptions: { knowledgeBase: 'new-base' },
  })
  const enabled = change(target, 'enable', updated)
  const call = { target, binding: first[0].binding!, input: { text: '手順' } }
  let sent = 0
  const send: typeof fetch = async (url, init) => {
    sent++
    assert.equal(new URL(String(url)).pathname, "/knowledgebases('new-base')/retrieve")
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token)
    return examples.foundryIQ.reply()
  }
  for (const grants of [first, enabled])
    assert.equal((await runAzureService(call, grants, t.signal, send)).ok, false)
  assert.equal(sent, 0)
  assert.deepEqual(scopes, [])
  assert.equal(
    (await runAzureService({ ...call, binding: enabled[0].binding! }, enabled, t.signal, send)).ok,
    true,
  )
  assert.deepEqual(scopes, ['https://search.azure.com/.default'])
  assert.equal(sent, 1)
})

test('許可なし・余分な指定・中断・廃止済みなら送信せず、実行中の許可取り消しや HTTP エラー時は本文を返さない', async (t) => {
  const { charges } = fixture(t)
  const target = interactiveServices.translator.id
  const saved = change(target, 'register', [], direct)
  const enabled = change(target, 'enable', saved)
  const call = { target, binding: enabled[0].binding!, input }
  const send = t.mock.fn(async () => translation())
  for (const invalid of [
    { ...call, target: 'azure:language' },
    { ...call, binding: '' },
    { ...call, endpoint },
    { ...call, input: { ...input, endpoint } },
  ])
    assert.equal((await runAzureService(invalid, enabled, t.signal, send)).ok, false)
  assert.equal((await runAzureService(call, saved, t.signal, send)).ok, false)
  assert.equal((await runAzureService(call, enabled, AbortSignal.abort(), send)).ok, false)
  const failed = await runAzureService(
    call,
    enabled,
    t.signal,
    async () => new Response(key, { status: 403 }),
  )
  assert.ok(!failed.ok && 'message' in failed)
  assert.match(failed.message, /HTTP 403/)
  assert.ok(!failed.message.includes(key))
  assert.deepEqual(charges, [])
  const cancelled = await runAzureService(call, enabled, t.signal, async () => {
    setBindings([])
    return translation()
  })
  assert.equal(cancelled.ok, false)
  assert.ok(!('result' in cancelled))
  assert.deepEqual(charges, [target])
  setBindings(enabled)
  const catalog = currentCatalog()
  publishCatalog({ ...catalog, services: catalog.services!.map((s) => ({ ...s, state: 'retired' })) })
  assert.equal((await runAzureService(call, enabled, t.signal, send)).ok, false)
  assert.equal(send.mock.callCount(), 0)
})

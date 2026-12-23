import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { pluginRoute, pluginCredential, type PluginRoute, type PluginOperation } from './pluginAuth.ts'
import { cognitiveResource, foundryResource, searchResource } from './azure.ts'
import { modelEndpoint, requestURL } from './pluginRoute.ts'

const endpoint = 'https://assets.services.ai.azure.com'
const direct = 'https://assets.openai.azure.com'
const speech = 'https://assets.cognitiveservices.azure.com'
const search = 'https://assets.search.windows.net'
const projectId = crypto.randomUUID()
const route: PluginRoute = { endpoint, deployment: 'Example.V1_2-dev', auth: 'entra' }
const key = 'unit-test-credential-never-sent'
const keyRoute: PluginRoute = { ...route, auth: 'key' }
const paths = {
  text: endpoint + '/openai/v1/responses',
  embedding: endpoint + '/openai/v1/embeddings',
  image: endpoint + '/openai/v1/images/generations',
  voice: direct + '/openai/v1/live/sessions',
  decision: endpoint + '/providers/microsoft/v1/systemone',
  read: speech + '/documentintelligence/documentModels/prebuilt-read:analyze?api-version=2024-11-30',
  language: speech + '/language/:analyze-text?api-version=2024-11-01',
  tts: speech + '/tts/cognitiveservices/v1',
  stt: speech + '/stt/speech/recognition/conversation/cognitiveservices/v1?language=ja-JP&format=simple',
  translator: speech + '/translator/text/v3.0/translate?api-version=3.0',
  contentUnderstanding:
    endpoint + '/contentunderstanding/analyzers/prebuilt-layout:analyzeBinary?api-version=2025-11-01',
  vision: speech + '/computervision/imageanalysis:analyze?api-version=2024-02-01&features=tags,read',
  foundryIQ: search + "/knowledgebases('user-guides')/retrieve?api-version=2026-10-01",
  contentSafety: speech + '/contentsafety/text:analyze?api-version=2024-09-01',
  customVision:
    speech +
    '/customvision/v3.0/Prediction/' +
    projectId +
    '/classify/iterations/Iteration%201/image/nostore',
  immersiveReader: speech + '/immersivereader/webapp/v1.0/reader',
} satisfies Record<PluginOperation, string>
const operations = Object.keys(paths) as PluginOperation[]
const serviceIds = {
  tts: 'speech:tts',
  stt: 'speech:stt',
  read: 'azure:document-read',
  language: 'azure:language',
  translator: 'azure:catalog:translator',
  contentUnderstanding: 'azure:catalog:content-understanding',
  vision: 'azure:catalog:vision',
  foundryIQ: 'azure:catalog:foundry-iq',
  contentSafety: 'azure:catalog:content-safety',
  customVision: 'azure:catalog:custom-vision',
  immersiveReader: 'azure:catalog:immersive-reader',
}
const isService = (op: PluginOperation): op is keyof typeof serviceIds => Object.hasOwn(serviceIds, op)
function operationRoute(op: PluginOperation): PluginRoute {
  if (!isService(op)) return route
  const service = { ...route, deployment: '' }
  if (op === 'foundryIQ')
    return { ...service, endpoint: search, serviceOptions: { knowledgeBase: 'user-guides' } }
  if (op === 'customVision')
    return {
      ...service,
      auth: 'key',
      serviceOptions: { projectId, prediction: 'classify', publishedName: 'Iteration 1' },
    }
  return service
}
function keyHeaders(op: PluginOperation) {
  if (op === 'customVision') return { 'Prediction-Key': key }
  if (op === 'voice') return { Authorization: 'Bearer ' + key }
  if (op === 'foundryIQ' || !isService(op)) return { 'api-key': key }
  return { 'Ocp-Apim-Subscription-Key': key }
}
const settings = () => ({
  VIVANT_RUNTIME: 'local-container',
  AZURE_CLIENT_ID: crypto.randomUUID(),
  AZURE_TENANT_ID: crypto.randomUUID(),
  AZURE_CLIENT_SECRET: 'test-only+unsafe&unescaped=1',
})
const token = (value: string, expires = 3600) =>
  Response.json({ access_token: value, expires_in: expires, token_type: 'Bearer' })
const denyCLI = (t: TestContext) =>
  t.mock.method(childProcess, 'execFile', () => {
    throw Error('unexpected CLI')
  })

test('公開Azureのルートを正規化し、個々の操作ごとに送信先とAPIキー用ヘッダーを固定する', async (t) => {
  const keyEnv = 'VIVANT_MODEL_KEY_ASSETS'
  t.mock.property(process, 'env', { [keyEnv]: key })
  const cli = denyCLI(t)
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected authentication')
  })
  for (const op of operations) {
    const draft = operationRoute(op)
    if (op === 'immersiveReader') {
      assert.throws(() => pluginRoute({ ...draft, auth: 'key', keyEnv }, op), /Entra ID/)
      continue
    }
    if (!isService(op)) {
      const parsed = modelEndpoint(paths[op], false)
      assert.equal(parsed.api, op)
      assert.equal(requestURL(parsed.endpoint, op), paths[op])
    }
    const checked = pluginRoute(
      {
        ...draft,
        endpoint: 'https://ASSETS.services.ai.azure.com/openai/v1/',
        ...(op === 'foundryIQ' && { endpoint: 'https://ASSETS.search.windows.net/' }),
        auth: 'key',
        keyEnv,
      },
      op,
    )
    assert.equal(checked.endpoint, draft.endpoint)
    assert.equal(checked.deployment, isService(op) ? serviceIds[op] : route.deployment)
    const expected = {
      url: paths[op],
      model: checked.deployment,
      headers: keyHeaders(op),
    }
    assert.deepEqual(await pluginCredential(checked, op), expected)
    assert.deepEqual(
      await pluginCredential({ ...checked, keyEnv: undefined }, op, undefined, key),
      expected,
    )
    assert.ok(!JSON.stringify(checked).includes(key))
  }
  assert.equal(
    (await pluginCredential({ ...keyRoute, endpoint: direct + '/' }, 'text', undefined, key)).url,
    direct + '/openai/v1/responses',
  )
  assert.equal(pluginRoute({ ...keyRoute, deployment: '', endpoint: speech }, 'tts').endpoint, speech)
  assert.equal(cli.mock.callCount() + network.mock.callCount(), 0)
})

test('地域、ナレッジベース、公開済みモデルの指定を対応する操作だけに適用する', async (t) => {
  t.mock.property(process, 'env', {})
  const translate = { ...keyRoute, deployment: '', serviceOptions: { region: 'japaneast' } }
  const translated = await pluginCredential(translate, 'translator', t.signal, key)
  assert.deepEqual(translated.headers, {
    'Ocp-Apim-Subscription-Region': 'japaneast',
    'Ocp-Apim-Subscription-Key': key,
  })
  assert.throws(() => pluginRoute(translate, 'vision'))
  const knowledge = operationRoute('foundryIQ')
  assert.throws(() => pluginRoute({ ...knowledge, endpoint: speech }, 'foundryIQ'))
  assert.throws(() => pluginRoute({ ...knowledge, serviceOptions: undefined }, 'foundryIQ'))
  const prediction = operationRoute('customVision')
  const serviceOptions = { ...prediction.serviceOptions, prediction: 'detect' as const }
  const detected = await pluginCredential({ ...prediction, serviceOptions }, 'customVision', t.signal, key)
  assert.equal(detected.url, paths.customVision.replace('/classify/', '/detect/'))
  assert.throws(() => pluginRoute({ ...prediction, auth: 'entra' }, 'customVision'), /予測キー/)
  for (const [op, overrides] of [
    ['translator', { region: 'east us' }],
    ['foundryIQ', { knowledgeBase: 'a/b' }],
    ['customVision', { ...serviceOptions, projectId: '123' }],
    ['customVision', { ...serviceOptions, publishedName: 'test?api-version=2' }],
  ] as const) {
    assert.throws(() => pluginRoute({ ...operationRoute(op), serviceOptions: overrides }, op))
  }
})

test('Immersive Reader は専用の Entra ID だけで認証し、通常の API ヘッダーにトークンを含めない', async (t) => {
  const env = {
    ...settings(),
    VIVANT_READER_SUBDOMAIN: 'assets',
    VIVANT_READER_TENANT_ID: crypto.randomUUID(),
    VIVANT_READER_CLIENT_ID: crypto.randomUUID(),
    VIVANT_READER_CLIENT_SECRET: crypto.randomUUID(),
  }
  t.mock.property(process, 'env', env)
  const cli = denyCLI(t)
  const issued = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(
      url,
      'https://login.microsoftonline.com/' + env.VIVANT_READER_TENANT_ID + '/oauth2/v2.0/token',
    )
    const form = new URLSearchParams(String(init.body))
    assert.equal(form.get('client_id'), env.VIVANT_READER_CLIENT_ID)
    return token('reader-access-token')
  })
  const auth = await pluginCredential(operationRoute('immersiveReader'), 'immersiveReader', t.signal)
  assert.deepEqual(auth, { url: paths.immersiveReader, headers: {}, model: serviceIds.immersiveReader })
  assert.equal(issued.mock.callCount(), 1)
  assert.equal(cli.mock.callCount(), 0)
})

test('資格情報の取得前に別ドメイン・ポート・URL正規化の悪用・任意の認証設定を拒否する', async (t) => {
  t.mock.property(process, 'env', { VIVANT_MODEL_KEY_ASSETS: key, AZURE_CLIENT_SECRET: key })
  const cli = denyCLI(t)
  const network = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('unexpected authentication')
  })
  for (const bad of [
    'https://unrelated.example',
    'https://assets.openai.azure.com.invalid',
    'https://xn--test.openai.azure.com',
    'https://assets.openai.azure.com@localhost',
    'https://user:pw@assets.openai.azure.com',
    'https://child.assets.openai.azure.com',
    'https://127.0.0.1',
    'http://assets.openai.azure.com',
    'https://assets.privatelink.openai.azure.com',
    'https://assets.openai.azure.com.',
    'https://%61ssets.openai.azure.com',
    'https://ａｓｓｅｔｓ.openai.azure.com',
    ...[
      ':443',
      ':8888',
      '?',
      '?q=1',
      '#',
      '/api/projects/test',
      '/old/../',
      '/%2e%2e/',
      '//',
      '/openai/v1/responses',
      '/openai/v1/%0d%0a',
      '\n',
      '\\@example.org',
    ].map((suffix) => direct + suffix),
    speech,
  ])
    await assert.rejects(pluginCredential({ ...route, endpoint: bad }, 'text'), /URL/)
  for (const deployment of ['', 'a'.repeat(65), '../a', 'a?b', 'a\r\n', '測定', 'a%20', 'speech:tts'])
    assert.throws(() => pluginRoute({ ...route, deployment }, 'text'), /配備名/)
  assert.throws(() => pluginRoute({ ...route, deployment: 'speech:stt' }, 'tts'), /配備名/)
  for (const keyEnv of [
    'AZURE_CLIENT_SECRET',
    'VIVANT_MODEL_KEY_',
    'VIVANT_APIM_TEST',
    'VIVANT_MODEL_KEY_X\n',
    'VIVANT_MODEL_KEY_' + 'A'.repeat(65),
  ])
    assert.throws(() => pluginRoute({ ...keyRoute, keyEnv }, 'text'), /参照先/)
  assert.throws(() => pluginRoute({ ...keyRoute, apiKey: key } as PluginRoute, 'text'))
  assert.throws(() => pluginRoute({ ...route, keyEnv: 'VIVANT_MODEL_KEY_ASSETS' }, 'text'))
  assert.throws(() => pluginRoute(route, 'constructor' as PluginOperation))
  await assert.rejects(
    pluginCredential({ ...keyRoute, keyEnv: 'VIVANT_MODEL_KEY_ASSETS' }, 'text', undefined, key),
  )
  await assert.rejects(pluginCredential({ ...keyRoute, keyEnv: 'VIVANT_MODEL_KEY_ABSENT' }, 'text'))
  await assert.rejects(pluginCredential(keyRoute, 'text', undefined, key + '\nHeader: no'))
  await assert.rejects(pluginCredential(route, 'text', undefined, key))
  assert.equal(cli.mock.callCount() + network.mock.callCount(), 0)
})

test('ローカルホストは対応する操作ごとに Azure CLI のリソースを指定する', async (t) => {
  t.mock.property(process, 'env', {})
  const cli = t.mock.method(
    childProcess,
    'execFile',
    (_path: string, args: string[], _opt: object, done: (error: null, output: string) => void) => {
      done(null, 'fake-access-token\n')
    },
  )
  const supported = operations.filter((op) => op !== 'customVision' && op !== 'immersiveReader')
  for (const op of supported) {
    const result = await pluginCredential(operationRoute(op), op)
    assert.deepEqual(result.headers, { Authorization: 'Bearer fake-access-token' })
    assert.equal(result.url, paths[op])
    const args = cli.mock.calls.at(-1)!.arguments[1]
    assert.deepEqual(args, [
      'account',
      'get-access-token',
      '--resource',
      ['text', 'image', 'embedding'].includes(op)
        ? foundryResource
        : op === 'foundryIQ'
          ? searchResource
          : cognitiveResource,
      '--query',
      'accessToken',
      '--output',
      'tsv',
      '--only-show-errors',
    ])
  }
  assert.equal(cli.mock.callCount(), supported.length)
})

test('ローカルコンテナはEntra固定URLへクライアント資格情報を送信し、対象・キー変更・期限でキャッシュを分ける', async (t) => {
  const env = { ...settings(), AZURE_AUTHORITY_HOST: 'https://wrong.example' }
  t.mock.property(process, 'env', env)
  const cli = denyCLI(t)
  const requests: Array<{ url: string; body: URLSearchParams; redirect?: string }> = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    requests.push({ url, body: new URLSearchParams(String(opts.body)), redirect: opts.redirect })
    return token('token-' + requests.length, requests.length > 2 ? 10 : 3600)
  })
  for (const [op, expected] of [
    ['text', 1],
    ['embedding', 1],
    ['voice', 2],
    ['decision', 2],
  ] as const)
    assert.equal((await pluginCredential(route, op)).headers.Authorization, 'Bearer token-' + expected)
  assert.equal(requests.length, 2)
  for (const [i, r] of requests.entries()) {
    assert.equal(r.url, 'https://login.microsoftonline.com/' + env.AZURE_TENANT_ID + '/oauth2/v2.0/token')
    assert.equal(r.redirect, 'error')
    assert.deepEqual(Object.fromEntries(r.body), {
      grant_type: 'client_credentials',
      client_id: env.AZURE_CLIENT_ID,
      client_secret: env.AZURE_CLIENT_SECRET,
      scope: (i ? cognitiveResource : foundryResource) + '/.default',
    })
  }
  env.AZURE_CLIENT_SECRET = 'rotated'
  assert.equal((await pluginCredential(route, 'text')).headers.Authorization, 'Bearer token-3')
  assert.equal((await pluginCredential(route, 'text')).headers.Authorization, 'Bearer token-4')
  assert.equal(cli.mock.callCount(), 0)
})

test('フェデレーションはサーバー設定のJWTだけを使用し、失敗時にシークレットやCLIへ切り替えない', async (t) => {
  const env = { ...settings(), AZURE_FEDERATED_TOKEN_FILE: '/run/tokens/azure' }
  t.mock.property(process, 'env', env)
  const cli = denyCLI(t)
  let jwt = 'test.payload.signature'
  t.mock.method(fs.promises, 'stat', async () => ({ isFile: () => true, size: jwt.length }))
  t.mock.method(fs.promises, 'readFile', async () => jwt)
  let form: URLSearchParams | undefined
  const req = t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    form = new URLSearchParams(String(opts.body))
    return token('federated-token')
  })
  assert.equal((await pluginCredential(route, 'text')).headers.Authorization, 'Bearer federated-token')
  assert.equal(form!.get('client_assertion'), jwt)
  assert.equal(form!.get('client_assertion_type'), 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
  assert.equal(form!.has('client_secret'), false)
  jwt = 'malformed'
  await assert.rejects(pluginCredential(route, 'text'), /Entra ID/)
  env.AZURE_FEDERATED_TOKEN_FILE = 'relative'
  await assert.rejects(pluginCredential(route, 'text'), /Entra ID/)
  assert.equal(req.mock.callCount(), 1)
  assert.equal(cli.mock.callCount(), 0)
})

test('Container Appsは指定のマネージドIDだけを使い、認証設定の誤りを別のIDで補わない', async (t) => {
  const env = {
    ...settings(),
    VIVANT_RUNTIME: 'azure',
    IDENTITY_ENDPOINT: 'http://127.0.0.1:9999/token',
    IDENTITY_HEADER: 'test-only',
  }
  t.mock.property(process, 'env', env)
  const cli = denyCLI(t)
  const calls: Array<{ url: URL; headers: Headers }> = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers) })
    return Response.json({ access_token: 'managed-test', resource: url.searchParams.get('resource') })
  })
  for (const op of ['text', 'tts', 'foundryIQ'] as const)
    assert.equal(
      (await pluginCredential(operationRoute(op), op)).headers.Authorization,
      'Bearer managed-test',
    )
  assert.deepEqual(
    calls.map((c) => c.url.searchParams.get('resource')),
    [foundryResource, cognitiveResource, 'https://search.azure.com'],
  )
  for (const call of calls) {
    assert.equal(call.url.searchParams.get('client_id'), env.AZURE_CLIENT_ID)
    assert.equal(call.headers.get('x-identity-header'), env.IDENTITY_HEADER)
  }
  env.IDENTITY_ENDPOINT = 'https://unrelated.example'
  await assert.rejects(pluginCredential(route, 'decision'), /Entra ID/)
  assert.equal(calls.length, 3)
  assert.equal(cli.mock.callCount(), 0)
})

test('中止、無効なテナント、不正なトークン応答、認証失敗では資格情報を返さず診断に秘密を出さない', async (t) => {
  const env: NodeJS.ProcessEnv = settings()
  t.mock.property(process, 'env', env)
  const cli = denyCLI(t)
  const responses = [
    Response.json({ error: env.AZURE_CLIENT_SECRET }, { status: 400 }),
    token('wrong\nvalue'),
    token('expired', 0),
    Response.json({ token_type: 'Basic', access_token: key, expires_in: 3600 }),
  ]
  const req = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  await assert.rejects(pluginCredential(route, 'text', AbortSignal.abort()), { name: 'AbortError' })
  for (let i = 0; i < 4; i++)
    await assert.rejects(pluginCredential(route, 'text'), {
      message: 'Microsoft Entra ID の認証に失敗しました。サーバーのIDとアクセス権を確認してください。',
    })
  env.AZURE_TENANT_ID = 'unrelated.example/'
  await assert.rejects(pluginCredential(route, 'text'), /Entra ID/)
  assert.equal(req.mock.callCount(), 4)
  assert.equal(cli.mock.callCount(), 0)
})

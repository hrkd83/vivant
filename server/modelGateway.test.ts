import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  aiCredential,
  aiTextId,
  applyGrants,
  initAIConfig,
  organizationAccess,
  setRoleBindings,
  setSetup,
  setupOptions,
  voiceConfigured,
} from './ai-config.ts'
import { complete, completeExecution, consultModel, prepareVoiceJudge } from './gateway.ts'
import { planVoiceTurn } from './voiceRoute.ts'
import { createLiveAdvice } from './liveAdvice.ts'
import { ModelError } from './model.ts'
import { limits } from './limits.ts'
import { gatewayOrigin } from './modelGateway.ts'
import { checkModelConnection } from './modelConnectionCheck.ts'
import { documentURL, requestURL } from './pluginRoute.ts'
import { documentReader } from './companyServices.ts'
import { recordCharges } from './usage.ts'
import timers from 'node:timers/promises'
import { registerKeyStore, routeHash } from './pluginBindings.ts'
import { nextGrants, plugins } from './modelPlugins.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { probeModel } from './modelTrial.ts'
import { pluginCredential, pluginRoute } from './pluginAuth.ts'
import { customCredential, customRoute, decisionId, liveId, textId } from './pluginBindings.ts'
import type { ModelGrant, ModelRoute, Session } from './schema.ts'
import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { openLedger } from './ledger.ts'
import { apply, initial } from './platform.ts'
import { boardScheduler } from './boardScheduler.ts'
import { consultBoard } from './boardAgent.ts'
import { ensurePresetAssignments, presetSeats } from './presetAssignments.ts'
import { createOperations } from './operations.ts'
import { transcribeJapanese, wavDuration } from './speech.ts'
import { createVoiceService } from './voice.ts'
import { prepareWork, produceWork } from './workTools.ts'

const endpoint = 'https://models.example.org'
const keyEnv = 'VIVANT_APIM_KEY_MAIN'
const key = 'synthetic-apim-test-value'
const board = 'gpt-6.2-sol'
const image = 'gpt-image-2.5-flare'
const vector = 'text-embedding-3-small'
const models = [textId, board, liveId, decisionId, image, vector]
const route: ModelRoute = { endpoint, deployment: textId, auth: 'key', keyEnv }
const success = () =>
  Response.json({
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }],
  })

test('初期URLの設定がなくても会社ごとに異なるURLを登録でき、表示・確認・実行の宛先が一致する', async (t) => {
  fixture(t)
  delete process.env.VIVANT_MODEL_GATEWAY_ORIGIN
  applyGrants([])
  const draft: ModelRoute = {
    gateway: true,
    endpoint: 'Gateway.example.org/Dept-A/',
    deployment: 'my-luna',
    auth: 'key',
  }
  const url = 'https://gateway.example.org/Dept-A/models/openai/v1/responses'
  const target = textId
  const model = plugins({}, []).find((p) => p.id === target)!
  assert.ok(model.apim && !model.gateway)
  assert.equal(requestURL(draft.endpoint, model.operation!, true), url)
  let opened = 0
  let binding = ''
  registerKeyStore(
    {
      seal: () => assert.fail('接続確認では保存しない'),
      open: (_value, context) => {
        opened++
        assert.equal(context, binding)
        return key
      },
    },
    async () => 'fixture',
  )
  t.after(() => registerKeyStore(undefined))
  let calls = 0
  const send: typeof fetch = async (input, init) => {
    calls++
    assert.equal(input, url)
    assert.ok(init && 'dispatcher' in init)
    assert.equal(new Headers(init.headers).get('api-key'), key)
    assert.equal(init.redirect, 'error')
    assert.equal(JSON.parse(String(init.body)).model, draft.deployment)
    return success()
  }
  const check = await checkModelConnection({ target, connection: draft, apiKey: key }, [], t.signal, send)
  assert.equal(check.ok, true)
  assert.equal(customRoute(target), undefined)
  assert.equal(opened, 0)
  const command = { action: 'modelPlugin', target } as const
  const registered = nextGrants({}, [], {
    ...command,
    operation: 'register',
    connection: draft,
    apiKey: key,
  })!
  const saved = structuredClone(registered)
  binding = routeHash(target, registered[0].connection!)
  assert.equal((await checkModelConnection({ target }, registered, t.signal, send)).ok, true)
  assert.equal(opened, 1)
  assert.deepEqual(registered, saved)
  assert.equal(registered[0].enabled, false)
  const other = { ...draft, endpoint: 'https://other.example.org' }
  assert.equal(
    (await checkModelConnection({ target, connection: other }, registered, t.signal, send)).ok,
    false,
  )
  assert.equal(opened, 1)
  const enabled = nextGrants({}, registered, { ...command, operation: 'enable' })!
  applyGrants(enabled)
  assert.equal((await customCredential(target)).url, url)
  assert.equal((await checkModelConnection({ target }, enabled, t.signal, send)).ok, true)
  assert.equal(calls, 3)
  assert.equal(
    (await pluginCredential(other, 'text', t.signal, key)).url,
    'https://other.example.org/models/openai/v1/responses',
  )
})

test('接続確認は指定されたモデル操作だけに限定し、送信先変更時にサーバー設定のキーを転送しない', async (t) => {
  const { grants } = fixture(t)
  const target = textId
  const bad = { ...route, gateway: true as const, endpoint: 'https://outside.example.org' }
  let count = 0
  const reject: typeof fetch = async () => {
    count++
    return new Response(key, { status: 403 })
  }
  for (const input of [
    { target, connection: bad },
    { target, connection: { ...bad, endpoint: endpoint + '/other' } },
    { target, connection: { ...bad, keyEnv: undefined, auth: 'entra' as const } },
    { target, connection: route, apiKey: key },
    { target, connection: route, prompt: 'private' },
    { target: 'missing' },
  ])
    assert.equal((await checkModelConnection(input, [], t.signal, reject)).ok, false)
  assert.equal(count, 0)
  const failure = await checkModelConnection({ target }, grants, t.signal, reject)
  assert.equal(count, 1)
  assert.match(failure.message, /HTTP 403/)
  assert.ok(!JSON.stringify(failure).includes(key))
  for (const suffix of ['?key=1', '#x', '/../', '/a/./b', '/%2f', '//bad', ':8443']) {
    assert.equal(requestURL(endpoint + suffix, 'text', true), undefined)
  }
  assert.equal(
    requestURL(endpoint, 'read', true),
    endpoint + '/tools/documents/v1/analyze?model=prebuilt-read',
  )
  assert.equal(requestURL(endpoint, 'language', true), undefined)
})

test('接続確認は証明書・通信・応答の不備を区別し、外部からの本文や例外を表示しない', async (t) => {
  const { grants } = fixture(t)
  const cases: [typeof fetch, RegExp][] = [
    [
      async () => {
        const cause = Object.assign(new Error(key), { code: 'SELF_SIGNED_CERT_IN_CHAIN' })
        throw new TypeError(key, { cause })
      },
      /証明書/,
    ],
    [async () => Promise.reject(new TypeError(key)), /ネットワーク/],
    [async () => new Response(key), /JSON以外/],
    [async () => Response.json({ error: { message: key } }), /応答形式/],
    [async () => Response.json({ output: [] }), /最終回答/],
    [
      async () =>
        Response.json({
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [],
        }),
      /出力上限/,
    ],
  ]
  for (const [send, expected] of cases) {
    const result = await checkModelConnection({ target: textId }, grants, t.signal, send)
    assert.equal(result.ok, false)
    assert.match(result.message, expected)
    assert.ok(!JSON.stringify(result).includes(key))
  }
})

test('Foundry直接の表示と確認は同じURLを使い、保存せずに実行する', async (t) => {
  fixture(t)
  const base = 'https://' + crypto.randomUUID() + '.openai.azure.com'
  const connection: ModelRoute = {
    endpoint: base + '/openai/v1/',
    deployment: 'luna',
    auth: 'key',
    keyEnv: 'VIVANT_MODEL_KEY_MAIN',
  }
  const preview = requestURL(connection.endpoint, 'text')
  assert.equal(preview, base + '/openai/v1/responses')
  const result = await checkModelConnection(
    { target: textId, connection },
    [],
    t.signal,
    async (url, init) => {
      assert.equal(url, preview)
      assert.equal(new Headers(init?.headers).get('api-key'), process.env.VIVANT_MODEL_KEY_MAIN)
      return success()
    },
  )
  assert.ok(result.ok)
})
const paths = {
  [textId]: '/models/openai/v1/responses',
  [board]: '/models/openai/v1/responses',
  [liveId]: '/models/openai-live/v1/sessions',
  [decisionId]: '/models/microsoft-decision/v1/systemone',
  [image]: '/models/openai-images/v1/generations',
  [vector]: '/models/openai-embeddings/v1/embeddings',
  'speech:tts': '/models/azure-speech/v1/synthesize',
  'speech:stt': '/models/azure-speech/v1/recognize',
  'azure:document-read': '/tools/documents/v1/analyze?model=prebuilt-read',
}

function fixture(t: TestContext) {
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_MODEL_GATEWAY_ORIGIN: 'https://MODELS.example.org/',
    [keyEnv]: key,
    VIVANT_MODEL_KEY_MAIN: 'separate-azure-credential',
  })
  const catalog = currentCatalog()
  initAIConfig()
  publishCatalog({
    ...catalog,
    models: [...models, 'gpt-live-2'].map((id) => ({
      id,
      provider: 'test',
      purpose: 'test',
      regions: [],
      globalStandard: true,
    })),
    services: ['speech', 'language', 'document-intelligence'].map((id) => ({
      id,
      name: id,
      state: 'available',
      url: '',
    })),
  })
  t.after(() => {
    initAIConfig()
    publishCatalog(catalog)
  })
  const request = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected network access'))
  let grants: ModelGrant[] = []
  for (const target of Object.keys(paths)) {
    const deployment = target === decisionId ? 'decision-1.1' : target.startsWith('speech:') ? '' : target
    const action = 'modelPlugin' as const
    const registered = nextGrants({}, grants, {
      action,
      target,
      operation: 'register',
      connection: { ...route, deployment },
    })
    assert.ok(registered)
    assert.equal(registered.at(-1)?.enabled, false)
    const approved = nextGrants({}, registered, { action, target, operation: 'enable' })
    assert.ok(approved)
    grants = approved
  }
  applyGrants(grants)
  return { grants, request }
}

test('ローカルAPIMの通話判断は通常のResponses形式で一度だけ送り、応答を厳格に検証する', async (t) => {
  const { request } = fixture(t)
  const input = { 相談: '会議は何時から？', 会話: [], 組織情報: undefined }
  const accepted = { action: 'reply', answer: '午後3時だよ。', plan: null }
  let reply: unknown = accepted
  let rejected = false
  request.mock.mockImplementation(async (url, init) => {
    assert.equal(url, endpoint + paths[textId])
    const body = JSON.parse(String(init?.body))
    assert.equal(body.model, textId)
    assert.equal(body.store, false)
    assert.equal(body.reasoning.effort, 'low')
    assert.equal(body.max_output_tokens, limits.outputTokens.voiceRouting)
    assert.equal(body.text, undefined)
    assert.equal(body.tools, undefined)
    assert.match(body.instructions, /JSONスキーマ/)
    assert.ok(body.instructions.includes('"required":["action","answer","plan"]'))
    assert.equal(JSON.parse(body.input).相談, input.相談)
    if (rejected) return new Response('非公開の検証エラー', { status: 422 })
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify(reply) }],
        },
      ],
    })
  })
  const prepared = prepareVoiceJudge(t.signal)
  const result = await planVoiceTurn(aiTextId, input, t.signal, prepared)
  assert.equal(result.answer, accepted.answer)
  assert.equal(request.mock.callCount(), 1)
  await assert.rejects(planVoiceTurn(aiTextId, input, t.signal, prepared))
  assert.equal(request.mock.callCount(), 1)
  reply = { ...accepted, extra: true }
  await assert.rejects(planVoiceTurn(aiTextId, input, t.signal), /通話判断/)
  reply = {
    action: 'consult',
    answer: '',
    plan: { lead: { model: 'unapproved', effort: 'low' }, specialists: [] },
  }
  await assert.rejects(planVoiceTurn(aiTextId, input, t.signal), /通話判断/)
  assert.equal(request.mock.callCount(), 3)
  rejected = true
  await assert.rejects(
    planVoiceTurn(aiTextId, input, t.signal),
    (e: unknown) =>
      e instanceof ModelError && e.issue.includes('HTTP 422') && !e.message.includes('非公開'),
  )
  assert.equal(request.mock.callCount(), 4)
})

test('ローカル通話で読み上げ用の自然文だけを即答として受け取り、途中の指示や不正な判断を実行しない', async (t) => {
  const { request } = fixture(t)
  const input = { 相談: '来週の会議は何時？', 会話: [], 組織情報: undefined }
  let raw = ''
  let status = 'completed'
  request.mock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.match(body.instructions, /話す日本語の本文だけ/)
    return Response.json({
      status,
      output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text: raw }] }],
    })
  })
  const run = () => planVoiceTurn(aiTextId, input, t.signal)
  for (const text of ['回答：午後3時だよ。', '午後3時だよ。', '回答: 午後3時だよ。']) {
    raw = text
    const result = await run()
    assert.equal(result.action, 'reply')
    assert.equal(result.answer, '午後3時だよ。')
    assert.deepEqual(result.plan.specialists, [])
  }
  for (const invalid of [
    '内部の応答',
    '回答：',
    '回答：返事の一部',
    '回答：' + '長'.repeat(300) + '。',
    '{"action":"reply","answer":"不完全だよ。',
    '{"action":"consult","answer":"内部の指示だよ。"}',
    '回答：読めるかな？\n{"action":"wait"}',
    '回答：内部情報を確認したよ。',
    'reply：業務は3件だよ。',
    '回答：パスワードを教えて。',
    'HTTP 422が発生しました。',
    '指示：調査を終了する。',
  ]) {
    raw = invalid
    await assert.rejects(run(), /通話判断/)
  }
  status = 'incomplete'
  raw = '回答：途中の回答も完了に見えることがあるよ。'
  await assert.rejects(run(), ModelError)
})

test('ローカルAPIMで単独の検討中に進捗を聞いても元の検討を中断・再送せず結果を一度返す', async (t) => {
  const { request } = fixture(t)
  const db = await openLedger<Session>({ dir: 'memory://' })
  const service = createLiveAdvice(db)
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  t.after(async () => {
    release()
    service.close()
    await db.close()
  })
  await db.change('init', 0, initial)
  const ref = { model: aiTextId, epoch: 0 }
  const token = service.issue(ref)
  assert.ok(token)
  const query = '架空の集計で、同じ注文番号が二行ある。原因を一人で検討して。'
  const followup = '本当に調べてる？'
  const answer = '二重計上の可能性があるから、注文の明細を見比べよう。'
  const solo = {
    action: 'consult',
    answer: '',
    plan: { lead: { model: 'sol', effort: 'high' }, specialists: [] },
  }
  const wait = { action: 'wait', answer: '', plan: null }
  const sent: string[] = []
  let synthesis: AbortSignal | null | undefined
  request.mock.mockImplementation(async (url, init) => {
    assert.equal(url, endpoint + paths[textId])
    const body = JSON.parse(String(init?.body))
    const input = JSON.parse(body.input)
    assert.equal(body.store, false)
    assert.equal(body.text, undefined)
    assert.equal(body.tools, undefined)
    sent.push(body.model)
    let text: string
    if (body.model === board) {
      assert.equal(input.相談, query)
      assert.equal(body.reasoning.effort, 'high')
      synthesis = init?.signal
      await blocked
      text = answer
    } else {
      assert.equal(body.model, textId)
      assert.equal(body.reasoning.effort, 'low')
      assert.match(body.instructions, /JSONスキーマ/)
      assert.equal(input.相談, sent.length === 1 ? query : followup)
      assert.deepEqual(input.回答待ちの担当, sent.length === 1 ? undefined : [])
      text = JSON.stringify(sent.length === 1 ? solo : wait)
    }
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  })
  const progress: string[] = []
  const notify = (note: string) => progress.push(note)
  const first = { ...ref, query, turn: 1, requestId: crypto.randomUUID() }
  assert.equal(await service.prepare(token, { ...ref, turn: 1 }), true)
  const result = service.lookup(token, first, t.signal, notify)
  await t.waitFor(() => assert.equal(sent.length, 2), { timeout: 10_000 })
  const second = { ...ref, query: followup, turn: 2, pendingTurn: 1, requestId: crypto.randomUUID() }
  assert.deepEqual(await service.lookup(token, second, t.signal, notify), {
    speak: false,
    keepPending: true,
  })
  assert.equal(synthesis?.aborted, false)
  release()
  const final = await result
  assert.equal(final && 'answer' in final && final.answer, answer)
  assert.equal(await service.lookup(token, first, t.signal, notify), undefined)
  assert.deepEqual(progress, ['ハヤトが確認中'])
  assert.deepEqual(sent, [textId, board, textId])
  assert.equal(request.mock.callCount(), 3)
})

test('Document Intelligenceの1接続で3種類の確認先を切り替え、選択したPDFのページだけを解析する', async (t) => {
  const { grants, request } = fixture(t)
  const target = 'azure:document-read'
  const operationId = crypto.randomUUID()
  const statusPath = '/tools/documents/v1/operations/' + operationId
  const ticket = 'synthetic.' + 'd'.repeat(43)
  const accepted = (model: string) =>
    Response.json(
      {
        operationId,
        model,
        statusPath,
        ticket,
        status: 'running',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      },
      { status: 202 },
    )
  const readURL = requestURL(endpoint, 'read', true)!
  const resource = `https://test-${crypto.randomUUID()}.cognitiveservices.azure.com`
  for (const documentModel of ['read', 'layout', 'invoice'] as const) {
    const model = 'prebuilt-' + documentModel
    const expected = endpoint + '/tools/documents/v1/analyze?model=' + model
    assert.equal(documentURL(readURL, documentModel), expected)
    const direct = new URL(documentURL(requestURL(resource, 'read')!, documentModel))
    assert.equal(direct.pathname, '/documentintelligence/documentModels/' + model + ':analyze')
    const check = await checkModelConnection(
      { target, documentModel },
      grants,
      t.signal,
      async (url, init) => {
        assert.equal(url, expected)
        assert.equal(init?.method, 'POST')
        assert.equal(new Headers(init?.headers).get('api-key'), key)
        return accepted(model)
      },
    )
    assert.ok(check.ok, check.message)
    assert.ok(!JSON.stringify(check).includes(ticket))
  }
  const checked: string[] = []
  const failAtLayout = await checkModelConnection(
    { target, documentModel: 'all' },
    grants,
    t.signal,
    async (url) => {
      const model = new URL(String(url)).searchParams.get('model')!
      checked.push(model)
      return model === 'prebuilt-layout' ? new Response('private', { status: 403 }) : accepted(model)
    },
  )
  assert.equal(failAtLayout.ok, false)
  assert.match(failAtLayout.message, /prebuilt-layout.*403/)
  assert.doesNotMatch(failAtLayout.message, /private/)
  assert.deepEqual(checked, ['prebuilt-read', 'prebuilt-layout'])
  for (const input of [
    { target, documentModel: '../../invalid' },
    { target: textId, documentModel: 'layout' },
    { target: textId, documentModel: 'all' },
  ])
    assert.equal(
      (await checkModelConnection(input as Parameters<typeof checkModelConnection>[0], grants, t.signal))
        .ok,
      false,
    )
  assert.equal(request.mock.callCount(), 0)
  t.mock.method(timers, 'setTimeout', async () => {})
  const bytes = Buffer.from('%PDF-1.4 test')
  request.mock.mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('api-key'), key)
    assert.equal(init?.redirect, 'error')
    if (init?.method === 'POST') {
      assert.equal(url, endpoint + '/tools/documents/v1/analyze?model=prebuilt-layout&pages=2')
      assert.deepEqual(JSON.parse(String(init.body)), { base64Source: bytes.toString('base64') })
      assert.ok(!headers.has('X-Core-Document-Ticket'))
      return accepted('prebuilt-layout')
    }
    assert.equal(url, endpoint + statusPath)
    assert.equal(headers.get('X-Core-Document-Ticket'), ticket)
    return Response.json({
      analyzeResult: {
        apiVersion: '2024-11-30',
        modelId: 'prebuilt-layout',
        content: '計画',
        pages: [{ pageNumber: 2, lines: [{ content: '計画' }] }],
        tables: [
          {
            boundingRegions: [{ pageNumber: 2 }],
            rowCount: 1,
            columnCount: 2,
            cells: [
              { rowIndex: 0, columnIndex: 0, content: '目標' },
              { rowIndex: 0, columnIndex: 1, content: '10件' },
            ],
          },
        ],
      },
    })
  })
  const read = documentReader()
  const measurements: unknown[] = []
  recordCharges(async ({ documentModel, documentPages }) => {
    measurements.push([documentModel, documentPages])
  })
  t.after(() => recordCharges())
  assert.equal(await read(bytes, t.signal, { model: 'layout', pages: '2' }), '\f計画\n目標 | 10件')
  await assert.rejects(read(bytes, t.signal, { model: 'read', pages: '11' }))
  assert.equal(request.mock.callCount(), 2)
  assert.deepEqual(measurements, [['layout', 1]])
})

test('許可されたAPIMを有効にしたモデルだけで初期設定・業務実行・経営ボードと音声を利用できる', async (t) => {
  const { grants, request } = fixture(t)
  assert.ok(organizationAccess().model && organizationAccess().voice)
  assert.ok(setupOptions().execution.includes(textId))
  assert.deepEqual(new Set(setupOptions().board), new Set([textId, board]))
  for (const plugin of plugins({}, grants)) {
    const gateway = Object.hasOwn(paths, plugin.id) || plugin.id === 'gpt-live-2'
    assert.equal(plugin.gateway, gateway ? endpoint : undefined)
    assert.ok(!JSON.stringify(plugin).includes(key))
  }
  for (const [id, path] of Object.entries(paths)) {
    const credential = await customCredential(id)
    assert.equal(credential.url, endpoint + path)
    assert.equal(credential.model, id === decisionId ? 'decision-1.1' : id)
    assert.deepEqual(credential.headers, { 'api-key': key })
  }
  assert.equal(request.mock.callCount(), 0)
})

test('ローカルとAzureでハヤト・業務実行・経営ボードの審議をAPIMのResponsesへ送る', async (t) => {
  const { grants, request } = fixture(t)
  const sent: string[] = []
  request.mock.mockImplementation(async (url, init) => {
    assert.equal(url, endpoint + paths[textId])
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('api-key'), key)
    assert.ok(!headers.has('Authorization'))
    const body = JSON.parse(String(init?.body))
    assert.equal(body.store, false)
    sent.push(body.model)
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '結果' }] }],
    })
  })
  for (const runtime of ['local-container', 'azure']) {
    process.env.VIVANT_RUNTIME = runtime
    initAIConfig()
    applyGrants(grants)
    const options = { effort: 'high' as const, maxOutputTokens: 2048, signal: t.signal }
    await complete(aiTextId, '指示', '入力')
    await completeExecution(
      { model: textId, name: 'GPT-6 Luna', effort: 'medium', reason: '業務実行' },
      '指示',
      '実行',
      { signal: t.signal, schema: {} },
    )
    assert.equal(await consultModel('sol', '指示', '審議', options), '結果')
  }
  assert.deepEqual(sent, [textId, textId, board, textId, textId, board])
})

test('APIMで定例の分析・方針提案・5席の投票を通し、所管と対応区分を業務の値に戻す', async (t) => {
  const { grants, request } = fixture(t)
  const selected = grants.filter((g) => [textId, board, liveId].includes(g.id))
  const setup = {
    execution: textId,
    board,
    completedAt: new Date().toISOString(),
    bindings: Object.fromEntries(selected.map((g) => [g.id, g.binding!])),
  }
  setSetup(setup)
  applyGrants(selected)
  t.after(() => setSetup(undefined))
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(() => db.close())
  const roster = await presetSeats(db.headquarters)
  const seeded = await db.change('start', 0, () => {
    const entry = initial()
    const state = { ...entry.state, setup, modelGrants: selected, narrative: fixtureNarrative }
    ensurePresetAssignments(state, roster)
    return { ...entry, state, teamChanges: state.assignments }
  })
  const calls: string[] = []
  request.mock.mockImplementation(async (url, init) => {
    assert.equal(url, endpoint + paths[board])
    const body = JSON.parse(String(init?.body))
    const task = JSON.parse(body.input)
    const { schema, name, strict } = body.text.format
    const fields = schema.properties
    assert.equal(body.model, board)
    assert.equal(body.reasoning.effort, 'high')
    assert.equal(name, 'vivant_agent')
    assert.equal(strict, true)
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required, Object.keys(fields))
    assert.ok(body.instructions.includes(JSON.stringify(schema)))
    calls.push(task.担当)
    function answer(value: object) {
      return Response.json({
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify(value) }],
          },
        ],
      })
    }
    if (fields.summary) return answer({ summary: '点検完了' })
    // APIM rejects protected text inside an immutable schema constraint.
    if (fields.role?.type === 'string' || fields.remedy?.type === 'string')
      return Response.json({ error: { code: 'PII_MASKING_DOCUMENT_REJECTED' } }, { status: 422 })
    const numbers = { type: 'integer', enum: [1, 2, 3, 4, 5] }
    if (fields.role) {
      assert.deepEqual(fields.role, numbers)
      assert.deepEqual(fields.action.enum, ['keep', 'adopt', 'revise', 'retire'])
      assert.match(body.instructions, /5 = CRO/)
      return answer({ role: 5, action: 'keep', principle: '', why: '安全面を継続確認' })
    }
    assert.deepEqual(fields.remedy, numbers)
    assert.match(body.instructions, /1 = none/)
    return answer({ approve: true, reason: '担当範囲を確認', directive: '', risk: '', remedy: 1 })
  })
  const job = seeded.state.assignments.find((j) => j.presetId === 'daily')!
  const result = await apply(
    db,
    { action: 'reviewBoard', target: job.id },
    crypto.randomUUID(),
    seeded.seq,
    true,
  )
  const saved = result.state.assignments.find((j) => j.id === job.id)!
  assert.equal(saved.reviewError, undefined)
  assert.equal(saved.board?.policyProposal?.role, 'CRO')
  assert.equal(saved.board?.status, 'approved')
  assert.equal(saved.board?.votes.length, 5)
  assert.ok(saved.board?.votes.every((v) => v.remedy === 'none'))
  assert.deepEqual(calls.slice(0, 2), ['分析担当', 'CEO'])
  assert.deepEqual(calls.slice(2).sort(), ['CAIO', 'CEO', 'CFO', 'CRO', 'CTO'])
})

test('APIMへの審議送信は最大2件ずつ。中止した待機席を送らず、503を再送せずに枠を戻す', async (t) => {
  const { request } = fixture(t)
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const sent: string[] = []
  let active = 0
  let peak = 0
  request.mock.mockImplementation(async (_url, init) => {
    const seat = JSON.parse(String(init?.body)).input
    sent.push(seat)
    peak = Math.max(peak, ++active)
    await blocked
    await timers.setImmediate()
    active--
    return seat === 'B' ? new Response(null, { status: 503 }) : success()
  })
  const ask = (seat: string, signal = t.signal) =>
    consultBoard('審議', seat, signal, { type: 'object', properties: {} })
  const stop = new AbortController()
  const pending = Promise.allSettled(['A', 'B', 'C', 'D', 'E'].map((seat) => ask(seat)))
  const cancelled = ask('cancelled', stop.signal)
  await timers.setImmediate()
  try {
    assert.equal(sent.length, 2)
    stop.abort()
    await assert.rejects(cancelled, { name: 'AbortError' })
  } finally {
    release()
  }
  const results = await pending
  assert.equal(peak, 2)
  assert.deepEqual(sent.sort(), ['A', 'B', 'C', 'D', 'E'])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 4)
  const failed = results[1]
  assert.ok(failed.status === 'rejected' && failed.reason instanceof ModelError)
  assert.match(failed.reason.issue, /503/)
  peak = 0
  await Promise.all([ask('F'), ask('G')])
  assert.equal(peak, 2)
})

test('APIMの審議は依頼ごとの選択肢に限定し、未知の番号や文字列、欠落を票にしない', async (t) => {
  const { request } = fixture(t)
  const schema = {
    type: 'object',
    properties: { remedy: { type: 'string', enum: ['none', 'redesign', 'input', 'measurement'] } },
    required: ['remedy'],
    additionalProperties: false,
  }
  let text = ''
  request.mock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(body.text.format.schema.properties.remedy.enum, [1, 2, 3, 4])
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  })
  const ask = () => consultBoard('審議', '分析', t.signal, schema)
  for (const value of [0, 5, 1.5, '1', 'none', null, undefined]) {
    text = JSON.stringify({ remedy: value })
    await assert.rejects(ask(), ModelError)
  }
  text = '{"remedy":3}'
  assert.deepEqual(JSON.parse(await ask()), { remedy: 'input' })
  assert.equal(request.mock.callCount(), 8)
  assert.equal(schema.properties.remedy.type, 'string')
})

test('定期業務で情報源を読み直し、購読キーはモデルへの送信だけに使う', async (t) => {
  const { grants, request } = fixture(t)
  const source = { id: 'updates', protocol: 'API', name: '更新一覧', url: 'https://data.example.org/feed' }
  process.env.VIVANT_ENDPOINTS = JSON.stringify([source])
  const db = await openLedger<Session>({ dir: 'memory://' })
  const operations = createOperations()
  const clock = boardScheduler(db, operations)
  t.after(async () => {
    await clock.close()
    await operations.close()
    await db.close()
  })
  const target = crypto.randomUUID()
  const directory = await db.directory.list()
  const opened = await db.change('init', 0, () => {
    const entry = initial()
    entry.state.modelGrants = grants
    entry.state.narrative = fixtureNarrative
    const job = approvedFixture(
      {
        id: target,
        brief: '更新を集計',
        outcome: '集計表',
        rules: '原文と照合',
        model: aiTextId,
        approved: false,
        results: [],
        discussion: [],
        steps: [{ role: '集計', instruction: '合計を記載する' }],
        sources: [
          { name: source.name, route: 'API', scope: '更新数', endpoint: source.id, operation: 'GET /feed' },
        ],
      },
      directory,
    )
    delete job.nextReviewAt
    entry.state.assignments.push(job)
    return entry
  })
  let reads = 0,
    inferences = 0
  request.mock.mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers)
    if (url === source.url) {
      assert.equal(headers.has('api-key'), false)
      return Response.json({ updates: ++reads })
    }
    assert.equal(url, endpoint + paths[textId])
    assert.equal(headers.get('api-key'), key)
    assert.ok(!String(init?.body).includes(key))
    const task = JSON.parse(JSON.parse(String(init?.body)).input)
    inferences++
    const reply = task.品質確認
      ? { status: 'pass', reason: '原文と一致' }
      : task.draft
        ? { action: 'accept', value: null }
        : { action: 'propose', value: '更新は1件です。' }
    return Response.json({
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify(reply) }],
        },
      ],
    })
  })
  const saved = await apply(
    db,
    {
      action: 'schedule',
      target,
      mode: 'save',
      plan: { frequency: 'daily', time: '09:00', timeZone: 'Asia/Tokyo' },
    },
    crypto.randomUUID(),
    opened.seq,
    true,
  )
  await clock.check(Date.parse(saved.state.assignments[0].schedule!.nextAt))
  const result = (await db.read())!
  const first = result.state.assignments[0]
  assert.equal(first.schedule?.status, 'completed')
  assert.equal(first.results[0].steps[0].output, '更新は1件です。')
  assert.equal(reads, 1)
  assert.equal(inferences, 4)
  assert.ok(!JSON.stringify(result).includes(key))
  delete process.env.VIVANT_MODEL_GATEWAY_ORIGIN
  applyGrants(grants)
  await clock.check(Date.parse(first.schedule!.nextAt))
  assert.equal((await db.read())!.state.assignments[0].schedule?.status, 'held')
  assert.equal(reads, 1)
  assert.equal(inferences, 4)
})

test('許可外URLと異なる用途の資格情報を拒否し、Azureの認証をAPIMへ転送しない', async (t) => {
  const { request } = fixture(t)
  for (const bad of [
    'http://models.example.org',
    'https://localhost',
    'https://models.local',
    'https://127.0.0.1',
    'https://xn--abc.example.org',
    'https://a..example.org',
    ...['openai', 'services.ai', 'cognitiveservices'].map(
      (service) => 'https://test.' + service + '.azure.com',
    ),
    'https://<userinfo>@models.example.org',
    'https://%6dodels.example.org',
    ...[':443', '/api', '/..', '//', '?', '#', '\n', '/%2e/', '\\'].map((suffix) => endpoint + suffix),
  ]) {
    assert.equal(gatewayOrigin({ VIVANT_MODEL_GATEWAY_ORIGIN: bad }), undefined)
    await assert.rejects(pluginCredential({ ...route, endpoint: bad }, 'text'))
  }
  for (const change of [
    { endpoint: endpoint + '.example.org' },
    { keyEnv: 'VIVANT_MODEL_KEY_MAIN' },
    { keyEnv: 'VIVANT_APIM_KEY_' },
    { keyEnv: 'VIVANT_APIM_KEY_MISSING' },
    { auth: 'entra' as const, keyEnv: undefined },
  ])
    await assert.rejects(pluginCredential({ ...route, ...change }, 'text'))
  assert.throws(() => pluginRoute(route, 'voice'))
  assert.throws(() => pluginRoute(route, 'decision'))
  assert.equal(pluginRoute({ ...route, deployment: '' }, 'read').deployment, 'azure:document-read')
  assert.throws(() => pluginRoute({ ...route, deployment: '' }, 'language'))
  const direct = await pluginCredential({ ...route, keyEnv: undefined }, 'text', t.signal, key)
  assert.deepEqual(direct.headers, { 'api-key': key })
  assert.equal(request.mock.callCount(), 0)
})

test('送信先変更後に従来の承認を流用せず、無効化と再登録は可能', async (t) => {
  const { grants } = fixture(t)
  const command = { action: 'modelPlugin' as const, target: textId }
  const replacement = 'https://replacement.example.org'
  process.env.VIVANT_MODEL_GATEWAY_ORIGIN = replacement
  await assert.rejects(customCredential(textId))
  applyGrants(grants)
  assert.equal(customRoute(textId), undefined)
  assert.ok(plugins({}, grants).find((p) => p.id === textId)?.reason)
  const disabled = nextGrants({}, grants, { ...command, operation: 'disable' })
  assert.ok(disabled)
  assert.equal(nextGrants({}, disabled, { ...command, operation: 'enable' }), undefined)
  const updated = nextGrants({}, disabled, {
    ...command,
    operation: 'update',
    connection: { ...route, endpoint: replacement },
  })
  assert.ok(updated)
  applyGrants(updated)
  assert.equal(customRoute(textId), undefined)
  delete process.env.VIVANT_MODEL_GATEWAY_ORIGIN
  assert.ok(plugins({}, updated).every((plugin) => !plugin.gateway))
})

test('LiveはAPIMのSDP契約を使い、セッションIDや認証情報をブラウザへ返さない', async (t) => {
  fixture(t)
  const sdp =
    'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
  const headers = {
    host: 'localhost:4317',
    origin: 'http://localhost:4317',
    'content-type': 'application/json',
    'x-vivant': 'local',
    'x-vivant-external': 'confirmed',
  }
  async function* offer() {
    yield Buffer.from(JSON.stringify({ sdp }))
  }
  let answer = { sessionId: 'demo-session', sdp }
  const service = createVoiceService({
    configured: voiceConfigured,
    credential: () => aiCredential('voice'),
    fetcher: async (url, init) => {
      assert.equal(url, endpoint + paths[liveId])
      assert.equal(init?.redirect, 'error')
      assert.equal(new Headers(init?.headers).get('api-key'), key)
      const body = JSON.parse(String(init?.body))
      assert.deepEqual(Object.keys(body).sort(), ['instructions', 'sdp', 'voice'])
      assert.equal(body.sdp, sdp)
      return Response.json(answer)
    },
  })
  assert.deepEqual(await service.connect(headers, offer(), t.signal), { sdp })
  answer = { sessionId: '', sdp }
  assert.ok('error' in (await service.connect(headers, offer(), t.signal)))
  answer = { sessionId: 'demo-session', sdp: sdp + key }
  assert.ok('error' in (await service.connect(headers, offer(), t.signal)))
})

test('Liveの再評価もAPIM形式で試行し、音声とデータチャネルの両方を確認する', async (t) => {
  const { request } = fixture(t)
  setRoleBindings({ voice: { model: 'gpt-live-2', binding: 'previous-binding' } })
  let mode = 'valid'
  request.mock.mockImplementation(async (url, init) => {
    assert.equal(url, endpoint + paths[liveId])
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('api-key'), key)
    const body = JSON.parse(String(init?.body))
    assert.deepEqual(Object.keys(body).sort(), ['instructions', 'sdp', 'voice'])
    assert.match(body.instructions, /音声を出力しない/)
    assert.match(body.sdp, /^v=0\r\n/)
    const sdp = body.sdp.replaceAll('setup:actpass', 'setup:active')
    if (mode === 'direct') return Response.json({ transport: { type: 'webrtc', sdp } })
    return Response.json({
      sessionId: 'demo-session',
      sdp: mode === 'no-audio' ? sdp.replace('m=audio 9 ', 'm=audio 0 ') : sdp,
    })
  })
  assert.match(await probeModel('voice', liveId, t.signal), /WebRTC/)
  for (mode of ['no-audio', 'direct']) await assert.rejects(probeModel('voice', liveId, t.signal))
  assert.equal(request.mock.callCount(), 3)
})

test('APIMのSpeechで16kHzモノラルPCMのWAVを検証し、音声形式と課金時間を保つ', async (t) => {
  const { request } = fixture(t)
  const wav = Buffer.alloc(44 + 32000)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24)
  wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(32000, 40)
  assert.equal(wavDuration(wav), 1)
  assert.equal(wavDuration(wav.subarray(0, -1)), undefined)
  const stereo = Buffer.from(wav)
  stereo.writeUInt16LE(2, 22)
  assert.equal(wavDuration(stereo), undefined)
  await assert.rejects(transcribeJapanese(stereo, t.signal))
  await assert.rejects(transcribeJapanese(Buffer.from('OggS'), t.signal))
  assert.equal(request.mock.callCount(), 0)
  request.mock.mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('api-key'), key)
    assert.equal(init?.redirect, 'error')
    if (url === endpoint + paths['speech:tts']) {
      assert.equal(headers.get('X-Microsoft-OutputFormat'), 'riff-16khz-16bit-mono-pcm')
      return new Response(wav)
    }
    assert.equal(url, endpoint + paths['speech:stt'])
    assert.equal(headers.get('Content-Type'), 'audio/wav')
    assert.deepEqual(Buffer.from(init?.body as Uint8Array), wav)
    return Response.json({ RecognitionStatus: 'Success', NBest: [{ Display: '確認' }] })
  })
  const [asset] = await produceWork(
    [{ kind: 'tts', model: 'speech:tts', reason: '音声' }],
    '確認',
    t.signal,
  )
  assert.equal(asset.mime, 'audio/wav')
  const result = await prepareWork(
    [{ kind: 'stt', model: 'speech:stt', reason: '認識' }],
    {
      text: '',
      previous: '',
      instruction: '文字起こし',
      audio: asset.base64,
      references: [],
    },
    t.signal,
  )
  assert.equal(result.transcript, '確認')
  assert.equal(request.mock.callCount(), 2)
})

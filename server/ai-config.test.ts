import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import {
  advisorModels,
  advisorName,
  aiCredential,
  configuredDefaults,
  initAIConfig,
  voiceConfigured,
  organizationAccess,
} from './ai-config.ts'
import { complete, consultModel, endpoints, readSource } from './gateway.ts'

const text = {
  resource: 'testing-text',
  deployment: 'gpt-6-luna',
  keyResourceGroup: 'test-group',
  name: 'GPT-6 Luna',
}
const voice = { resource: 'testing-voice', deployment: 'gpt-live-1', keyResourceGroup: 'voice-group' }
const apim = {
  url: 'https://gateway.example.org/approved/responses',
  deployment: 'remote-model',
  keyHeader: 'Ocp-Apim-Subscription-Key',
  keyEnv: 'VIVANT_APIM_TEST',
}
const ai = { id: 'vivant-text', name: 'GPT-6 Luna', protocol: 'LLM', format: 'responses' }
const secret = 'mock-credential-for-local-test-only'

// Each case uses an in-memory file and an isolated environment, even on configured machines.
function fixture(t: TestContext) {
  const path = '/virtual/vivant-ai-test.json'
  const env: NodeJS.ProcessEnv = { PATH: '', VIVANT_AI_CONFIG: path }
  t.mock.property(process, 'env', env)
  t.after(() => {
    assert.equal(process.env.VIVANT_AI_CONFIG, env.VIVANT_AI_CONFIG)
    env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
  const configure = (data: unknown) => {
    const read = t.mock.method(fs, 'readFileSync', (file: string) => {
      assert.equal(file, path)
      return typeof data === 'string' ? data : JSON.stringify(data)
    })
    try {
      initAIConfig()
    } finally {
      read.mock.restore()
    }
  }
  const run = t.mock.method(
    childProcess,
    'execFile',
    (
      _file: string,
      _args: string[],
      _options: object,
      done: (error: Error | null, stdout: string) => void,
    ) => done(null, secret + '\n'),
  )
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      status: 'completed',
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: '非公開' }] },
        {
          type: 'message',
          role: 'assistant',
          phase: 'commentary',
          content: [{ type: 'output_text', text: '途中' }],
        },
        {
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          status: 'completed',
          content: [{ type: 'output_text', text: '完了' }],
        },
      ],
    }),
  )
  return { env, configure, run, request }
}

test('組織知識の共有は明示したリソースと配備名に限定し、接続先変更時は引き継がない', (t) => {
  const { configure, run, request } = fixture(t)
  const organization = { text: 'testing-text/gpt-6-luna', voice: 'testing-voice/gpt-live-1' }
  configure({ text, voice })
  assert.equal(organizationAccess().model, undefined)
  configure({ text, voice, organization })
  assert.deepEqual(organizationAccess(), { model: ai.id, voice: true })
  configure({ text, voice: { ...voice, deployment: 'another' }, organization })
  assert.deepEqual(organizationAccess(), { model: ai.id, voice: false })
  for (const changed of [
    apim,
    { ...text, resource: 'other-resource' },
    { ...text, deployment: 'another' },
  ]) {
    configure({ text: changed, voice, organization })
    assert.deepEqual(organizationAccess(), { model: undefined, voice: false })
  }
  assert.equal(run.mock.callCount() + request.mock.callCount(), 0)
})

const approved = {
  text: 'testing-text/gpt-6-luna',
  astra: 'testing-text/gpt-6.2-astra',
  sol: 'testing-text/gpt-6.2-sol',
}
const reasoning = { effort: 'high', maxOutputTokens: 4096 } as const

test('高推論は通常のモデル選択と分離し、テキストの承認と各モデルの配備名の一致を必須とする', async (t) => {
  const { configure, env, run, request } = fixture(t)
  env.VIVANT_APIM_TEST = 'test-gateway'
  for (const data of [
    { text, organization: { text: approved.text } },
    { text, organization: { astra: approved.astra } },
    { text, organization: { ...approved, astra: approved.sol, sol: approved.astra } },
    { text: apim, organization: approved },
    { text: { ...text, deployment: 'changed' }, organization: approved },
    { text: { ...text, resource: 'other' }, organization: { ...approved, text: 'other/gpt-6-luna' } },
  ]) {
    configure(data)
    assert.deepEqual(advisorModels(), [])
    for (const id of ['sol', 'astra'] as const)
      await assert.rejects(consultModel(id, '方針', '依頼', reasoning), /承認/)
  }
  configure({ text, organization: { ...approved, astra: 'other/gpt-6.2-astra' } })
  assert.deepEqual(advisorModels(), ['sol'])
  await assert.rejects(consultModel('astra', '方針', '依頼', reasoning), /承認/)
  await assert.rejects(complete('sol', '方針', '依頼'), /モデル/)
  assert.deepEqual(endpoints(), [ai])
  assert.deepEqual(configuredDefaults(), { secretary: ai.id, design: ai.id, execution: ai.id })
  assert.equal(run.mock.callCount() + request.mock.callCount(), 0)
})

test('高推論は承認済みの同一 Foundry でモデルと上限を指定し、最終回答だけを返す', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ text, organization: approved })
  assert.deepEqual(advisorModels(), ['astra', 'sol'])
  assert.deepEqual(advisorModels().map(advisorName), ['GPT-6.2 Astra', 'GPT-6.2 Sol'])
  for (const model of advisorModels()) {
    const effort = model === 'astra' ? 'high' : 'medium'
    assert.equal(await consultModel(model, '方針', '依頼', { ...reasoning, effort }), '完了')
    const [url, init] = request.mock.calls.at(-1)!.arguments
    assert.equal(String(url), 'https://testing-text.openai.azure.com/openai/v1/responses')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('api-key'), secret)
    assert.equal(run.mock.calls.at(-1)!.arguments[1]?.[5], text.resource)
    assert.deepEqual(JSON.parse(String(init?.body)), {
      model: 'gpt-6.2-' + model,
      instructions: '方針',
      input: '依頼',
      store: false,
      reasoning: { effort },
      max_output_tokens: reasoning.maxOutputTokens,
    })
  }
  assert.equal(request.mock.callCount(), 2)
  assert.equal(run.mock.callCount(), 2)
})

test('GPT-6.1 Sol は許可した配備名でのみ表示・送信し、Astra や別バージョンに置き換えない', async (t) => {
  const { configure, request } = fixture(t)
  const organization = { text: approved.text, sol: 'testing-text/gpt-6.1-sol' }
  configure({ text, organization })
  assert.deepEqual(advisorModels(), ['sol'])
  assert.equal(advisorName('sol'), 'GPT-6.1 Sol')
  assert.equal(advisorName('astra'), '未接続')
  await assert.rejects(consultModel('astra', '方針', '依頼', reasoning), /承認/)
  assert.equal(await consultModel('sol', '方針', '依頼', reasoning), '完了')
  const init = request.mock.calls[0].arguments[1]
  assert.equal(JSON.parse(String(init?.body)).model, 'gpt-6.1-sol')
  for (const sol of ['other/gpt-6.1-sol', 'testing-text/gpt-6.1-sol-dev', 'testing-text/gpt-6-sol']) {
    configure({ text, organization: { ...organization, sol } })
    assert.deepEqual(advisorModels(), [])
    assert.equal(advisorName('sol'), '未接続')
    await assert.rejects(consultModel('sol', '方針', '依頼', reasoning), /承認/)
  }
  assert.equal(request.mock.callCount(), 1)
})

test('高推論の中断は認証取得前と認証直後のいずれでも送信を止める', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ text, organization: approved })
  const ask = (signal: AbortSignal) => consultModel('astra', '方針', '依頼', { ...reasoning, signal })
  await assert.rejects(ask(AbortSignal.abort()))
  assert.equal(run.mock.callCount(), 0)
  const controller = new AbortController()
  const pending = ask(controller.signal)
  controller.abort()
  await assert.rejects(pending)
  assert.equal(run.mock.callCount(), 1)
  assert.equal(request.mock.callCount(), 0)
})

test('初期設定は台帳と分離し、接続候補の列挙はキー取得や通信を行わない', async (t) => {
  const { env, configure, run, request } = fixture(t)
  assert.deepEqual(endpoints(), [])
  assert.deepEqual(configuredDefaults(), {})
  assert.equal(voiceConfigured(), false)
  const other = {
    id: 'writer',
    name: '別のモデル',
    protocol: 'LLM',
    model: 'writing',
    url: 'https://writer.example.org/m',
  }
  env.VIVANT_ENDPOINTS = JSON.stringify([other, { ...other, id: ai.id }])
  configure({ text, voice, defaults: { design: 'writer' } })
  assert.deepEqual(endpoints(), [{ id: 'writer', name: other.name, protocol: 'LLM', format: 'chat' }, ai])
  assert.deepEqual(configuredDefaults(), { secretary: ai.id, design: 'writer', execution: ai.id })
  assert.equal(voiceConfigured(), true)
  await assert.rejects(readSource(ai.id), /参照先/)
  await assert.rejects(readSource('voice'), /参照先/)
  await assert.rejects(complete('voice', '指示', '依頼'), /モデル/)
  assert.equal(run.mock.callCount(), 0)
  assert.equal(request.mock.callCount(), 0)
})

test('外部設定を明示的に無効にした場合はファイルを読まずに既定値を解除する', (t) => {
  const { env, configure } = fixture(t)
  configure({ text, voice })
  const read = t.mock.method(fs, 'readFileSync', () => {
    throw Error('ファイルを参照しました')
  })
  env.VIVANT_AI_CONFIG = ''
  initAIConfig()
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(endpoints(), [])
  assert.deepEqual(configuredDefaults(), {})
  assert.equal(voiceConfigured(), false)
})

test('Foundryのキーは毎回送信先と同じリソースで取得し、音声とテキストで認証を分ける', async (t) => {
  const { configure, run, request } = fixture(t)
  t.mock.property(process, 'platform', 'darwin')
  t.mock.method(fs, 'existsSync', (path: string) => path === '/opt/homebrew/bin/az')
  configure({ text, voice })
  for (let i = 0; i < 2; i++) assert.equal(await complete(ai.id, '指示', '依頼'), '完了')
  assert.deepEqual(await aiCredential('voice'), {
    model: voice.deployment,
    url: 'https://testing-voice.openai.azure.com/openai/v1/live/sessions',
    headers: { Authorization: 'Bearer ' + secret },
  })
  assert.equal(run.mock.callCount(), 3)
  run.mock.calls.forEach(({ arguments: [cli, args] }, i) => {
    const target = i === 2 ? voice : text
    assert.equal(cli, '/opt/homebrew/bin/az')
    assert.deepEqual(args?.slice(0, 10), [
      'cognitiveservices',
      'account',
      'keys',
      'list',
      '--name',
      target.resource,
      '--resource-group',
      target.keyResourceGroup,
      '--query',
      'key1',
    ])
  })
  const [url, init] = request.mock.calls[0].arguments
  assert.equal(String(url), 'https://testing-text.openai.azure.com/openai/v1/responses')
  assert.equal(init?.redirect, 'error')
  const headers = new Headers(init?.headers)
  assert.equal(headers.get('api-key'), secret)
  assert.equal(headers.has('Authorization'), false)
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: text.deployment,
    instructions: '指示',
    input: '依頼',
    store: false,
  })
})

test('Entra認証は接続先別のトークンを取得し、APIMとの混在時も転送しない', async (t) => {
  const { configure, run, env } = fixture(t)
  const local = { resource: 'testing-openai', deployment: 'test-deployment' }
  configure({ text: local, voice: local })
  for (const kind of ['text', 'voice'] as const)
    assert.deepEqual((await aiCredential(kind)).headers, { Authorization: 'Bearer ' + secret })
  assert.deepEqual(
    run.mock.calls.map((call) => call.arguments[1]?.[3]),
    ['https://ai.azure.com', 'https://cognitiveservices.azure.com'],
  )
  configure({ text: local, voice: apim })
  assert.equal(voiceConfigured(), false)
  await assert.rejects(aiCredential('voice'), /接続先/)
  env.VIVANT_APIM_TEST = 'voice-apim'
  assert.equal(voiceConfigured(), true)
  assert.deepEqual((await aiCredential('voice')).headers, { [apim.keyHeader]: 'voice-apim' })
  assert.equal(run.mock.callCount(), 2)
})

test('APIMの3種類の認証は専用の環境変数のみ使用し、Azure CLIを呼ばない', async (t) => {
  const { configure, run, request, env } = fixture(t)
  configure({ text: apim, voice: null })
  assert.deepEqual(endpoints(), [])
  assert.deepEqual(configuredDefaults(), {})
  env.VIVANT_APIM_TEST = 'sample-apim-only'
  for (const keyHeader of ['api-key', 'Authorization', 'Ocp-Apim-Subscription-Key']) {
    configure({ text: { ...apim, keyHeader, name: 'GPT-6 Luna' } })
    assert.deepEqual(endpoints(), [ai])
    assert.equal(await complete(ai.id, '指示', '依頼'), '完了')
    const [url, init] = request.mock.calls.at(-1)!.arguments
    assert.equal(String(url), apim.url)
    const headers = new Headers(init?.headers)
    assert.equal(
      headers.get(keyHeader),
      (keyHeader === 'Authorization' ? 'Bearer ' : '') + env.VIVANT_APIM_TEST,
    )
    assert.equal(JSON.parse(String(init?.body)).model, apim.deployment)
    assert.equal(init?.redirect, 'error')
  }
  assert.equal(run.mock.callCount(), 0)
})

test('混在した認証方式や不正なURL、秘密の直書きを拒否し、以前の設定へ戻さない', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ text })
  for (const bad of [
    'bad-json-' + secret,
    null,
    [],
    { text, voice, key: secret },
    { defaults: { execution: 'bad id' } },
    { text: { ...text, url: apim.url } },
    { text: { ...text, resource: 'other.example.org' } },
    { voice: { ...voice, keyResourceGroup: '--subscription' } },
    { text: { ...text, key: secret } },
    { text: { ...apim, keyHeader: 'Host' } },
    { text: { ...apim, keyEnv: 'VIVANT_AZURE_KEY' } },
    { voice: { ...apim, keyResourceGroup: voice.keyResourceGroup } },
    ...[
      'http://example.org/m',
      'https://127.0.0.1/path',
      'https://example.org/m?a=b',
      'https://example.org/m#test',
      'https://a:b@example.org/m',
    ].map((url) => ({ text: { ...apim, url } })),
  ]) {
    assert.throws(
      () => configure(bad),
      (error: Error) => !error.message.includes(secret),
    )
    assert.deepEqual(endpoints(), [])
    assert.equal(voiceConfigured(), false)
    await assert.rejects(aiCredential('text'), /接続先/)
  }
  assert.equal(run.mock.callCount(), 0)
  assert.equal(request.mock.callCount(), 0)
})

test('外部応答やCLIのエラー詳細、認証情報の反射を公開しない', async (t) => {
  const { configure, request, run } = fixture(t)
  configure({ text, voice })
  request.mock.mockImplementation(async () =>
    Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: '送信された値 ' + secret }],
        },
      ],
    }),
  )
  await assert.rejects(complete(ai.id, '指示', '依頼'), /正常なテキスト/)
  run.mock.mockImplementation(() => {
    throw Error(secret)
  })
  await assert.rejects(
    aiCredential('voice'),
    (e: Error) => e.message.includes('認証') && !e.message.includes(secret),
  )
  assert.equal(request.mock.callCount(), 1)
})

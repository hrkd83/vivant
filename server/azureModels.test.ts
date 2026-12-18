import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import {
  advisorCredential,
  advisorModels,
  aiCredential,
  configuredDefaults,
  decisionEndpoint,
  initAIConfig,
  organizationAccess,
  textEndpoint,
  voiceConfigured,
} from './ai-config.ts'
import { cognitiveResource, foundryResource, managedToken } from './azure.ts'
import { chooseDecision } from './decision.ts'

const resource = 'approved-foundry'
const profile = {
  text: { resource, deployment: 'gpt-6-luna' },
  voice: { resource, deployment: 'gpt-live-1' },
  decision: { resource, deployment: 'decision-1-1' },
  organization: {
    text: resource + '/gpt-6-luna',
    voice: resource + '/gpt-live-1',
    sol: resource + '/gpt-6.1-sol',
  },
}

function fixture(t: TestContext) {
  const env: NodeJS.ProcessEnv = {
    VIVANT_RUNTIME: 'azure',
    VIVANT_AI_CONFIG: '',
    VIVANT_MODEL_PROFILE: JSON.stringify(profile),
    AZURE_CLIENT_ID: crypto.randomUUID(),
    IDENTITY_ENDPOINT: 'http://localhost:12356/msi/token',
    IDENTITY_HEADER: 'test-identity-secret',
  }
  t.mock.property(process, 'env', env)
  const read = t.mock.method(fs, 'readFileSync', () => {
    throw Error('local file access')
  })
  const cli = t.mock.method(childProcess, 'execFile', () => {
    throw Error('CLI access')
  })
  const request = t.mock.method(globalThis, 'fetch', async () => Response.error())
  t.after(() => {
    assert.equal(cli.mock.callCount() + read.mock.callCount(), 0)
  })
  return { env, request }
}

test('Azureでは明示した同一Foundryと配備の許可だけを受け付ける', (t) => {
  const { env, request } = fixture(t)
  initAIConfig()
  assert.deepEqual(organizationAccess(), { model: 'vivant-text', voice: true })
  assert.deepEqual(advisorModels(), ['sol'])
  assert.ok(decisionEndpoint())
  assert.equal(configuredDefaults().secretary, 'vivant-text')
  for (const changed of [
    { text: { ...profile.text, keyResourceGroup: 'local-group' } },
    { decision: { ...profile.decision, keyResourceGroup: 'local-group' } },
    { decision: { ...profile.decision, resource: 'other' } },
    { voice: { ...profile.voice, resource: 'other' } },
    { voice: { ...profile.voice, deployment: 'other' } },
    {
      voice: {
        url: 'https://other.invalid/live',
        deployment: 'live',
        keyEnv: 'VIVANT_APIM_KEY',
        keyHeader: 'api-key',
      },
    },
    { voice: undefined },
    { defaults: { secretary: 'another-route' } },
    { organization: undefined },
    { organization: { ...profile.organization, sol: 'other/gpt-6.1-sol' } },
    { organization: { ...profile.organization, sol: resource + '/wrong' } },
    { organization: { ...profile.organization, decision: resource + '/decision-1-1' } },
    { token: 'credential' },
  ]) {
    env.VIVANT_MODEL_PROFILE = JSON.stringify({ ...profile, ...changed })
    assert.throws(initAIConfig, /接続設定/)
    assert.equal(textEndpoint(), undefined)
    assert.equal(voiceConfigured(), false)
    assert.equal(decisionEndpoint(), undefined)
  }
  env.VIVANT_MODEL_PROFILE = ''
  initAIConfig()
  assert.equal(textEndpoint(), undefined)
  env.VIVANT_MODEL_PROFILE = JSON.stringify(profile)
  env.VIVANT_AI_CONFIG = '.local/dev/secrets/ai.json'
  assert.throws(initAIConfig)
  env.VIVANT_AI_CONFIG = ''
  env.VIVANT_RUNTIME = 'local-container'
  assert.throws(initAIConfig)
  assert.equal(request.mock.callCount(), 0)
})

test('UAMIはResponsesとLive・Decisionの宛先ごとに分け、短時間だけトークンを再利用する', async (t) => {
  const { env, request } = fixture(t)
  const now = Date.now()
  const time = t.mock.method(Date, 'now', () => now)
  const audiences: string[] = []
  request.mock.mockImplementation(async (url, init) => {
    const target = new URL(String(url))
    const headers = new Headers(init?.headers)
    assert.equal(init?.redirect, 'error')
    assert.ok(!headers.has('api-key'))
    if (target.protocol === 'https:') {
      assert.equal(
        target.href,
        'https://approved-foundry.services.ai.azure.com/providers/microsoft/v1/systemone',
      )
      assert.ok(!headers.has('x-identity-header'))
      assert.equal(headers.get('Authorization'), 'Bearer test-2')
      return Response.json({ model: 'microsoft-decision-1.1', answers: { effort: { choice: 'low' } } })
    }
    assert.equal(target.origin + target.pathname, env.IDENTITY_ENDPOINT)
    assert.equal(target.searchParams.get('api-version'), '2019-08-01')
    assert.equal(target.searchParams.get('client_id'), env.AZURE_CLIENT_ID)
    assert.equal(headers.get('x-identity-header'), env.IDENTITY_HEADER)
    const audience = target.searchParams.get('resource')!
    audiences.push(audience)
    return Response.json({
      resource: audience,
      token_type: 'Bearer',
      client_id: env.AZURE_CLIENT_ID,
      expires_on: String(Math.floor(Date.now() / 1000) + 120),
      access_token: 'test-' + audiences.length,
    })
  })
  initAIConfig()
  assert.deepEqual(await aiCredential('text'), {
    model: 'gpt-6-luna',
    url: 'https://approved-foundry.openai.azure.com/openai/v1/responses',
    headers: { Authorization: 'Bearer test-1' },
  })
  assert.deepEqual(await aiCredential('voice'), {
    model: 'gpt-live-1',
    url: 'https://approved-foundry.openai.azure.com/openai/v1/live/sessions',
    headers: { Authorization: 'Bearer test-2' },
  })
  const advisor = await advisorCredential('sol')
  assert.equal(advisor.model, 'gpt-6.1-sol')
  assert.deepEqual(advisor.headers, { Authorization: 'Bearer test-1' })
  const { effort } = await chooseDecision(
    { task: '年月日の書式統一' },
    { effort: { instructions: '推論強度を選ぶ。', criteria: { low: '低', high: '高' } } },
    new AbortController().signal,
  )
  assert.equal(effort, 'low')
  assert.deepEqual(audiences, [foundryResource, cognitiveResource])
  await assert.rejects(managedToken(foundryResource, AbortSignal.abort()))
  assert.equal(request.mock.callCount(), 3)
  time.mock.mockImplementation(() => now + 61000)
  assert.equal(await managedToken(foundryResource), 'test-3')
  env.AZURE_CLIENT_ID = crypto.randomUUID()
  assert.equal(await managedToken(foundryResource), 'test-4')
})

test('誤った宛先・期限・IDや認証失敗を拒否し、秘密値の反射やCLIによる再送をしない', async (t) => {
  const { env, request } = fixture(t)
  initAIConfig()
  await assert.rejects(managedToken('https://other.invalid'))
  env.IDENTITY_ENDPOINT = 'http://other.invalid/token'
  await assert.rejects(aiCredential('text'))
  env.IDENTITY_ENDPOINT = 'http://169.254.1.1/msi/token'
  assert.equal(request.mock.callCount(), 0)
  for (const response of [
    { resource: cognitiveResource },
    { client_id: crypto.randomUUID() },
    { token_type: 'basic' },
    { expires_on: 1 },
    { expires_on: 'unknown' },
    { access_token: 'invalid\nheader' },
  ]) {
    request.mock.mockImplementation(async () => Response.json({ access_token: 'test', ...response }))
    await assert.rejects(aiCredential('text'), /トークン/)
  }
  request.mock.mockImplementation(async () => {
    throw Error(env.IDENTITY_HEADER)
  })
  await assert.rejects(
    aiCredential('voice'),
    (error: Error) => !error.message.includes(env.IDENTITY_HEADER!),
  )
  const cancel = new AbortController()
  request.mock.mockImplementation(async () => {
    cancel.abort()
    return Response.json({ access_token: 'test' })
  })
  await assert.rejects(aiCredential('voice', cancel.signal))
})

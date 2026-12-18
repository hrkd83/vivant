import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { acceptLocalFoundry, envelopeDigest } from './localFoundry.ts'
import {
  aiCredential,
  advisorCredential,
  advisorModels,
  decisionCredential,
  decisionEndpoint,
  deploymentProfile,
  initAIConfig,
  installLocalFoundry,
  organizationAccess,
  readLocalFoundryKey,
  textEndpoint,
  voiceConfigured,
} from './ai-config.ts'

const route = { resource: 'foundry-local-test', keyResourceGroup: 'local-rg' }
const approved = {
  text: { ...route, deployment: 'gpt-6-luna' },
  voice: { ...route, deployment: 'gpt-live-1' },
  decision: { ...route, deployment: 'decision-1-1' },
  organization: {
    text: 'foundry-local-test/gpt-6-luna',
    voice: 'foundry-local-test/gpt-live-1',
    sol: 'foundry-local-test/gpt-6.1-sol',
  },
}
const profile = JSON.stringify(approved)
const key = 'fake-account-key-for-tests-only'
const payload = Buffer.from(JSON.stringify({ profile, key }))
const digest = envelopeDigest(payload)

test('Azure用パラメーターは配備名と既存の共有許可だけに絞り、CLIやキーは使わない', (t) => {
  const { cli } = fixture(t)
  const exported = deploymentProfile(profile)
  assert.deepEqual(exported.organization, approved.organization)
  assert.equal(exported.text.deployment, 'gpt-6-luna')
  assert.doesNotMatch(JSON.stringify(exported), /keyResourceGroup|local-rg/)
  assert.throws(() => deploymentProfile(JSON.stringify({ ...approved, secret: key })))
  assert.equal(cli.mock.callCount(), 0)
})
function fixture(t: TestContext) {
  const env: NodeJS.ProcessEnv = { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' }
  t.mock.property(process, 'env', env)
  const cli = t.mock.method(childProcess, 'execFile', () => {
    throw Error('コンテナでの認証コマンド呼び出し')
  })
  initAIConfig()
  t.after(() => {
    env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
  return { env, cli }
}

test('コンテナの接続は照合まで無効。同じFoundry内のテキスト・音声でだけ記憶を共有する', async (t) => {
  const { cli } = fixture(t)
  assert.equal(textEndpoint(), undefined)
  assert.equal(voiceConfigured(), false)
  assert.throws(() => acceptLocalFoundry(payload, '0'.repeat(64)))
  assert.equal(voiceConfigured(), false)
  acceptLocalFoundry(payload, digest)
  assert.deepEqual(organizationAccess(), { model: 'vivant-text', voice: true })
  assert.deepEqual(advisorModels(), ['sol'])
  assert.deepEqual((await aiCredential('text')).headers, { 'api-key': key })
  assert.deepEqual((await aiCredential('voice')).headers, { Authorization: 'Bearer ' + key })
  assert.equal((await advisorCredential('sol')).model, 'gpt-6.1-sol')
  assert.deepEqual((await decisionCredential(new AbortController().signal)).headers, { 'api-key': key })
  assert.ok(
    !JSON.stringify([textEndpoint(), advisorModels(), decisionEndpoint(), organizationAccess()]).includes(
      key,
    ),
  )
  await assert.rejects(readLocalFoundryKey(profile))
  assert.equal(cli.mock.callCount(), 0)
  initAIConfig()
  assert.equal(voiceConfigured(), false)
  await assert.rejects(aiCredential('text'))
})

test('別Foundry・別グループ・未許可の音声・URL・不正なキーは拒否し、元の設定を維持する', async (t) => {
  const { env, cli } = fixture(t)
  acceptLocalFoundry(payload, digest)
  for (const overrides of [
    { voice: { ...approved.voice, resource: 'other' } },
    { decision: { ...approved.decision, keyResourceGroup: 'other-group' } },
    { text: { ...approved.text, keyResourceGroup: undefined } },
    { organization: { text: approved.organization.text } },
    {
      voice: {
        deployment: 'live',
        url: 'https://other.invalid/live',
        keyHeader: 'api-key',
        keyEnv: 'VIVANT_APIM_FAKE',
      },
    },
    { text: { ...approved.text, name: key } },
  ]) {
    const raw = JSON.stringify({ ...approved, ...overrides })
    assert.throws(() => installLocalFoundry(raw, key))
  }
  for (const bad of ['', key + '\nnot-valid', 'short'])
    assert.throws(() => installLocalFoundry(profile, bad))
  const tooLong = Buffer.alloc(32769)
  assert.throws(() => acceptLocalFoundry(tooLong, envelopeDigest(tooLong)))
  assert.deepEqual((await aiCredential('voice')).headers, { Authorization: 'Bearer ' + key })
  assert.equal(cli.mock.callCount(), 0)
  env.CONTAINER_APP_NAME = 'vivant'
  assert.throws(() => acceptLocalFoundry(payload, digest))
  delete env.CONTAINER_APP_NAME
  env.VIVANT_RUNTIME = 'azure'
  assert.throws(() => acceptLocalFoundry(payload, digest))
})

import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { foundryResource, managedToken, searchResource } from './azure.ts'
import { knowledgeHealth } from './knowledgeHealth.ts'
import type { KnowledgeSyncStatus } from './knowledgeSyncStatus.ts'
import { pluginRoute } from './pluginAuth.ts'

const stem = 'test-vivant-1234567abcdef'
const organization = 'iq-' + stem
const endpoint = 'https://' + organization + '.search.windows.net'
const signal = new AbortController().signal

function setup(t: TestContext) {
  const mockToken = crypto.randomUUID()
  const env: NodeJS.ProcessEnv = {
    VIVANT_RUNTIME: 'azure',
    VIVANT_HOST: stem + '.' + crypto.randomUUID() + '.azurecontainerapps.io',
    VIVANT_KNOWLEDGE_ORGANIZATION: organization,
    VIVANT_KNOWLEDGE_ENDPOINT: endpoint,
    AZURE_CLIENT_ID: crypto.randomUUID(),
    IDENTITY_ENDPOINT: 'http://localhost:13752/msi/token',
    IDENTITY_HEADER: 'identity-fixture',
  }
  t.mock.property(process, 'env', env)
  const calls: string[] = []
  let answer = () => new Response('12')
  const identityRequests: [string | null, string | null][] = []
  t.mock.method(globalThis, 'fetch', async (url: URL | string, init: RequestInit) => {
    const target = new URL(url)
    if (target.origin === 'http://localhost:13752') {
      identityRequests.push([target.searchParams.get('resource'), target.searchParams.get('client_id')])
      return Response.json({ access_token: mockToken })
    }
    calls.push(target.href)
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + mockToken)
    assert.equal(init.body, undefined)
    return answer()
  })
  return {
    env,
    mockToken,
    identityRequests,
    calls,
    respond(next: typeof answer) {
      answer = next
    },
  }
}

test('作戦室は検索専用IDの読み取りと同期の遅延を区別し、URLや認証情報を表示しない', async (t) => {
  const { calls, identityRequests, env, mockToken } = setup(t)
  const stamp = new Date(Date.now() - 31 * 60000).toISOString()
  const sync: KnowledgeSyncStatus = {
    state: 'succeeded',
    startedAt: stamp,
    finishedAt: stamp,
    lastSucceededAt: stamp,
    total: 12,
    uploaded: 2,
    deleted: 0,
    error: null,
  }
  const result = await knowledgeHealth(async (id) => {
    assert.equal(id, organization)
    return sync
  }, signal)
  assert.ok(result.mode === 'managed')
  assert.equal(result.indexed, 12)
  assert.equal(result.delayed, true)
  assert.equal(result.sync?.uploaded, 2)
  assert.equal(result.workflow && result.consultation, true)
  assert.equal(result.restricted, false)
  assert.deepEqual(identityRequests, [[searchResource, env.AZURE_CLIENT_ID]])
  assert.deepEqual(calls, [endpoint + '/indexes/vivant-decisions/docs/$count?api-version=2024-07-01'])
  assert.ok(!JSON.stringify(result).includes(mockToken))
  assert.doesNotMatch(JSON.stringify(result), /fixture|windows.net|1234567abcdef/)
})

test('決裁だけに限定した環境では相談と業務実行の許可を別々に表示する', async (t) => {
  const { env, calls } = setup(t)
  env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify({
    mode: 'required',
    scopes: ['billing'],
    allow: [11, 13],
    consultation: true,
    workflow: false,
  })
  const status = await knowledgeHealth(async () => null, signal)
  assert.ok(status.mode === 'managed')
  assert.equal(status.restricted, true)
  assert.equal(status.consultation, true)
  assert.equal(status.workflow, false)
  assert.doesNotMatch(JSON.stringify(status), /billing|allow/)
  assert.equal(calls.length, 1)
})

test('接続失敗と空の索引は別に扱う。配備待ちや停止中は検索先に送信しない', async (t) => {
  const { respond, env, calls } = setup(t)
  const check = () => knowledgeHealth(async () => null, signal)
  for (const value of [
    new Response('Forbidden', { status: 403 }),
    new Response('<html>'),
    new Response('-1'),
  ]) {
    respond(() => value)
    const status = await check()
    assert.ok(status.mode === 'managed')
    assert.equal(status.indexed, null)
  }
  respond(() => new Response('0'))
  const empty = await check()
  assert.ok(empty.mode === 'managed')
  assert.equal(empty.indexed, 0)
  assert.equal(empty.sync, null)
  env.VIVANT_KNOWLEDGE_RETRIEVAL = '{"mode":"off"}'
  assert.deepEqual(await check(), { mode: 'off' })
  delete env.VIVANT_KNOWLEDGE_RETRIEVAL
  delete env.VIVANT_KNOWLEDGE_ENDPOINT
  assert.deepEqual(await check(), { mode: 'invalid' })
  delete env.VIVANT_KNOWLEDGE_ORGANIZATION
  assert.deepEqual(await check(), { mode: 'unconfigured' })
  assert.equal(calls.length, 4)
})

test('同期ジョブだけが別の書き込み用IDを使い、通常の検索やFoundryとは混同しない', async (t) => {
  const { env, identityRequests } = setup(t)
  const writer = crypto.randomUUID()
  env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID = writer
  await managedToken(searchResource)
  await managedToken(foundryResource)
  delete env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID
  await managedToken(searchResource)
  assert.deepEqual(identityRequests, [
    [searchResource, writer],
    [foundryResource, env.AZURE_CLIENT_ID],
    [searchResource, env.AZURE_CLIENT_ID],
  ])
  env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID = 'invalid'
  await assert.rejects(managedToken(searchResource))
})

test('手動検索や外部文書の接続先にVIVANT専用Searchを指定できない', (t) => {
  setup(t)
  const route = {
    auth: 'entra' as const,
    endpoint: endpoint.toUpperCase() + '/',
    deployment: '',
    serviceOptions: { knowledgeBase: 'company' },
  }
  assert.throws(() => pluginRoute(route, 'foundryIQ'), /専用/)
  const other = 'https://example-company.search.windows.net'
  assert.equal(pluginRoute({ ...route, endpoint: other }, 'foundryIQ').endpoint, other)
})

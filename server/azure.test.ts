import assert from 'node:assert/strict'
import test from 'node:test'
import { azureRuntime } from './azure.ts'
import { azureNames } from './azureNames.ts'
import { localOrigin } from './voice.ts'

const operator = crypto.randomUUID()
const host = 'test-vivant-1234567abcdef.sample.japaneast.azurecontainerapps.io'
const settings = {
  VIVANT_RUNTIME: 'azure',
  VIVANT_HOST: host,
  VIVANT_OPERATOR_ID: operator,
  VIVANT_TENANT_ID: crypto.randomUUID(),
  AZURE_CLIENT_ID: crypto.randomUUID(),
  VIVANT_PG_HOST: 'pg-test-vivant-1234567abcdef.postgres.database.azure.com',
  IDENTITY_ENDPOINT: 'http://localhost:12356/msi/token',
  IDENTITY_HEADER: 'local-test-only',
}

test('環境名とハイフンを含む製品名から同じ配備先の名前を導く', () => {
  const stem = 'qa1-app-one-1234567abcdef'
  const names = azureNames(stem)!
  assert.equal(names.group, 'rg-qa1-app-one-svc')
  assert.equal(names.project, 'prj-qa1-app-one')
  assert.equal(names.registry, 'acrqa1appone1234567abcdef')
  assert.equal(names.foundryAccount, 'fd-' + stem)
  const config = { ...settings, VIVANT_HOST: host.replace(host.split('.')[0], stem), VIVANT_PG_HOST: names.dbHost }
  assert.equal(azureRuntime(config)?.database.host, names.dbHost)
  assert.throws(() => azureRuntime({ ...config, VIVANT_PG_HOST: settings.VIVANT_PG_HOST }))
  for (const bad of ['dev--app', 'stage-app', 'qa-app--one', 'dev-app-', 'dev-averylongname']) {
    assert.equal(azureNames(bad + '-1234567abcdef'), undefined)
  }
})

test('Container Appsでは接続先不明、異なる環境、ローカル台帳への切替を拒否する', () => {
  assert.equal(azureRuntime({}), undefined)
  assert.throws(() => azureRuntime({ CONTAINER_APP_NAME: 'vivant' }))
  for (const k of [
    'VIVANT_HOST',
    'VIVANT_PG_HOST',
    'AZURE_CLIENT_ID',
    'VIVANT_OPERATOR_ID',
    'VIVANT_TENANT_ID',
  ])
    assert.throws(() => azureRuntime({ ...settings, [k]: '' }))
  for (const config of [
    { VIVANT_DATA: 'memory://' },
    { VIVANT_DATABASE_URL: 'postgresql://untrusted.invalid' },
    { VIVANT_PG_HOST: settings.VIVANT_PG_HOST.replace('-test-', '-dev-') },
    { VIVANT_HOST: host + '.invalid' },
  ])
    assert.throws(() => azureRuntime({ ...settings, ...config }))
})

test('各DB接続でUAMIのPostgreSQL用トークンを取得し、HTTPS経由の別サービスへ転送しない', async () => {
  const env = { ...settings }
  let calls = 0
  const { database } = azureRuntime(env, async (url, options) => {
    const target = new URL(String(url))
    assert.equal(target.origin, 'http://localhost:12356')
    assert.equal(target.searchParams.get('resource'), 'https://ossrdbms-aad.database.windows.net')
    assert.equal(target.searchParams.get('client_id'), settings.AZURE_CLIENT_ID)
    assert.equal(new Headers(options?.headers).get('x-identity-header'), env.IDENTITY_HEADER)
    assert.equal(options?.redirect, 'error')
    return Response.json({ access_token: 'test-' + ++calls, client_id: env.AZURE_CLIENT_ID })
  })!
  assert.deepEqual(database.ssl, { rejectUnauthorized: true })
  assert.equal(database.database, 'vivant')
  assert.equal(database.user, 'vivant_app')
  assert.equal(database.options, '-c search_path=vivant')
  const next = database.password
  assert.ok(typeof next === 'function')
  assert.equal(await next(), 'test-1')
  env.IDENTITY_HEADER = 'rotated'
  assert.equal(await next(), 'test-2')
  env.IDENTITY_ENDPOINT = 'https://elsewhere.invalid/token'
  await assert.rejects(async () => next())
  assert.equal(calls, 2)
})

test('Azureでは指定した利用者・ホスト・同一HTTPSオリジンだけを受け付ける', (t) => {
  const headers = { host, 'x-ms-client-principal-id': operator }
  const { permits } = azureRuntime(settings)!
  t.mock.property(process, 'env', { ...settings })
  assert.equal(permits(headers, 'GET'), true)
  assert.equal(permits(headers, 'POST'), false)
  assert.equal(permits({ host }, 'GET'), false)
  assert.equal(permits({ ...headers, 'x-ms-client-principal-id': crypto.randomUUID() }, 'GET'), false)
  assert.equal(permits({ ...headers, host: 'localhost:4317' }, 'GET'), false)
  for (const origin of [
    'http://127.0.0.1:5173',
    'https://' + host + '.invalid',
    'http://' + host,
    'https://' + host,
  ]) {
    assert.equal(permits({ ...headers, origin }, 'POST'), origin === 'https://' + host)
    assert.equal(localOrigin({ host, origin }), origin === 'https://' + host)
  }
})

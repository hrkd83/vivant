import assert from 'node:assert/strict'
import test from 'node:test'
import { runtimeConfig } from './runtime.ts'

test('Macではループバック、Composeでは専用PostgreSQLソケットを使う', () => {
  assert.deepEqual(runtimeConfig({}), { bind: '127.0.0.1', azure: undefined, dedicatedPg: undefined })
  const config = runtimeConfig({ VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  assert.equal(config.bind, '0.0.0.0')
  assert.equal(config.dedicatedPg?.host, '/var/run/postgresql')
  assert.equal(config.dedicatedPg?.user, 'vivant_app')
  assert.equal(config.dedicatedPg?.database, 'vivant')
  assert.equal(config.azure, undefined)
})

test('Container Apps上でのローカル起動や、既存の台帳・AI設定との混在を拒否する', () => {
  for (const extra of [
    { CONTAINER_APP_NAME: 'vivant' },
    { CONTAINER_APP_ENV_DNS_SUFFIX: 'example.invalid' },
    { IDENTITY_ENDPOINT: 'http://localhost/identity' },
    { VIVANT_DATABASE_URL: 'postgresql://other.invalid' },
    { VIVANT_DATA: 'memory://' },
    { VIVANT_AI_CONFIG: '.local/dev/secrets/ai.json' },
    { VIVANT_AI_CONFIG: undefined },
  ])
    assert.throws(() =>
      runtimeConfig({ VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '', ...extra }),
    )
  assert.throws(() => runtimeConfig({ VIVANT_RUNTIME: 'azure' }))
  assert.throws(() => runtimeConfig({ VIVANT_RUNTIME: 'unknown' }))
})

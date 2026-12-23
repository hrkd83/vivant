import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { probeReader, readerCredential, readerSession } from './immersiveReader.ts'
import { pluginRoute, requestURL } from './pluginRoute.ts'

const subdomain = 'test-' + crypto.randomUUID()
const endpoint = `https://${subdomain}.cognitiveservices.azure.com`
const url = endpoint + '/immersivereader/webapp/v1.0/reader'
const token = crypto.randomUUID()

function setup(t: TestContext) {
  const env = {
    AZURE_CLIENT_ID: crypto.randomUUID(),
    VIVANT_READER_CLIENT_ID: crypto.randomUUID(),
    VIVANT_READER_TENANT_ID: crypto.randomUUID(),
    VIVANT_READER_CLIENT_SECRET: crypto.randomUUID() + '+&',
    VIVANT_READER_SUBDOMAIN: subdomain,
  }
  t.mock.property(process, 'env', env)
  const send: typeof fetch = async (target, init) => {
    assert.equal(
      target,
      'https://login.microsoftonline.com/' + env.VIVANT_READER_TENANT_ID + '/oauth2/v2.0/token',
    )
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    const form = new URLSearchParams(String(init?.body))
    assert.equal(form.get('client_id'), env.VIVANT_READER_CLIENT_ID)
    assert.equal(form.get('client_secret'), env.VIVANT_READER_CLIENT_SECRET)
    assert.equal(form.get('scope'), 'https://cognitiveservices.azure.com/.default')
    return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 3600 })
  }
  const issue = t.mock.method(globalThis, 'fetch', send)
  return { env, issue }
}

test('Reader 専用の認証結果だけを一度だけ起動に使う', async (t) => {
  setup(t)
  assert.equal(requestURL(endpoint, 'immersiveReader'), url)
  assert.throws(() => pluginRoute({ endpoint, deployment: '', auth: 'key' }, 'immersiveReader'))
  const credential = await readerCredential(url)
  assert.equal(credential.model, 'azure:catalog:immersive-reader')
  assert.deepEqual(credential.headers, {})
  assert.ok(!JSON.stringify(credential).includes(token))
  assert.throws(() => readerSession({ url, headers: { Authorization: 'Bearer ' + token } }))
  assert.deepEqual(readerSession(credential), { subdomain, token })
  assert.throws(() => readerSession(credential))
})

test('別のサブドメイン・共有 ID・中断時にはトークンを要求しない', async (t) => {
  const { issue, env } = setup(t)
  await assert.rejects(readerCredential(url.replace(subdomain, 'another')))
  await assert.rejects(readerCredential(url, AbortSignal.abort()))
  env.VIVANT_READER_CLIENT_ID = env.AZURE_CLIENT_ID
  await assert.rejects(readerCredential(url))
  assert.equal(issue.mock.callCount(), 0)
})

test('Reader の接続確認は本文や認証ヘッダーを送らず、HTML の応答を確認する', async (t) => {
  setup(t)
  const auth = await readerCredential(url)
  const { signal } = new AbortController()
  await probeReader(auth, signal, async (target, init) => {
    assert.equal(target, url)
    assert.equal(init?.method, 'GET')
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    assert.deepEqual(init?.headers, { Accept: 'text/html' })
    assert.equal(init?.body, undefined)
    return new Response('<html></html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  })
  assert.throws(() => readerSession(auth))
  await assert.rejects(probeReader(await readerCredential(url), signal, async () => Response.json({})))
})

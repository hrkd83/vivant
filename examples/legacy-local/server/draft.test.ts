import assert from 'node:assert/strict'
import test from 'node:test'
import { draftEnabled, generateDraft } from './draft.ts'
import { createArticles } from './news.ts'

const settings = {
  VIVANT_AZURE_ENDPOINT: 'https://test-resource.openai.azure.com/',
  VIVANT_AZURE_KEY: 'test-key',
  VIVANT_AZURE_DEPLOYMENT: 'test-deployment',
}
const [article] = createArticles()
const content = JSON.stringify({ title: ' 見出し ', body: ' 日本語の本文。 ' })

test('未設定や不正な接続先では無効となり、公開資料もキーも送信しない', async (t) => {
  const env: NodeJS.ProcessEnv = {}
  t.mock.property(process, 'env', env)
  const send = t.mock.method(globalThis, 'fetch', async () => Response.error())
  for (const field of Object.keys(settings)) {
    Object.assign(env, settings)
    delete env[field]
    assert.equal(draftEnabled(), false)
    await assert.rejects(generateDraft(article), /接続先/)
    env[field] = '   '
    assert.equal(draftEnabled(), false)
  }
  Object.assign(env, settings)
  for (const invalid of [
    'http://test.openai.azure.com',
    'https://test.openai.azure.com.example.org',
    'https://user@test.openai.azure.com',
    'https://test.openai.azure.com@localhost',
    'https://localhost',
    'https://a.b.openai.azure.com',
    'https://test.openai.azure.com:8080',
    'https://test.openai.azure.com/path',
    'https://test.openai.azure.com?query=1',
    'https://test.openai.azure.com#fragment',
  ]) {
    env.VIVANT_AZURE_ENDPOINT = invalid
    assert.equal(draftEnabled(), false)
    await assert.rejects(generateDraft(article), /接続先/)
  }
  assert.equal(send.mock.callCount(), 0)
})

test('有効化だけでは通信せず、1回の生成依頼につき公開資料の4項目だけを送る', async (t) => {
  t.mock.property(process, 'env', { ...settings })
  const send = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] }),
  )
  assert.equal(draftEnabled(), true)
  assert.equal(send.mock.callCount(), 0)
  await assert.rejects(generateDraft({ ...article, evidence: '' }), /公開資料/)
  const input = { ...article, title: '非公開の見出し', body: '下書き', extra: '社内限定' }
  assert.deepEqual(await generateDraft(input), { title: '見出し', body: '日本語の本文。' })
  assert.equal(send.mock.callCount(), 1)
  const [endpoint, options] = send.mock.calls[0].arguments
  assert.equal(String(endpoint), settings.VIVANT_AZURE_ENDPOINT + 'openai/v1/chat/completions')
  assert.equal(options?.method, 'POST')
  assert.equal(options?.redirect, 'error')
  assert.ok(options?.signal instanceof AbortSignal)
  assert.equal(new Headers(options?.headers).get('api-key'), settings.VIVANT_AZURE_KEY)
  const body = JSON.parse(String(options?.body))
  assert.equal(body.model, settings.VIVANT_AZURE_DEPLOYMENT)
  assert.equal(body.store, false)
  assert.equal(body.response_format.json_schema.strict, true)
  assert.doesNotMatch(String(options?.body), /非公開の見出し|下書き|社内限定|test-key/)
  const { source, date, url, evidence } = article
  assert.deepEqual(JSON.parse(body.messages[1].content), { source, date, url, evidence })
})

test('通信失敗や拒否、未完成の応答は破棄し、再送や生のエラーメッセージの転送をしない', async (t) => {
  t.mock.property(process, 'env', { ...settings })
  const choices = (text: string, finish_reason = 'stop', refusal = '') =>
    Response.json({ choices: [{ finish_reason, message: { content: text, refusal } }] })
  const failures = [
    new Error('test-key'),
    new Response('test-key', { status: 429 }),
    new Response('test-key'),
    choices(content, 'length'),
    choices(content, 'stop', 'test-key'),
    choices('test-key'),
    choices(JSON.stringify({ title: '　', body: '本文' })),
    choices(JSON.stringify({ title: '見出し', body: 12 })),
    choices(JSON.stringify({ title: '見出し', body: '本文', approved: true })),
  ]
  let result: Error | Response
  const send = t.mock.method(globalThis, 'fetch', async () => {
    if (result instanceof Error) throw result
    return result
  })
  for (result of failures) {
    await assert.rejects(generateDraft(article), (error: Error) => {
      assert.doesNotMatch(error.message, /test-key/)
      assert.match(error.message, /できませんでした/)
      return true
    })
  }
  assert.equal(send.mock.callCount(), failures.length)
})

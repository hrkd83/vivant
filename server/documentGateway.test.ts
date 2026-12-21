import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { documentReceipt, gatewayDocumentResult } from './documentGateway.ts'

const origin = 'https://gateway.example.com'
const path = '/tools/documents/v1/analyze?model=prebuilt-read&pages=1-10'
const endpoint = new URL(origin + '/division/ai' + path)
const operationId = crypto.randomUUID()
const model = 'prebuilt-read'
const statusPath = '/tools/documents/v1/operations/' + operationId
const ticket = 'synthetic.' + 'x'.repeat(43)
const running = { operationId, model, status: 'running' }
const result = {
  apiVersion: '2024-11-30',
  modelId: model,
  content: '事業の目的',
  pages: [{ pageNumber: 1 }],
}

function accepted(overrides: object = {}) {
  const expiresAt = new Date(Date.now() + 60_000).toISOString()
  return Response.json(
    { ...running, ticket, statusPath, expiresAt, ...overrides },
    { status: 202, headers: { 'Retry-After': '3' } },
  )
}

function fastForward(t: TestContext) {
  const waits: number[] = []
  t.mock.method(timers, 'setTimeout', async (ms: number) => {
    waits.push(ms)
  })
  return waits
}

test('受付時のゲートウェイと前置パスを維持し、同じ認証で指定時間後に結果だけを取得する', async (t) => {
  const waits = fastForward(t)
  const receipt = await documentReceipt(endpoint, accepted())
  assert.ok(!JSON.stringify(receipt).includes(ticket))
  const credentials = { 'api-key': crypto.randomUUID() }
  let count = 0
  const send: typeof fetch = async (url, init) => {
    assert.equal(url, origin + '/division/ai' + statusPath)
    assert.equal(init?.method, 'GET')
    assert.equal(init?.signal, t.signal)
    assert.equal(init?.body, undefined)
    assert.equal(init?.redirect, 'error')
    assert.equal(init?.credentials, 'omit')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('api-key'), credentials['api-key'])
    assert.ok(headers.get('X-Core-Document-Ticket') === ticket)
    if (++count === 1) return Response.json(running, { status: 202, headers: { 'Retry-After': '5' } })
    return Response.json({ analyzeResult: result })
  }
  const data = await gatewayDocumentResult(receipt, credentials, t.signal, send, () => {})
  assert.deepEqual(data, result)
  assert.deepEqual(waits, [3000, 5000])
  assert.equal(count, 2)
  assert.ok(!Object.hasOwn(credentials, 'X-Core-Document-Ticket'))
  const direct = await documentReceipt(new URL(origin + path), accepted())
  assert.equal(direct.url, origin + statusPath)
})

test('受付のモデル、ジョブ、照会先、チケット形式、有効期限の不一致を拒否する', async () => {
  for (const change of [
    { model: 'prebuilt-layout' },
    { operationId: 'invalid', statusPath: '/tools/documents/v1/operations/invalid' },
    { operationId: crypto.randomUUID() },
    { statusPath: 'https://other.example.com' + statusPath },
    { statusPath: '//other.example.com' + statusPath },
    { statusPath: statusPath + '?page=1' },
    { status: 'completed' },
    { ticket: 'malformed' },
    { ticket: 'a'.repeat(4096) + ticket },
    { expiresAt: 'invalid' },
    { expiresAt: new Date(0).toISOString() },
  ])
    await assert.rejects(documentReceipt(endpoint, accepted(change)))
  await assert.rejects(documentReceipt(new URL(endpoint.href + '&model=prebuilt-read'), accepted()))
  await assert.rejects(documentReceipt(new URL(origin + '/unrelated'), accepted()))
  await assert.rejects(documentReceipt(endpoint, Response.json(running)))
  const broken = new Response(ticket, { status: 202, headers: { 'Content-Type': 'application/json' } })
  await assert.rejects(
    documentReceipt(endpoint, broken),
    (e) => e instanceof Error && !e.message.includes(ticket),
  )
})

test('GETの契約違反、応答内のチケット、サイズ超過では本文やチケットを返さない', async (t) => {
  fastForward(t)
  const receipt = await documentReceipt(endpoint, accepted())
  const wrong = (change: object) => Response.json({ analyzeResult: { ...result, ...change } })
  for (const response of [
    Response.json({ ...running, operationId: 'other' }, { status: 202 }),
    Response.json({ ...running, model: 'prebuilt-layout' }, { status: 202 }),
    new Response(null, { status: 410 }),
    new Response('{}', { headers: { 'Content-Type': 'text/html' } }),
    wrong({ modelId: 'prebuilt-layout' }),
    wrong({ apiVersion: 'unsupported' }),
    wrong({ pages: null }),
    wrong({ content: ticket }),
    wrong({ content: 'x'.repeat(12 * 1024 * 1024) }),
  ]) {
    await assert.rejects(
      gatewayDocumentResult(
        receipt,
        {},
        t.signal,
        async () => response,
        () => {},
      ),
      (e) => e instanceof Error && !e.message.includes(ticket),
    )
  }
})

test('待機中の中止、利用許可の取り消し、照会先の差し替えでは送信しない', async (t) => {
  const receipt = await documentReceipt(endpoint, accepted())
  const controller = new AbortController()
  t.mock.method(timers, 'setTimeout', async () => controller.abort())
  let calls = 0
  const send: typeof fetch = async () => {
    calls++
    return Response.json({ analyzeResult: result })
  }
  await assert.rejects(gatewayDocumentResult(receipt, {}, controller.signal, send, () => {}))
  await assert.rejects(
    gatewayDocumentResult(receipt, {}, t.signal, send, () => {
      throw Error('利用停止')
    }),
    /利用停止/,
  )
  const replacement = { url: 'https://other.example.com/' + operationId, ticket }
  await assert.rejects(gatewayDocumentResult(replacement, {}, t.signal, send, () => {}))
  assert.equal(calls, 0)
})

import priceFixture from './officialRatesSnapshot.json' with { type: 'json' }
import * as meterFixture from './modelRegistry.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { initAIConfig, installLocalFoundry } from './ai-config.ts'
import { ModelError } from './model.ts'
import { costScope, flushCharges, recordCharges } from './usage.ts'
import { readWebSearch, validSearchIntent } from './webSearch.ts'

const query = 'site:learn.microsoft.com 公開された新機能'
const key = 'mock-only-web-search-credential'
const route = { resource: 'test-search', keyResourceGroup: 'test' }
const call = {
  type: 'web_search_call',
  status: 'completed',
  action: { type: 'search', query: 'internal-query' },
}
const annotation = { type: 'url_citation', url: 'https://learn.microsoft.com/news', title: '公開情報' }
const message = (annotations: unknown[]) => ({
  type: 'message',
  role: 'assistant',
  status: 'completed',
  content: [{ type: 'output_text', text: '要点', annotations }],
})
const body = {
  status: 'completed',
  output: [
    { type: 'reasoning', summary: [{ text: 'private-reasoning' }] },
    { ...message([annotation]), phase: 'commentary' },
    call,
    message([annotation, annotation]),
  ],
  usage: { input_tokens: 1000, output_tokens: 500 },
  tool_usage: { web_search: { num_requests: 3 } },
}
function setup(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: { text: 'test-search/gpt-6-luna', voice: 'test-search/gpt-live-1' },
    }),
    key,
  )
  const records: Parameters<NonNullable<Parameters<typeof recordCharges>[0]>>[0][] = []
  recordCharges(async (entry) => {
    records.push(entry)
  })
  t.after(async () => {
    await flushCharges()
    recordCharges()
    initAIConfig()
  })
  return records
}

test('検索専用の独立したResponses要求は承認語だけを送り、引用とプロバイダーの請求対象件数を保つ', async (t) => {
  const priorRates = meterFixture.currentRates(),
    priorDate = meterFixture.pricedAt()
  t.after(() => meterFixture.publishRates(priorRates, priorDate))
  meterFixture.publishRates(priceFixture as import('./schema.ts').OfficialRate[], '2026-12-18')
  const records = setup(t)
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  const result = JSON.parse(
    await costScope({ target: 'private-target', reference: 'private-reference', phase: '業務実行' }, () =>
      readWebSearch(query, t.signal),
    ),
  )
  const [url, init] = request.mock.calls[0].arguments as unknown as [string, RequestInit]
  assert.equal(url, 'https://test-search.openai.azure.com/openai/v1/responses')
  assert.equal(init.redirect, 'error')
  assert.equal(init.credentials, 'omit')
  assert.equal(new Headers(init.headers).get('api-key'), key)
  const raw = String(init.body)
  assert.doesNotMatch(raw, /private-|mock-only-|test-search|previous_response_id|thread/)
  const payload = JSON.parse(raw)
  assert.deepEqual(payload.tools, [{ type: 'web_search' }])
  assert.equal(payload.tool_choice, 'required')
  assert.equal(payload.store, false)
  assert.equal(payload.input, query)
  assert.equal(result.要約, '要点')
  assert.equal(result.検索条件, query)
  assert.equal(result.検索回数, 3)
  assert.deepEqual(result.出典, [{ url: annotation.url, title: annotation.title }])
  assert.ok(Number.isFinite(Date.parse(result.取得日時)))
  assert.doesNotMatch(JSON.stringify(result), /internal-query|private-reasoning/)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(records.length, 1)
  assert.equal(records[0].webRequests, 3)
  assert.equal(records[0].target, 'private-target')
  assert.ok(records[0].yen! > 0)
  assert.doesNotMatch(JSON.stringify(records), /公開された新機能|learn.microsoft.com|mock-only-/)
})

test('件数の欠落を推測せず、出典の欠落や虚偽の検索完了、未完了・危険な引用先は受け入れない', async (t) => {
  const records = setup(t)
  const invalid = [
    ...[
      'javascript:alert(1)',
      'http://www.example.org',
      'https://alice:key@example.org',
      'https://127.0.0.1/',
      'https://intranet.local',
      'https://example.org/' + key,
    ].map((url) => [call, message([{ ...annotation, url }])]),
    [call, message([])],
    [message([annotation])],
    [{ ...call, status: 'failed' }, message([annotation])],
    [call, { ...message([annotation]), phase: 'commentary' }],
    [call, { ...message([annotation]), status: 'incomplete' }],
    [call, message([{ ...annotation, title: '' }])],
  ]
  let reply: unknown = { ...body, tool_usage: undefined }
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(reply))
  const result = JSON.parse(await readWebSearch(query))
  assert.equal(result.検索回数, null)
  assert.equal(records[0].webRequests, null)
  for (const output of invalid) {
    reply = { ...body, output }
    await assert.rejects(
      readWebSearch(query),
      (error) => error instanceof ModelError && !error.issue.includes(key),
    )
  }
  assert.equal(request.mock.callCount(), 1 + invalid.length)
  // The provider billed even the rejected outputs.
  assert.equal(records.length, 1 + invalid.length)
  assert.equal(records.at(-1)!.webRequests, 3)
})

test('展開式・改行・秘密情報や取り消し済みの検索を送信せず、HTTPエラーも再送しない', async (t) => {
  setup(t)
  const request = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('private-error', { status: 429 }),
  )
  for (const intent of [
    '',
    '  ',
    'search\nquery',
    '{{user.input}}',
    '{"data":"社内資料"}',
    'token api-key=protected',
    'someone@example.com',
  ]) {
    assert.ok(!validSearchIntent(intent))
    await assert.rejects(readWebSearch(intent), ModelError)
  }
  await assert.rejects(readWebSearch(query + ' ' + key), ModelError)
  await assert.rejects(readWebSearch(query, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(request.mock.callCount(), 0)
  await assert.rejects(
    readWebSearch(query),
    (e) => e instanceof ModelError && e.issue.includes('HTTP 429') && !e.issue.includes('private-error'),
  )
  assert.equal(request.mock.callCount(), 1)
})

test('組織のResponses接続からだけWeb検索を許可し、情報源から実行して引用と照合できる', async (t) => {
  setup(t)
  const { readSource, sourceEndpoints, matchesWebSource } = await import('./gateway.ts')
  const { webAttribution } = await import('./webOperations.ts')
  const id = 'vivant-web-search'
  assert.ok(sourceEndpoints().some((e) => e.id === id))
  assert.ok(matchesWebSource(id, query))
  const fetcher = t.mock.method(globalThis, 'fetch', async () => Response.json(body))
  await assert.rejects(readSource(id, t.signal, 'Bearer token'))
  const text = await readSource(id, t.signal, query)
  assert.deepEqual(webAttribution('公式', text), [
    { source: '公式', title: annotation.title, url: annotation.url, fetchedAt: JSON.parse(text).取得日時 },
  ])
  assert.equal(fetcher.mock.callCount(), 1)
})

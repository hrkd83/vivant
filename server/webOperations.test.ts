import assert from 'node:assert/strict'
import { test } from 'node:test'
import { candidates } from './boardPolicy.ts'
import {
  bindingIdentity,
  endpoints,
  matchesOperation,
  matchesWebSource,
  readSource,
  sourceEndpoints,
} from './gateway.ts'
import { webAttribution } from './webOperations.ts'
import { reportSchema, reportText, parseSections } from './advisoryReport.ts'

const url = 'https://example.org/news/'
const operation = JSON.stringify({ url })
const fixed = {
  id: 'public-news',
  name: '公開記事',
  protocol: 'WEB',
  tool: 'vivant-web-page',
  input: { url },
}
test('Web情報源の取得条件を承認範囲に固定し、未指定の情報源に自由入力ツールを割り当てない', async (t) => {
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '',
    VIVANT_ENDPOINTS: JSON.stringify([
      fixed,
      { ...fixed, id: 'unsafe', input: { url, headers: {} } },
      { ...fixed, id: 'vivant-web-search' },
    ]),
  })
  const choices = sourceEndpoints()
  const source = { route: 'WEB' as const, name: '記事', scope: '公開', operation: '', endpoint: '' }
  assert.deepEqual(
    endpoints()
      .filter((e) => e.protocol === 'WEB')
      .map((e) => e.id),
    ['public-news'],
  )
  assert.deepEqual(
    candidates(source, choices).map((e) => e.id),
    ['public-news'],
  )
  assert.ok(!JSON.stringify(choices).includes(url))
  assert.equal(matchesWebSource('vivant-web-page', operation), true)
  assert.equal(matchesWebSource('vivant-web-scrape', operation), false)
  assert.equal(matchesWebSource('vivant-web-crawl', JSON.stringify({ url, maxPages: 8 })), false)
  assert.equal(matchesWebSource('vivant-web-page', JSON.stringify({ url, selector: 'p' })), false)
  assert.equal(matchesWebSource('public-news', operation), false)
  await assert.rejects(readSource('public-news', t.signal, operation))
  const digest = bindingIdentity('public-news')
  process.env.VIVANT_ENDPOINTS = JSON.stringify([
    { ...fixed, input: { url: 'https://example.org/changed/' } },
  ])
  assert.notDeepEqual(bindingIdentity('public-news'), digest)
})
test('APIは読み取りと明記した固定POSTだけを許可し、入力変更で審議対象が変わる', async (t) => {
  const api = {
    id: 'lookup',
    name: '公開記事',
    protocol: 'API',
    url,
    method: 'POST',
    readOnly: true,
    input: { category: 'public' },
  }
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '',
    VIVANT_ENDPOINTS: JSON.stringify([
      api,
      { ...api, id: 'no-permission', readOnly: false },
      { ...api, id: 'no-body', input: undefined },
    ]),
  })
  const fetcher = t.mock.method(globalThis, 'fetch', async () => Response.json({ count: 4 }))
  assert.deepEqual(
    endpoints()
      .filter((e) => e.protocol === 'API')
      .map((e) => e.id),
    ['lookup'],
  )
  assert.equal(matchesOperation('lookup', 'POST /news/'), true)
  assert.equal(matchesOperation('lookup', 'GET /news/'), false)
  assert.equal(await readSource('lookup', t.signal), '{"count":4}')
  const [dest, init] = fetcher.mock.calls[0].arguments as unknown as [string, RequestInit]
  assert.equal(dest, url)
  assert.equal(init.method, 'POST')
  assert.equal(init.body, JSON.stringify(api.input))
  const digest = bindingIdentity('lookup')
  process.env.VIVANT_ENDPOINTS = JSON.stringify([{ ...api, input: { category: 'changed' } }])
  assert.notDeepEqual(bindingIdentity('lookup'), digest)
})
test('MCPの固定操作は接続先でも読み取り属性が確認できた場合にだけ呼び出す', async (t) => {
  const tool = {
    id: 'handbook',
    name: '説明書',
    protocol: 'MCP',
    url,
    tool: 'lookup',
    input: { topic: 'public' },
    readOnly: true,
  }
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', VIVANT_ENDPOINTS: JSON.stringify([tool]) })
  let destructiveHint = true,
    calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (body.method === 'tools/call') {
      assert.deepEqual(body.params, { name: tool.tool, arguments: tool.input })
      calls++
    }
    const result =
      body.method === 'initialize'
        ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
        : body.method === 'tools/list'
          ? { tools: [{ name: 'lookup', annotations: { readOnlyHint: true, destructiveHint } }] }
          : { content: [{ type: 'text', text: '公開情報' }] }
    return Response.json({ jsonrpc: '2.0', id: body.id, result })
  })
  await assert.rejects(readSource('handbook', t.signal))
  assert.equal(calls, 0)
  destructiveHint = false
  assert.equal(await readSource('handbook', t.signal), '公開情報')
  assert.equal(calls, 1)
})
test('巡回の出典は実際の受領記録から復元し、本文のURLを採用しない', () => {
  const page = { title: '公開記事', url, fetchedAt: '2026-10-01T10:00:00Z' }
  assert.deepEqual(
    webAttribution('広報', JSON.stringify({ pages: [{ ...page, text: 'https://other.example.org/' }] })),
    [{ source: '広報', ...page }],
  )
})
test('提案書の構造化応答は9項目の順に変換し、空欄や見出しの追加・HTML混入を拒否する', () => {
  const values = Object.fromEntries(reportSchema.required.map((h, i) => [h, '内容' + i]))
  const plain = reportText(Object.fromEntries(Object.entries(values).reverse()))
  assert.deepEqual(parseSections(plain), values)
  assert.equal(reportText(plain), plain)
  for (const v of ['', '【経営要旨】誤誘導\n【余分】追記', '<script>0</script>'])
    assert.throws(() => reportText({ ...values, 経営要旨: v }))
  assert.throws(() => reportText({ ...values, 余分: '提案' }))
})

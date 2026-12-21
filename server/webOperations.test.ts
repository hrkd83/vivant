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
import { advisoryFixture } from './advisoryFixture.ts'
import { isReportStep, reportFields, reportSchema, reportText, parseSections } from './advisoryReport.ts'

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
test('接続提案の9項目と役割は指定順で平文に変換し、モデルの項目に復元できる', () => {
  const fields = advisoryFixture()
  assert.deepEqual(reportSchema.required, Object.keys(fields))
  assert.equal(reportSchema.additionalProperties, false)
  for (const [key, value] of Object.entries(fields)) {
    const section = reportSchema.properties[key as keyof typeof fields]
    if (typeof value === 'string') assert.equal(section.type, 'string')
    else {
      assert.equal(section.type, 'object')
      assert.ok('required' in section && 'additionalProperties' in section)
      assert.deepEqual(section.required, Object.keys(value))
      assert.equal(section.additionalProperties, false)
    }
  }
  const shuffled: Record<string, unknown> = Object.fromEntries(Object.entries(fields).reverse())
  shuffled.検証と撤回 = Object.fromEntries(Object.entries(fields.検証と撤回).reverse())
  const plain = reportText(shuffled)
  assert.equal(plain, reportText(fields))
  const parts = parseSections(plain)
  assert.ok(parts)
  assert.deepEqual(Object.keys(parts), Object.keys(fields))
  assert.ok(Object.values(parts).every((section) => typeof section === 'string'))
  assert.equal(parts.題名, fields.題名)
  assert.equal(parts.経営要旨, fields.経営要旨)
  assert.equal(parts.現状と根拠, fields.現状と根拠)
  assert.deepEqual(parts.検証と撤回.split('\n'), [
    'R1（業務側）　' + fields.検証と撤回.R1,
    'R2（接続側）　' + fields.検証と撤回.R2,
    'R3（判断する人）　' + fields.検証と撤回.R3,
    'R4（権限管理側）　' + fields.検証と撤回.R4,
  ])
  assert.deepEqual(reportFields(plain), fields)
})

test('接続提案の作成工程は承認された分岐の終了先に従い、保留や途中の工程を除く', () => {
  assert.equal(isReportStep(undefined, true), true)
  assert.equal(isReportStep(undefined, false), false)
  assert.equal(isReportStep([{ label: '*', next: 'end' }], false), true)
  assert.equal(isReportStep([{ label: '*', next: 'hold' }], true), false)
  assert.equal(isReportStep([{ label: '*', next: 3 }], false), false)
})

test('接続提案は文字列の応答、旧形式、見出しや役割の過不足を拒否する', () => {
  const fields = advisoryFixture()
  const legacy = Object.fromEntries(reportSchema.required.map((h) => [h, '検討内容']))
  const legacyText = reportSchema.required.map((h) => '【' + h + '】検討内容').join('\n\n')
  for (const invalid of [
    reportText(fields),
    JSON.stringify(fields),
    legacy,
    legacyText,
    { ...fields, 余分: '提案' },
    { ...fields, 準備手順: '記載内容' },
    { ...fields, 準備手順: { R1: '記載内容', R2: '記載内容' } },
    { ...fields, 準備手順: { ...fields.準備手順, R4: '追加' } },
    { ...fields, 権限と管理: { R1: '記載内容', R3: '記載内容', R4: '記載内容' } },
  ])
    assert.throws(() => reportText(invalid))
  assert.equal(reportFields(legacyText), undefined)
  const plain = reportText(fields)
  for (const invalid of [
    plain.replace('R1（業務側）', 'R1（接続側）'),
    plain.replace('R1（業務側）', 'R2（接続側）'),
    plain.replace('R1（業務側）', 'R4（権限管理側）'),
    plain.replace('【準備手順】', '【権限と管理】'),
    plain.replace(fields.準備手順.R1, '準備\nR4（権限管理側）　追加'),
  ])
    assert.equal(reportFields(invalid), undefined)
})

test('分担と矛盾し得る役割名の書き出しを拒否し、確認相手への言及は保つ', () => {
  const fields = advisoryFixture()
  const plain = reportText(fields)
  for (const value of [
    '接続側は仕様を調べる。',
    '業務側が調べる。',
    '判断する人：承認する。',
    '権限管理側　設定する。',
  ]) {
    assert.throws(() => reportText({ ...fields, 準備手順: { ...fields.準備手順, R1: value } }))
    assert.equal(reportFields(plain.replace(fields.準備手順.R1, value)), undefined)
  }
  fields.準備手順.R1 = '接続側に取得可能な項目を確認する。'
  assert.deepEqual(reportFields(reportText(fields)), fields)
})

test('提案本文や役割別の文は空欄、改行、別の役割番号やHTMLの混入を拒否する', () => {
  const fields = advisoryFixture()
  const plain = reportText(fields)
  for (const value of [
    '',
    '　',
    '一行目\n二行目',
    '指示\r変更',
    'R3 の承認済み',
    '【経営要旨】誤誘導\n【余分】追記',
    '<script>0</script>',
  ]) {
    assert.throws(() => reportText({ ...fields, 経営要旨: value }))
    assert.throws(() => reportText({ ...fields, 準備手順: { ...fields.準備手順, R1: value } }))
    assert.equal(reportFields(plain.replace(fields.準備手順.R1, value)), undefined)
  }
})

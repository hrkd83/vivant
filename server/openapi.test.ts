import assert from 'node:assert/strict'
import test from 'node:test'
import { operations } from '../src/openapi.ts'

const spec = (paths: object, extra = {}) => JSON.stringify({ openapi: '3.1.0', paths, ...extra })

test('操作名は要約、操作ID、メソッドとパスの順で選び、同じ操作IDでも候補を区別する', () => {
  const input = spec(
    {
      '/items': {
        summary: 'パス全体',
        get: { summary: ' 一覧を取得 ', operationId: 'items' },
        post: { operationId: 'items', requestBody: { required: true } },
        'x-custom': { summary: '拡張項目' },
      },
      '/items/{id}': { delete: {} },
    },
    { openapi: '3.0.3' },
  )
  assert.deepEqual(operations(input), [
    { id: 'GET /items', label: '一覧を取得', method: 'GET', path: '/items', needsInput: false },
    { id: 'POST /items', label: 'items', method: 'POST', path: '/items', needsInput: true },
    {
      id: 'DELETE /items/{id}',
      label: 'DELETE /items/{id}',
      method: 'DELETE',
      path: '/items/{id}',
      needsInput: true,
    },
  ])
})

test('パスと操作の必須引数を統合し、同じ場所の同名引数だけを上書きする', () => {
  const parameter = { in: 'query', name: 'filter', required: true }
  const optional = { ...parameter, required: false }
  const choices = operations(
    spec({
      '/list': {
        parameters: [parameter],
        get: { parameters: [] },
        post: { parameters: [optional], requestBody: { required: false } },
        put: { parameters: [{ ...optional, in: 'header' }] },
      },
      '/': { options: {}, head: { parameters: [{ ...parameter, in: 'cookie' }] } },
    }),
  )
  assert.deepEqual(Object.fromEntries(choices.map((c) => [c.method, c.needsInput])), {
    GET: true,
    POST: false,
    PUT: true,
    OPTIONS: false,
    HEAD: true,
  })
})

test('全体の認証要件と操作ごとの解除、匿名の選択肢を区別する', () => {
  const security = [{ bearerAuth: [] }]
  const choices = operations(
    spec(
      {
        '/status': {
          get: {},
          post: { security: [] },
          put: { security: [...security, {}] },
          patch: { security: [{ oauth: ['update'] }] },
        },
      },
      { security },
    ),
  )
  assert.deepEqual(
    choices.map((c) => c.needsInput),
    [true, false, false, true],
  )
})

test('外部参照は取得せず、未解決の引数や本文は入力を要する候補とする', (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.error())
  const ref = { $ref: 'https://example.invalid/spec.json?key=private' }
  const choices = operations(
    spec({
      '/remote': ref,
      '/local': {
        get: { parameters: [ref] },
        post: { requestBody: { $ref: '#/components/requestBodies/record' } },
        put: ref,
      },
    }),
  )
  assert.deepEqual(
    choices.map((c) => c.method),
    ['GET', 'POST'],
  )
  assert.ok(choices.every((c) => c.needsInput))
  assert.equal(fetch.mock.callCount(), 0)
  assert.doesNotMatch(JSON.stringify(choices), /example.invalid|private|requestBodies/)
})

test('URL・クエリ・危険なパス、認証情報、例示値や説明を候補に混ぜない', () => {
  const secret = 'sensitive'
  const url = 'https://example.invalid/records?key=' + secret
  const paths = Object.fromEntries(
    [
      url,
      '//example.invalid/path',
      '/records?key=' + secret,
      '/records#fragment',
      '/a//b',
      '/../admin',
      '/a/./b',
      '/%2e%2E/admin',
      '/a\\b',
      '/a\tb',
      '/a\u202Eb',
      '/a/{id',
      '/a/{' + url + '}',
      '/<script>',
      '/a;key=' + secret,
      '/a%3Fkey%3D' + secret,
    ].map((path) => [path, { get: {} }]),
  )
  const choices = operations(
    spec(
      {
        ...paths,
        '/public': {
          get: {
            summary: url,
            operationId: 'list',
            description: secret,
            parameters: [{ name: 'q', in: 'query', example: secret }],
          },
          post: { summary: 'Bearer ' + secret, operationId: 'key=' + secret },
        },
      },
      { servers: [{ url }] },
    ),
  )
  assert.deepEqual(
    choices.map((c) => c.label),
    ['list', 'POST /public'],
  )
  assert.doesNotMatch(JSON.stringify(choices), /sensitive|example.invalid/)
})

test('不正な形式や表示可能な候補のない定義は元のデータを引用せず日本語で通知する', () => {
  for (const input of [
    'sensitive',
    'null',
    '[]',
    '{"openapi":"2.0"}',
    '{"openapi":"3.0.1"}',
    spec([]),
    spec({}),
    spec({ '/x': { get: null, post: [], trace: 'sensitive' } }),
  ]) {
    assert.throws(
      () => operations(input),
      (error: Error) => {
        assert.match(error.message, /[ぁ-ん一-龠]/)
        assert.doesNotMatch(error.message, /sensitive/)
        return true
      },
    )
  }
})

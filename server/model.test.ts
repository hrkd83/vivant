import assert from 'node:assert/strict'
import test from 'node:test'
import { Agent } from 'undici'
import { ModelError, modelText } from './model.ts'

const text = { type: 'text', text: '回答' }
const cases = {
  chat: {
    header: 'authorization',
    out: { choices: [{ finish_reason: 'stop', message: { content: '回答' } }] },
  },
  responses: {
    header: 'authorization',
    out: {
      status: 'completed',
      output: [
        { type: 'reasoning' },
        { type: 'message', role: 'assistant', content: [{ ...text, type: 'output_text' }] },
      ],
    },
  },
  messages: {
    header: 'x-api-key',
    out: { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '秘密' }, text] },
  },
  interactions: {
    header: 'x-goog-api-key',
    out: {
      status: 'completed',
      steps: [
        { type: 'thought', content: [{ ...text, text: '非公開' }] },
        { type: 'model_output', content: [text] },
      ],
    },
  },
}
for (const format of Object.keys(cases) as (keyof typeof cases)[]) {
  test(format + ' は固有の形式でテキストを送受信し、推論過程を表示しない', async (t) => {
    const { header, out } = cases[format]
    let init: RequestInit = {}
    t.mock.method(globalThis, 'fetch', async (_: string, opts: RequestInit) => {
      init = opts
      return Response.json(out)
    })
    const res = await modelText(format, 'https://example.invalid', 'm', 'mock-secret', '指示', '依頼')
    assert.equal(res, '回答')
    assert.equal(init.redirect, 'error')
    assert.match(new Headers(init.headers).get(header)!, /mock-secret/)
    const body = JSON.parse(String(init.body))
    assert.equal(body.model, 'm')
    assert.equal(
      body.system ?? body.system_instruction ?? body.instructions ?? body.messages?.[0]?.content,
      '指示',
    )
    assert.equal(body.input ?? body.messages?.at(-1)?.content, '依頼')
    assert.equal(body.tools, undefined)
    assert.ok(!String(init.body).includes('mock-secret'))
    if (format === 'responses' || format === 'interactions') assert.equal(body.store, false)
  })
}
test('不完全な回答、過大な回答、失敗の詳細は保存しない', async (t) => {
  for (const result of [
    Response.json({ status: 'incomplete' }),
    Response.json({ output: [] }),
    new Response('内部情報', { status: 401 }),
    new Response('x'.repeat(1100000)),
  ]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => result)
    await assert.rejects(
      modelText('responses', 'https://example.invalid', 'm', undefined, 's', 'u'),
      /正常なテキスト/,
    )
    mock.mock.restore()
  }
})

test('Responses の判断スキーマを他のプロトコルに送信しない', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.error())
  for (const format of ['chat', 'messages', 'interactions'] as const) {
    await assert.rejects(
      modelText(format, 'https://example.invalid', 'm', undefined, '方針', '相談', false, undefined, {
        type: 'object',
      }),
      /正常なテキスト/,
    )
  }
  assert.equal(request.mock.callCount(), 0)
})

test('通常・高推論ともに無応答の5分を超えて待ち、完了済みのタイマーを残さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finish!: () => void
  const request = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    assert.ok((init as RequestInit & { dispatcher: Agent }).dispatcher instanceof Agent)
    return new Promise<Response>((resolve) => {
      finish = () => resolve(Response.json(cases.responses.out))
    })
  })
  for (const options of [undefined, { effort: 'high', maxOutputTokens: 2048 } as const]) {
    const pending = modelText(
      'responses',
      'https://example.invalid',
      'm',
      undefined,
      's',
      'u',
      false,
      options,
    )
    const signal = request.mock.calls.at(-1)!.arguments[1]!.signal!
    t.mock.timers.tick(28 * 60_000 - 1)
    assert.equal(signal.aborted, false)
    finish()
    assert.equal(await pending, '回答')
    t.mock.timers.tick(1)
    assert.equal(signal.aborted, false)
  }
  assert.equal(request.mock.callCount(), 2)
})

test('通常・高推論ともに1回の通信だけを28分で中断して再送しない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      }),
  )
  for (const options of [undefined, { effort: 'high', maxOutputTokens: 2048 } as const]) {
    const pending = modelText(
      'responses',
      'https://example.invalid',
      'm',
      undefined,
      's',
      'u',
      false,
      options,
    )
    const signal = request.mock.calls.at(-1)!.arguments[1]!.signal!
    t.mock.timers.tick(28 * 60_000 - 1)
    assert.equal(signal.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(signal.aborted, true)
    await assert.rejects(pending, (e) => e instanceof ModelError && e.issue.includes('時間切れ'))
  }
  assert.equal(request.mock.callCount(), 2)
})

test('依頼元が中断したらすぐ通信を止め、再送しない', async (t) => {
  const owner = new AbortController()
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(cases.responses.out))
  const ask = (signal?: AbortSignal) =>
    modelText('responses', 'https://example.invalid', 'm', undefined, '指示', '依頼', false, {
      effort: 'high',
      maxOutputTokens: 2048,
      signal,
    })
  const pending = ask(owner.signal)
  owner.abort(new Error('非公開'))
  await assert.rejects(pending, /正常なテキスト/)
  assert.equal(request.mock.calls[0].arguments[1]?.signal?.aborted, true)
  await assert.rejects(ask(owner.signal), /正常なテキスト/)
  assert.equal(request.mock.callCount(), 1)
})

test('HTTP 422の個人情報保護エラーだけを識別し、応答本文や識別子を表示せず再送しない', async (t) => {
  const responses = [
    Response.json(
      { error: { code: 'PII_MASKING_DOCUMENT_REJECTED', message: '非公開' }, requestId: 'secret' },
      { status: 422 },
    ),
    Response.json({ error: { code: 'secret' } }, { status: 422 }),
    Response.json(
      { error: { code: 'PII_MASKING_DOCUMENT_REJECTED' }, text: '非公開'.repeat(2000) },
      { status: 422 },
    ),
    new Response('非公開', { status: 422, headers: { 'content-type': 'application/json' } }),
  ]
  const request = t.mock.method(globalThis, 'fetch', async () => responses.shift()!)
  for (const known of [true, false, false, false]) {
    await assert.rejects(
      modelText('responses', 'https://example.invalid', 'm', undefined, 's', 'u'),
      (e) => {
        assert.ok(e instanceof ModelError)
        assert.match(e.issue, /HTTP 422/)
        assert.equal(e.issue.includes('個人情報保護'), known)
        assert.doesNotMatch(e.issue + e.message, /非公開|secret|PII_MASKING/)
        return true
      },
    )
  }
  assert.equal(request.mock.callCount(), 4)
})

test('HTTP 422の本文が届かない場合は短い期限で読み取りを止めて状態だけを伝える', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const stream = new ReadableStream({
      start(controller) {
        init.signal!.addEventListener('abort', () => controller.error(new Error('非公開')))
      },
    })
    return new Response(stream, { status: 422, headers: { 'content-type': 'application/json' } })
  })
  const pending = modelText('responses', 'https://example.invalid', 'm', undefined, 's', 'u')
  await new Promise<void>((done) => setImmediate(done))
  t.mock.timers.tick(1000)
  await assert.rejects(
    pending,
    (e) => e instanceof ModelError && e.issue === 'モデルの接続先が HTTP 422 を返しました。',
  )
  assert.equal(request.mock.callCount(), 1)
})

test('HTTPエラーは期限を待たずに返し、再送やタイマーを残さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const request = t.mock.method(globalThis, 'fetch', async () => {
    return new Response('非公開', { status: 429, headers: { 'Retry-After': '1' } })
  })
  await assert.rejects(
    modelText('responses', 'https://example.invalid', 'm', undefined, 's', 'u'),
    (e) => e instanceof ModelError && e.issue.includes('HTTP 429') && !e.issue.includes('非公開'),
  )
  t.mock.timers.tick(28 * 60_000)
  assert.equal(request.mock.callCount(), 1)
  assert.equal(request.mock.calls[0].arguments[1]?.signal?.aborted, false)
})

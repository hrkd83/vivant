import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { createVoiceMemory, type VoiceMemoryState } from '../src/voiceMemory.ts'

const ok = () => Response.json({ ok: true })
const scope = { model: 'model', target: 'task', epoch: 3 }

function fixture(t: TestContext, respond: () => Response | Promise<Response> = ok) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(path, '/api/memory')
    requests.push(init)
    return respond()
  })
  const states: VoiceMemoryState[] = []
  const memory = createVoiceMemory({ ...scope, onChange: (state) => states.push(state) })
  const body = (i: number) => JSON.parse(String(requests[i].body))
  async function advance(ms: number) {
    t.mock.timers.tick(ms)
    await settle()
  }
  return { memory, requests, body, advance, state: () => states.at(-1) }
}

test('同じ話者の連続する字幕だけをまとめ、到着順のまま定期保存して終了を通知する', async (t) => {
  const f = fixture(t)
  f.memory.append('user', '最初')
  f.memory.append('user', 'の発言')
  f.memory.append('assistant', 'はい')
  f.memory.append('user', '続き')
  assert.equal(f.state()?.pending, 3)
  await f.advance(1500)
  const first = f.body(0)
  assert.deepEqual(first, {
    action: 'append',
    ...scope,
    session: first.session,
    final: false,
    entries: [
      { index: 0, role: 'user', text: '最初の発言' },
      { index: 1, role: 'assistant', text: 'はい' },
      { index: 2, role: 'user', text: '続き' },
    ],
  })
  assert.match(first.session, /^[a-f0-9-]{36}$/)
  assert.equal(new Headers(f.requests[0].headers).get('X-Vivant-External'), 'confirmed')
  assert.deepEqual(f.state(), { pending: 0, error: '', version: 1 })
  f.memory.finish()
  assert.equal(f.requests[1].keepalive, true)
  assert.deepEqual(f.body(1), { ...first, entries: [], final: true })
  assert.equal(f.state()?.pending, 1)
  await settle()
  assert.deepEqual(f.state(), { pending: 0, error: '', version: 2 })
})

test('文字の途中で分割せず、1件1000文字・1回8件以内で全て保存する', async (t) => {
  const f = fixture(t)
  const text = '声'.repeat(999) + '🎤' + '字'.repeat(8100)
  f.memory.append('assistant', text)
  f.memory.finish()
  await settle()
  const chunks = [...f.body(0).entries, ...f.body(1).entries]
  assert.equal(f.body(0).entries.length, 8)
  assert.equal(f.body(0).final, false)
  assert.equal(f.body(1).final, true)
  assert.equal(chunks.map((e) => e.text).join(''), text)
  assert.ok(chunks.every((e, i) => e.index === i && e.text.length <= 1000 && e.text.isWellFormed()))
})

test('応答待ちで中断した通話は未確認の発言番号を変えずに即座に送信し、古い応答は無視する', async (t) => {
  let complete!: (r: Response) => void
  let calls = 0
  const f = fixture(t, () =>
    ++calls === 1
      ? new Promise<Response>((resolve) => {
          complete = resolve
        })
      : ok(),
  )
  f.memory.append('user', '前半')
  await f.advance(1500)
  f.memory.append('user', '後半')
  assert.equal(f.state()?.pending, 2)
  f.memory.finish()
  assert.equal(f.requests[1].keepalive, true)
  assert.deepEqual(f.body(1), {
    ...f.body(0),
    final: true,
    entries: [...f.body(0).entries, { index: 1, role: 'user', text: '後半' }],
  })
  await settle()
  complete(new Response(null, { status: 503 }))
  await f.advance(5000)
  assert.equal(f.requests.length, 2)
  assert.deepEqual(f.state(), { pending: 0, error: '', version: 1 })
})

test('保存の自動再試行を制限し、手動再試行でも発言番号を変えない', async (t) => {
  let offline = true
  const f = fixture(t, () => (offline ? new Response(null, { status: 503 }) : ok()))
  f.memory.append('user', '要件')
  f.memory.finish()
  await settle()
  await f.advance(1000)
  await f.advance(3000)
  await f.advance(30_000)
  assert.equal(f.requests.length, 3)
  assert.equal(f.state()?.pending, 1)
  assert.ok(f.state()?.error)
  offline = false
  f.memory.retry()
  await settle()
  assert.equal(f.requests.length, 4)
  assert.equal(new Set(f.requests.map((r) => r.body)).size, 1)
  assert.deepEqual(f.state(), { pending: 0, error: '', version: 1 })
})

test('消去済みの会話や字幕がない通話は再送しない', async (t) => {
  const f = fixture(t, () => new Response(null, { status: 409 }))
  createVoiceMemory({ ...scope, onChange: () => {} }).finish()
  assert.equal(f.requests.length, 0)
  f.memory.append('user', '消去前')
  await f.advance(1500)
  f.memory.append('user', '消去後')
  f.memory.finish()
  f.memory.retry()
  await f.advance(10_000)
  assert.equal(f.requests.length, 1)
  assert.equal(f.state()?.pending, 0)
  assert.ok(f.state()?.error)
})

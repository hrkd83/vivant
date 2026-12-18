import assert from 'node:assert/strict'
import test from 'node:test'
import type { Command } from './schema.ts'
import { cancelCommand, submitCommand } from '../src/commandRequest.ts'

const drain = () => new Promise<void>((resolve) => setImmediate(resolve))
const command: Command = { action: 'run', target: 'job', text: '社内資料' }
const dashboard = { seq: 7, state: { assignments: [] } }
const receipt = (requestId: string) => Response.json({ requestId }, { status: 202 })

test('外部処理の非同期受付を希望し、通常の応答には追加照会しない', async (t) => {
  const requests: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, '/api/command')
    requests.push(options)
    return Response.json(dashboard)
  })
  const commands: Command[] = [
    command,
    { action: 'chat', model: 'model', text: '質問' },
    { action: 'design', target: 'job', model: 'model' },
    { action: 'nameTeam', target: 'job' },
    { action: 'nameJob', target: 'job' },
    { action: 'newThread' },
  ]
  for (const item of commands) {
    const id = crypto.randomUUID()
    const long = item.action !== 'newThread'
    const result = await submitCommand(item, 6, id, long, () => assert.fail())
    const request = requests.at(-1)!
    const headers = new Headers(request.headers)
    assert.equal(request.signal, undefined)
    assert.equal(headers.get('Prefer'), long ? 'respond-async' : null)
    assert.equal(headers.get('X-Vivant-External'), long ? 'confirmed' : null)
    assert.deepEqual(JSON.parse(String(request.body)), { ...item, expectedSeq: 6, requestId: id })
    assert.deepEqual(result, dashboard)
  }
  assert.equal(requests.length, commands.length)
})

test('長い業務と同時チャットでは処理ごとに受付番号だけを照会し、中止を他の処理へ波及させない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const job = crypto.randomUUID()
  const chat = crypto.randomUUID()
  const history: string[] = []
  let stopped = false
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.method, 'POST')
    assert.equal(new Headers(options.headers).get('X-Vivant'), 'local')
    const body = JSON.parse(String(options.body))
    const id = body.requestId
    history.push(path + '/' + id)
    if (path === '/api/command') return receipt(id)
    assert.deepEqual(body, { requestId: id })
    if (path === '/api/command/cancel') {
      assert.equal(id, job)
      stopped = true
      return Response.json({ ok: true })
    }
    assert.equal(path, '/api/command/status')
    if (!stopped) return receipt(id)
    return id === job
      ? Response.json({ error: '業務を中止しました。' }, { status: 409 })
      : Response.json(dashboard)
  })
  const accepted = t.mock.fn()
  const work = assert.rejects(submitCommand(command, 6, job, true, accepted), /業務を中止/)
  const reply = submitCommand(
    { action: 'chat', model: 'model', text: '進捗を教えて' },
    7,
    chat,
    true,
    accepted,
  )
  await drain()
  t.mock.timers.tick(2499)
  await drain()
  assert.equal(history.length, 2)
  t.mock.timers.tick(1)
  await drain()
  assert.equal(history.length, 4)
  await cancelCommand(job)
  t.mock.timers.tick(2500)
  await work
  assert.deepEqual(await reply, dashboard)
  assert.equal(accepted.mock.callCount(), 2)
  assert.deepEqual(history, [
    '/api/command/' + job,
    '/api/command/' + chat,
    '/api/command/status/' + job,
    '/api/command/status/' + chat,
    '/api/command/cancel/' + job,
    '/api/command/status/' + job,
    '/api/command/status/' + chat,
  ])
})

test('受付番号の不一致や照会の通信障害で依頼を自動再送しない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const id = crypto.randomUUID()
  const attempts: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    attempts.push(path)
    if (attempts.length === 1) return receipt(crypto.randomUUID())
    if (path === '/api/command') return receipt(id)
    throw Error('通信障害')
  })
  await assert.rejects(submitCommand(command, 6, id, true, () => assert.fail()))
  const current = assert.rejects(
    submitCommand(command, 6, id, true, () => {}),
    /通信障害/,
  )
  await drain()
  t.mock.timers.tick(2500)
  await current
  assert.deepEqual(attempts, ['/api/command', '/api/command', '/api/command/status'])
})

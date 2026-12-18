// One disposable ledger and one slow loopback model. No cloud credentials,
// production endpoints or existing application data are read by this test.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { openLedger } from '../server/ledger.ts'
import { approvedFixture, fixtureNarrative } from './fixtures/board.ts'
import { initial } from '../server/platform.ts'

const directory = await mkdtemp(join(tmpdir(), 'vivant-long-'))
const dir = join(directory, 'db')
const target = crypto.randomUUID()
const long = process.argv.includes('--five-minutes')
const wait = long ? 310_000 : 12_000
const model = { id: 'sim', name: '試験', protocol: 'LLM', url: 'https://model.invalid/chat', model: 'sim' }
let calls = 0,
  disconnected = false
const provider = createServer(async (req, res) => {
  req.resume()
  const count = ++calls
  if (count === 2) {
    res.once('close', () => {
      disconnected = true
    })
    return
  }
  assert.equal(count, 1)
  console.log('模擬モデルに到達。応答ヘッダーを返さず待機中', wait / 1000, '秒')
  await sleep(wait)
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(
    JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '処理完了' } }],
    }),
  )
})
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
let app
try {
  const db = await openLedger({ dir })
  const saved = process.env.VIVANT_ENDPOINTS
  try {
    process.env.VIVANT_ENDPOINTS = JSON.stringify([model])
    const employees = await db.directory.list()
    await db.change('init', 0, () => {
      const entry = initial()
      entry.state.narrative = fixtureNarrative
      entry.state.assignments.push(
        approvedFixture(
          {
            id: target,
            brief: '一覧作成',
            outcome: '一覧',
            rules: '確認後に使用',
            sources: [{ name: '手入力', scope: '本文', route: 'manual', endpoint: '', operation: '' }],
            approved: false,
            model: model.id,
            steps: [{ role: '担当', instruction: '入力を整理する' }],
            discussion: [],
            results: [],
          },
          employees,
        ),
      )
      return entry
    })
  } finally {
    if (saved === undefined) delete process.env.VIVANT_ENDPOINTS
    else process.env.VIVANT_ENDPOINTS = saved
    await db.close()
  }
  const endpoint = await listen(provider)
  const hook = join(directory, 'model.mjs')
  await writeFile(
    hook,
    `
    const request=globalThis.fetch
    globalThis.fetch=(url,init)=>{
      if (/^(file|data):/.test(String(url?.url??url))) return request(url,init)
      if (String(url)!=='https://model.invalid/chat') throw Error('unexpected endpoint')
      return request('${endpoint}',init)
    }`,
  )
  const probe = createServer()
  const origin = await listen(probe)
  await new Promise((resolve) => probe.close(resolve))
  app = spawn(process.execPath, ['--import', hook, 'server/main.ts'], {
    cwd: new URL('../', import.meta.url),
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: process.env.PATH,
      PORT: new URL(origin).port,
      VIVANT_DATA: dir,
      VIVANT_AI_CONFIG: '',
      VIVANT_ENDPOINTS: JSON.stringify([model]),
    },
  })
  await once(app.stdout, 'data', { signal: AbortSignal.timeout(30000) })
  async function post(path, data) {
    const r = await fetch(origin + '/api/command' + path, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Vivant': 'local',
        'X-Vivant-External': 'confirmed',
        Prefer: 'respond-async',
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(20000),
    })
    return { status: r.status, body: await r.json() }
  }
  const state = async () => await (await fetch(origin + '/api/state')).json()
  async function submit() {
    const requestId = crypto.randomUUID()
    const { status, body } = await post('', {
      action: 'run',
      text: '会議メモ',
      target,
      requestId,
      expectedSeq: (await state()).seq,
    })
    assert.equal(status, 202, JSON.stringify(body))
    assert.deepEqual(body, { requestId })
    assert.equal((await post('/status', body)).status, 202)
    assert.equal((await state()).state.active.id, requestId)
    return body
  }
  const receipt = await submit()
  console.log('202受付後に同じ処理を状態照会。再送なし')
  const started = Date.now()
  let answer
  do {
    assert.ok(Date.now() - started < wait + 15000)
    await sleep(1000)
    answer = await post('/status', receipt)
  } while (answer.status === 202)
  assert.equal(answer.status, 200, JSON.stringify(answer.body.error))
  assert.equal(answer.body.state.assignments[0].results[0].steps[0].output, '処理完了')
  assert.equal(calls, 1)
  console.log('待機後に結果を1件だけ保存')
  const second = await submit()
  assert.equal((await post('/cancel', receipt)).status, 409)
  assert.equal((await post('/cancel', second)).status, 200)
  for (let i = 0; i < 100 && (!disconnected || (await state()).state.active); i++) await sleep(100)
  assert.equal(disconnected, true)
  assert.equal((await post('/status', second)).status, 422)
  assert.equal((await state()).state.assignments[0].results.length, 1)
  assert.equal(calls, 2)
  console.log('別の実行を明示中止し、モデル接続の終了、実行枠の解放、再送なしを確認')
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    const exit = once(app, 'exit')
    app.kill('SIGTERM')
    await exit
  }
  provider.close()
  provider.closeAllConnections()
  await rm(directory, { recursive: true, force: true })
}

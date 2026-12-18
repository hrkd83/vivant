// 明示的に実行する公開RSSの接続試験。演習側で実行し、同じ一時DBの通常側は変更しない。
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, ['server/main.ts'], {
  cwd: new URL('../', import.meta.url),
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    VIVANT_LEGACY_PORT: String(port),
    VIVANT_LEGACY_DATA: 'memory://',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const onExit = once(server, 'exit')
try {
  const output = await Promise.race([
    once(server.stdout, 'data', { signal: AbortSignal.timeout(25000) }),
    onExit,
  ])
  assert.ok(String(output[0]).includes(origin))
  async function readState(demo) {
    const r = await fetch(origin + (demo ? '/api/demo/state' : '/api/state'), {
      signal: AbortSignal.timeout(6000),
      redirect: 'error',
    })
    assert.equal(r.status, 200)
    const snapshot = await r.json()
    assert.equal(snapshot.demo, demo)
    assert.equal(snapshot.draftEnabled, false)
    return snapshot
  }
  async function command(seq, cmd, status = 200) {
    const r = await fetch(origin + '/api/demo/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local' },
      body: JSON.stringify({ requestId: crypto.randomUUID(), expectedSeq: seq, ...cmd }),
      signal: AbortSignal.timeout(20000),
      redirect: 'error',
    })
    const body = await r.json()
    assert.equal(r.status, status, body.error)
    if (r.ok) assert.equal(body.demo, true)
    return body
  }
  const normal = await readState(false)
  const demo = await readState(true)
  assert.equal(normal.state.company, '')
  for (const key of ['teams', 'articles', 'incidents', 'lessons']) assert.deepEqual(normal.state[key], [])
  const batch = await command(demo.seq, { action: 'morning' })
  assert.equal(batch.draftEnabled, false)
  const { state } = batch
  assert.equal(state.lastRun.newsOK, true, state.lastRun.news)
  assert.equal(state.lastRun.securityOK, true)
  assert.equal(state.incidents.length, 3)
  const press = state.articles.filter((a) => a.id.startsWith('feed-'))
  assert.ok(press.length > 0 && press.length <= 5)
  assert.ok(press.every((a) => a.needsWriting && !a.approved))
  const pick = press[0]
  const item = { target: pick.id, revision: pick.revision }
  await command(batch.seq, { ...item, action: 'approve' }, 422)
  const edit = await command(batch.seq, {
    ...item,
    action: 'edit',
    title: '動作確認用の下書き',
    body: '公開元の説明を確認してください。',
  })
  await command(batch.seq, { ...item, action: 'approve' }, 409)
  const ok = await command(edit.seq, { ...item, action: 'approve', revision: pick.revision + 1 })
  assert.ok(ok.state.articles.find((a) => a.id === pick.id).approved)
  assert.deepEqual(await readState(false), normal, '演習のRSS取得や承認が通常台帳に影響しました')
  assert.deepEqual(await readState(true), ok)
  console.log(
    '一括実行、原稿の編集と承認、古い版の拒否を確認',
    state.lastRun,
    [...new Set(press.map((a) => a.source))],
    state.engine,
  )
} finally {
  if (server.exitCode === null) server.kill('SIGTERM')
  await onExit
}

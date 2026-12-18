import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { rendererService, sandboxArgs } from './web-renderer.mjs'
import { render, validateInput, encodeOutput, maxResponse } from './web-renderer-worker.mjs'

const fixture = {
  url: 'https://renderer.example/news',
  network: 'deny',
  html: `<main id="result">unchanged</main><script src="/app.js"></script>
  <script>
    const mark=(key,value)=>document.querySelector('main').setAttribute(key,value)
    try {document.cookie='unsafe=1';mark('data-cookie',document.cookie ? 'available':'empty')}catch{mark('data-cookie','blocked')}
    try {localStorage.setItem('k','v');mark('data-storage','available')}catch{mark('data-storage','blocked')}
    fetch('/not-supplied').then(()=>mark('data-request','delivered')).catch(()=>mark('data-request','blocked'))
  </script>`,
  scripts: [
    {
      url: 'https://renderer.example/app.js',
      text: 'document.querySelector("main").textContent="表示しました"',
    },
  ],
}

test('Chromiumで渡された同一サイトのスクリプトだけを再生し、通信・Cookie・ストレージを拒否', async () => {
  const { html } = JSON.parse(await render(fixture))
  const main = html.match(/<main [^>]*>[^<]*<\/main>/)?.[0] ?? ''
  assert.match(main, /表示しました/)
  for (const key of ['cookie', 'storage', 'request'])
    assert.match(main, new RegExp('data-' + key + '="blocked"'))
})

test('隔離に失敗した場合の緩和オプションやキーを渡さず、入力上限と出力上限を守る', () => {
  const args = sandboxArgs()
  for (const flag of [
    '--unshare-net',
    '--unshare-pid',
    '--unshare-user',
    '--die-with-parent',
    '--clearenv',
    '--new-session',
  ])
    assert.ok(args.includes(flag))
  for (const flag of ['--bind', '--share-net', '--no-sandbox', 'VIVANT_WEB_RENDERER_KEY'])
    assert.ok(!args.includes(flag))
  assert.ok(!args.includes(process.cwd()))
  assert.throws(() => rendererService('short'))
  for (const invalid of [
    { url: 'file:///private/test' },
    { url: 'http://renderer.example/' },
    { url: 'https://127.0.0.1/' },
    { network: 'allow' },
    { extra: true },
    { cookies: 'value' },
    { html: 'a'.repeat(4 * 1024 * 1024 + 1) },
    { scripts: [{ url: 'https://foreign.example/main.js', text: '1' }] },
    { scripts: [{ url: 'https://renderer.example/main.js', text: 'a'.repeat(512 * 1024 + 1) }] },
    { scripts: [...fixture.scripts, ...fixture.scripts] },
  ])
    assert.throws(() => validateInput({ ...fixture, ...invalid }))
  assert.throws(() => encodeOutput('x'.repeat(maxResponse)))
})

test('ローカル専用レンダラは認証・形式・同時実行数を検証し、認証情報や内部エラーを転送しない', async (t) => {
  const key = 'synthetic-renderer-key-000000000000'
  const started = Promise.withResolvers(),
    finish = Promise.withResolvers()
  let forwarded
  const server = rendererService(key, async (input) => {
    forwarded = input
    if (input.html === 'fail') throw Error('private failure')
    started.resolve()
    await finish.promise
    return encodeOutput('<p>done</p>')
  })
  server.listen(0, '127.0.0.1')
  t.after(() => {
    finish.resolve()
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const post = (body = fixture, headers = {}) =>
    fetch('http://127.0.0.1:' + server.address().port + '/render', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  assert.equal((await post(fixture, { authorization: 'wrong', Authorization: 'wrong' })).status, 401)
  assert.equal((await post(fixture, { cookie: 'forbidden' })).status, 415)
  assert.equal((await post({ ...fixture, network: 'allow' })).status, 400)
  assert.equal(forwarded, undefined)
  const pending = post()
  await started.promise
  assert.deepEqual(forwarded, fixture)
  assert.equal((await post()).status, 429)
  finish.resolve()
  assert.deepEqual(await (await pending).json(), { html: '<p>done</p>' })
  const failure = await post({ ...fixture, html: 'fail' })
  assert.equal(failure.status, 502)
  assert.deepEqual(await failure.json(), {})
})

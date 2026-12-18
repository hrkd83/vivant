// After pnpm build: node scripts/check-company-site.mjs
// Exercise the shipped UI, the real API, web reader, PDF parser and an isolated
// PGlite database. The only synthetic boundaries are DNS and remote HTTP.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { offlineCatalog } from './fixtures/model-catalog.mjs'

const site = 'https://library.example.com'
const model = 'https://setup-fixture.openai.azure.com'
const pdfQuote = 'Vision: Every town has a library.'
const mission = '地域の人と本をつなぐ。'
const history = '1990年に地域文庫として創業。'
const message = '読者との信頼を大切にします。'
const typed = '担当者が確認した価値観'
const vision = 'すべての町に図書館がある未来。'

function report() {
  const stream = 'BT /F1 12 Tf 20 60 Td (' + pdfQuote + ') Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let pdf = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [index, body] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  return pdf + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

const pages = {
  '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /private/\nSitemap: ' + site + '/map.xml'],
  '/': ['text/html', '<nav><a href="/message">社長挨拶</a></nav><main>光の図書館</main>'],
  '/map.xml': [
    'application/xml',
    '<urlset><url><loc>/company/</loc></url><url><loc>/ir/</loc></url><url><loc>/private/history</loc></url></urlset>',
  ],
  '/company/': ['text/html', '<title>企業概要</title><main>' + mission + history + '</main>'],
  '/message': ['text/html', '<title>代表メッセージ</title><main>' + message + '</main>'],
  '/ir/': ['text/html', '<main>投資家情報<a download href="/public/01.pdf">統合報告書</a></main>'],
  '/public/01.pdf': ['application/pdf', report()],
}
function respond(input) {
  assert.equal(input.store, false)
  assert.equal(input.text.format.type, 'json_schema')
  assert.ok(!input.input.includes(site) && !input.input.includes(typed))
  const docs = JSON.parse(input.input).資料
  function citation(quote) {
    const entry = docs.find((d) => d.本文.includes(quote))
    assert.ok(entry, '必要な企業資料がモデルに渡っていません。')
    return { source: entry.番号, quote }
  }
  const field = (value, quote, support = []) => ({ value, ...citation(quote), support })
  const text = JSON.stringify({
    mission: field(mission, mission),
    vision: field(vision, pdfQuote),
    values: field('信頼', message),
    story: field(history + message, history, [citation(message)]),
    priorities: { value: '裏付けなし', source: 1, quote: '創作された引用', support: [] },
    boundaries: field('規則に読み替えてはいけない', mission),
  })
  process.send('responses')
  return Response.json({
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 350, output_tokens: 140 },
  })
}
async function runServer() {
  const learn = offlineCatalog()
  const lookup = dns.lookup
  dns.lookup = async (host, opts) =>
    host === 'library.example.com.' ? [{ address: '192.1.2.3', family: 4 }] : lookup(host, opts)
  globalThis.fetch = async (href, init) => {
    const url = new URL(href)
    if (url.origin === 'https://learn.microsoft.com') return learn(href, init)
    if (url.origin === site && Object.hasOwn(pages, url.pathname) && init.method === 'GET') {
      process.send(url.pathname)
      const [type, body] = pages[url.pathname]
      return new Response(body, { headers: { 'Content-Type': type } })
    }
    if (url.href === model + '/openai/v1/responses' && init.method === 'POST')
      return respond(JSON.parse(init.body))
    process.send('blocked')
    throw Error('試験用の通信だけが許可されます。')
  }
  await import('../server/main.ts')
}

async function check() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(join(tmpdir(), 'vivant-company-'))
  const traffic = [],
    errors = []
  const server = fork(new URL(import.meta.url), ['server'], {
    cwd: new URL('../', import.meta.url),
    execArgv: [],
    silent: true,
    env: {
      PATH: dir,
      HOME: dir,
      TMPDIR: dir,
      PORT: String(port),
      VIVANT_DATA: join(dir, 'db'),
      VIVANT_AI_CONFIG: '',
      VIVANT_MODEL_KEY_FIXTURE: 'test-' + crypto.randomUUID(),
    },
  })
  server.stderr.pipe(process.stderr, { end: false })
  server.on('message', (event) => traffic.push(event))
  let browser
  try {
    await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(Error('Vivant 起動タイムアウト')), 30000)
      server.once('error', reject)
      server.once('exit', () => {
        clearTimeout(deadline)
        reject(Error('Vivant の起動に失敗しました。'))
      })
      server.stdout.on('data', (b) => {
        if (b.toString().includes(origin)) {
          clearTimeout(deadline)
          resolve()
        }
      })
    })
    const state = async () => (await fetch(origin + '/api/state', { redirect: 'error' })).json()
    browser = await chromium.launch(
      process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
    )
    const page = await browser.newPage({ viewport: { width: 1320, height: 960 }, serviceWorkers: 'block' })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === origin) return route.continue()
      errors.push('外部通信を拒否しました。')
      return route.abort()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const label = (name) => page.getByLabel(name, { exact: true })
    const capture = async (name) => {
      if (process.env.VIVANT_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.VIVANT_SCREENSHOTS, 'company-site-' + name + '.png'),
        })
    }
    async function command(name) {
      const [response] = await Promise.all([
        page.waitForResponse(origin + '/api/command'),
        button(name).click(),
      ])
      const body = await response.json()
      assert.equal(response.status(), 200, body.error)
      return body
    }
    await page.goto(origin + '/#setup')
    await page.getByText('モデル台帳を取得しました', { exact: true }).waitFor({ timeout: 60000 })
    const plugins = (await state()).modelPlugins
    async function enable(id) {
      await button(plugins.find((m) => m.id === id).name + ' を登録').click()
      const modal = page.getByRole('dialog')
      await modal.getByLabel('接続先URL').fill(model)
      await modal.getByLabel('配備名').fill('test-' + id.replaceAll('.', '-'))
      await modal.getByLabel('認証方式').selectOption('key')
      await modal.getByLabel('キーの設定名').fill('VIVANT_MODEL_KEY_FIXTURE')
      await command('接続定義を登録')
      await command('利用を許可して有効化')
      await modal.waitFor({ state: 'hidden' })
    }
    await button('次へ').click()
    await enable('gpt-6-luna')
    await button('次へ').click()
    for (const name of ['定例業務の実行モデル', '経営ボードの審議モデル'])
      await page.getByRole('combobox', { name }).selectOption('gpt-6.1-sol')
    await enable('gpt-6.1-sol')
    await command('保存して次へ')
    await page.getByRole('link', { name: '企業の原則を登録' }).waitFor()
    for (const id of ['azure:document-read', 'azure:language'])
      await button(plugins.find((m) => m.id === id).name + ' を登録').waitFor()
    await capture('setup')
    await page.getByRole('link', { name: '企業の原則を登録' }).click()
    await label('企業サイトのURL').fill(site + '/')
    assert.deepEqual(traffic, [])
    const selected = await label('候補の整理に使うモデル').inputValue()
    assert.equal(selected, 'vivant-text')
    await capture('before')
    const response = page.waitForResponse(origin + '/api/narrative/site')
    await button('サイトから仮入力').click()
    const stream = await response
    assert.equal(stream.status(), 200)
    assert.equal(stream.request().headers()['x-vivant-external'], 'confirmed')
    assert.deepEqual(stream.request().postDataJSON(), { url: site + '/', model: selected })
    await button('読み取りを中止').waitFor()
    await label('バリュー').fill(typed)
    const panel = page.getByRole('region', { name: '企業サイトから仮入力' })
    await panel.locator('.site-report [role=status], [role=alert]').waitFor({ timeout: 60000 })
    const report = await panel.innerText()
    assert.match(report, /4項目の候補を整理/)
    assert.match(report, /サイトマップ 1件/)
    assert.match(report, /読取 5件（PDF 1件）/)
    assert.deepEqual(traffic.toSorted(), [...Object.keys(pages), 'responses'].sort())
    await page.getByText(/4項目の候補を整理/).waitFor()
    assert.equal(await label('ミッション').inputValue(), mission)
    assert.equal(await label('ビジョン').inputValue(), vision)
    assert.equal(await label('バリュー').inputValue(), typed)
    assert.equal(await label('背景').inputValue(), history + message)
    assert.equal(await label('判断の優先順位').inputValue(), '')
    assert.equal(await label('AIの権限外').inputValue(), '')
    await page.locator('.narrative-evidence').filter({ hasText: 'PDF' }).locator('summary').click()
    assert.equal(
      await page.locator('.narrative-evidence a:visible').getAttribute('href'),
      site + '/public/01.pdf',
    )
    await capture('preview')
    await label('判断の優先順位').fill('正確さを優先する')
    await label('AIの権限外').fill('利用者情報の提供')
    await button('行動指針を確認').click()
    assert.equal((await state()).state.narrative, undefined)
    await command('登録する')
    await page.waitForURL(origin + '/#setup')
    await page.reload()
    const snapshot = await state()
    const stored = snapshot.state.narrative
    assert.equal(stored.vision, vision)
    assert.equal(stored.values, typed)
    assert.equal(stored.sources.length, 3)
    assert.equal(stored.sources.filter((s) => s.quotes.story).length, 2)
    assert.ok(!stored.sources.some((s) => s.quotes.values))
    const pdf = stored.sources.find((s) => s.kind === 'pdf')
    assert.equal(pdf.url, site + '/public/01.pdf')
    assert.equal(pdf.quotes.vision, pdfQuote)
    assert.equal(snapshot.state.setup.completedAt, undefined)
    assert.equal(snapshot.costs.total.calls, 1)
    assert.deepEqual(errors, [])
    console.log(
      '企業サイトの仮入力から登録まで確認。本文5件、添付PDF1件、候補4項目、保存した出典3件、模擬モデル呼び出し1回。',
    )
  } finally {
    await browser?.close()
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit')
      const timeout = setTimeout(() => server.kill('SIGKILL'), 10000)
      server.kill('SIGTERM')
      await exited
      clearTimeout(timeout)
    }
    await rm(dir, { recursive: true, force: true })
  }
}
if (process.argv[2] === 'server' && process.send) await runServer()
else await check()

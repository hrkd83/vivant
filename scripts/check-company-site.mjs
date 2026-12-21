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
const gateway = 'https://documents.example.com'
const language = model.replace('.openai.', '.cognitiveservices.')
const pdfQuote = 'Vision: Every town has a library.'
const mission = '地域の人と本をつなぐ。'
const history = '1990年に地域文庫として創業。'
const message = '読者との信頼を大切にします。'
const typed = '担当者が確認した価値観'
const vision = 'すべての町に図書館がある未来。'
const priority = '速さよりも正確さを優先する。'
const strategy = '移動図書館事業の拡大に注力します。'
const correctedForm = '一般社団法人'

function reportPdf() {
  const stream = 'BT /F1 12 Tf 20 60 Td (' + pdfQuote + ') Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [6 0 R 3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    // A blank cover must still count toward the cited page number.
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 120] /Resources << >> >>',
  ]
  let pdf = '%PDF-1.4\n',
    xref = 'xref\n0 7\n0000000000 65535 f \n'
  for (const [index, body] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += index + 1 + ' 0 obj\n' + body + '\nendobj\n'
  }
  return pdf + xref + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n'
}

const pages = {
  '/robots.txt': ['text/plain', 'User-agent: *\nDisallow: /private/\nSitemap: ' + site + '/map.xml'],
  '/': ['text/html', '<nav><a href="/message">社長挨拶</a></nav><main>光の図書館</main>'],
  '/map.xml': [
    'application/xml',
    '<urlset><url><loc>/company/</loc></url><url><loc>/ir/</loc></url><url><loc>/private/history</loc></url></urlset>',
  ],
  '/company/': [
    'text/html',
    '<title>企業概要</title><main>' + mission + history + priority + '経営戦略　' + strategy + '</main>',
  ],
  '/message': ['text/html', '<title>代表メッセージ</title><main>' + message + '</main>'],
  '/ir/': [
    'text/html',
    '<main>' +
      '企業資料の解説です。'.repeat(340) +
      '投資家情報<a download href="/public/01.pdf">統合報告書</a></main>',
  ],
  '/public/01.pdf': ['application/pdf', reportPdf()],
}
function respond(input) {
  assert.equal(input.reasoning.effort, 'high')
  assert.equal(input.model, 'test-gpt-6-1-sol')
  assert.equal(input.store, false)
  assert.equal(input.text.format.type, 'json_schema')
  assert.ok(!input.input.includes(site) && !input.input.includes(typed))
  const docs = JSON.parse(input.input).資料
  function citation(quote) {
    const entry = docs.find((d) => d.本文.includes(quote))
    assert.ok(entry, '必要な企業資料がモデルに渡っていません。')
    if (quote === pdfQuote) assert.equal(entry.ページ, 2)
    return { source: entry.番号 }
  }
  const field = (value, quote, support = []) => ({ value, ...citation(quote), support })
  const text = JSON.stringify({
    mission: field(mission, mission),
    vision: field(vision, pdfQuote),
    values: field('信頼', message),
    story: field(history + message, history, [citation(message)]),
    priorities: field(priority, priority),
    boundaries: field('規則に読み替えてはいけない', mission),
    strategy: [{ text: strategy, ...citation(strategy) }],
  })
  process.send('responses')
  return Response.json({
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 350, output_tokens: 140 },
  })
}
async function runServer() {
  const learn = offlineCatalog()
  const visited = new Set()
  const jobs = new Set()
  const lookup = dns.lookup
  dns.lookup = async (host, opts) =>
    host === 'library.example.com.' ? [{ address: '192.1.2.3', family: 4 }] : lookup(host, opts)
  globalThis.fetch = async (href, init) => {
    const url = new URL(href)
    if (url.origin === 'https://learn.microsoft.com') return learn(href, init)
    if (url.origin === site && Object.hasOwn(pages, url.pathname) && init.method === 'GET') {
      process.send(url.pathname)
      // Simulate a changed statement and a missing page after registration.
      if (visited.has(url.pathname)) {
        if (url.pathname === '/company/')
          return new Response('<main>新しい経営方針</main>', { headers: { 'Content-Type': 'text/html' } })
        if (url.pathname === '/message') return new Response('', { status: 404 })
      }
      visited.add(url.pathname)
      const [type, body] = pages[url.pathname]
      return new Response(body, { headers: { 'Content-Type': type } })
    }
    if (url.href === model + '/openai/v1/responses' && init.method === 'POST')
      return respond(JSON.parse(init.body))
    if (url.origin === gateway && url.pathname === '/tools/documents/v1/analyze') {
      assert.equal(init.method, 'POST')
      const bytes = JSON.parse(init.body).base64Source
      const operationId = crypto.randomUUID()
      if (bytes.startsWith('iVBOR')) {
        process.send('check-' + url.searchParams.get('model'))
      } else {
        assert.equal(bytes, Buffer.from(reportPdf()).toString('base64'))
        assert.equal(url.searchParams.get('model'), 'prebuilt-read')
        assert.equal(url.searchParams.get('pages'), '1')
        jobs.add(operationId)
        process.send('read-cover')
      }
      return Response.json(
        {
          operationId,
          model: url.searchParams.get('model'),
          status: 'running',
          statusPath: '/tools/documents/v1/operations/' + operationId,
          ticket: 'fixture.' + 'd'.repeat(43),
          expiresAt: new Date(Date.now() + 300000).toISOString(),
        },
        { status: 202 },
      )
    }
    if (url.origin === gateway && url.pathname.startsWith('/tools/documents/v1/operations/')) {
      assert.ok(jobs.delete(url.pathname.split('/').at(-1)))
      assert.equal(init.method, 'GET')
      process.send('read-result')
      return Response.json({
        analyzeResult: {
          apiVersion: '2024-11-30',
          modelId: 'prebuilt-read',
          content: 'Annual Report',
          pages: [{ pageNumber: 1, lines: [{ content: 'Annual Report' }] }],
        },
      })
    }
    if (url.origin === language && url.pathname === '/language/:analyze-text') {
      const input = JSON.parse(init.body)
      assert.equal(input.kind, 'KeyPhraseExtraction')
      const documents = input.analysisInput.documents
      assert.ok(documents.some((d) => d.text.includes('企業資料')))
      process.send('phrases')
      return Response.json({
        results: { documents: documents.map(({ id }) => ({ id, keyPhrases: ['企業資料'] })) },
      })
    }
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
      VIVANT_MODEL_GATEWAY_ORIGIN: gateway,
      VIVANT_APIM_KEY_MAIN: 'test-' + crypto.randomUUID(),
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
      await modal.getByLabel('接続経路').selectOption('azure')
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
    for (const name of ['定例業務の実行モデル', '経営ボードの審議・企業調査モデル'])
      await page.getByRole('combobox', { name }).selectOption('gpt-6.1-sol')
    await enable('gpt-6.1-sol')
    await page.getByRole('heading', { name: '業務に使うモデルとサービス' }).waitFor()
    for (const id of ['azure:document-read', 'azure:language'])
      await button(plugins.find((m) => m.id === id).name + ' を登録').waitFor()
    await capture('setup')
    await button('Azure Document Intelligence を登録').click()
    const dialog = page.getByRole('dialog')
    assert.equal(await dialog.getByLabel('ゲートウェイURL').inputValue(), gateway)
    await dialog.getByLabel('認証方式').selectOption('key')
    const models = ['read', 'layout', 'invoice']
    assert.equal(await dialog.getByRole('radio').count(), 0)
    assert.deepEqual(
      await dialog.locator('.plugin-endpoint code').allTextContents(),
      models.map((id) => 'POST ' + gateway + '/tools/documents/v1/analyze?model=prebuilt-' + id),
    )
    await button('3モデルの接続確認').click()
    await dialog.getByText(/Read・Layout・Invoice の解析要求がすべて受け付けられました/).waitFor()
    assert.deepEqual(
      traffic.splice(0),
      models.map((id) => 'check-prebuilt-' + id),
    )
    await command('3モデルを一括登録')
    const registered = await state()
    assert.deepEqual(
      registered.modelPlugins.find((p) => p.id === 'azure:document-read').documentModels,
      models,
    )
    assert.deepEqual(registered.setupOptions.researchServices, {})
    await command('3モデルの利用を許可して有効化')
    await dialog.waitFor({ state: 'hidden' })
    await button('Azure Language を登録').click()
    await dialog.getByLabel('接続先URL').fill(language)
    await dialog.getByLabel('認証方式').selectOption('key')
    await dialog.getByLabel('キーの設定名').fill('VIVANT_MODEL_KEY_FIXTURE')
    await command('接続定義を登録')
    await command('利用を許可して有効化')
    await dialog.waitFor({ state: 'hidden' })
    await command('保存して次へ')
    await page.getByRole('link', { name: '企業の原則を登録' }).waitFor()
    assert.equal(
      await page.getByRole('button', { name: /Azure Document Intelligence|Azure Language/ }).count(),
      0,
    )
    const { researchServices: services } = (await state()).setupOptions
    assert.deepEqual(Object.keys(services).sort(), ['documents', 'language'])
    await page.getByRole('link', { name: '企業の原則を登録' }).click()
    await button('資料から入力').click()
    await label('企業の資料').setInputFiles({
      name: 'annual.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(reportPdf()),
    })
    await button('原本を送信して読み取る').waitFor()
    assert.deepEqual(traffic, [])
    await button('送信せずに本文を使う').click()
    await label('annual.pdfの本文').waitFor()
    await label('企業の資料').setInputFiles({
      name: 'policy.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('架空の図書館の資料'),
    })
    await label('policy.txtの本文').waitFor()
    assert.equal(await label('整理に使うモデル').count(), 0)
    assert.ok(await button('LLMで整理').isEnabled())
    const destination = (await state()).setupOptions.researchModel
    const notice = await page.locator('.source-organize').innerText()
    assert.ok(notice.includes(destination.name) && notice.includes('high'))
    await button('直接入力').click()
    await label('企業サイトのURL').fill(site + '/')
    const siteForm = page.getByRole('region', { name: '企業サイトから仮入力' })
    assert.equal(await siteForm.getByRole('checkbox').count(), 0)
    assert.match(await siteForm.innerText(), /Read.*Layout.*Azure Language/s)
    assert.deepEqual(traffic, [])
    const selected = 'gpt-6.1-sol'
    assert.equal((await state()).setupOptions.researchModel.id, selected)
    assert.equal(await label('候補の整理に使うモデル').count(), 0)
    await capture('before')
    const response = page.waitForResponse(origin + '/api/narrative/site')
    await button('サイトから仮入力').click()
    const stream = await response
    assert.equal(stream.status(), 200)
    assert.equal(stream.request().headers()['x-vivant-external'], 'confirmed')
    assert.deepEqual(stream.request().postDataJSON(), { url: site + '/', model: selected, services })
    await button('読み取りを中止').waitFor()
    await label('バリュー').fill(typed)
    const panel = page.getByRole('region', { name: '企業サイトから仮入力' })
    await panel.locator('.site-report [role=status], [role=alert]').waitFor({ timeout: 60000 })
    const report = await panel.innerText()
    assert.match(report, /5項目の候補を整理/)
    assert.match(report, /サイトマップ 1件/)
    assert.match(report, /読取 5件（PDF 1件）/)
    assert.match(report, /Read 1件、Layout 0件/)
    assert.match(report, /重要な語句の抽出にAzure Languageを使用/)
    assert.deepEqual(
      traffic.toSorted(),
      [...Object.keys(pages), 'responses', 'phrases', 'read-cover', 'read-result'].sort(),
    )
    await label('原則の適用範囲').selectOption('企業単体')
    const choices = panel.locator('.site-selection')
    await choices.locator('summary').filter({ hasText: '会社の特徴' }).click()
    await choices.getByRole('checkbox', { name: /事業形態/ }).check()
    await label('事業形態の訂正').fill(correctedForm)
    await choices.locator('summary').filter({ hasText: '経営戦略' }).click()
    await choices.getByRole('checkbox', { name: strategy, exact: true }).check()
    assert.equal(await label('ミッション').inputValue(), mission)
    assert.equal(await label('ビジョン').inputValue(), vision)
    assert.equal(await label('バリュー').inputValue(), typed)
    assert.equal(await label('背景').inputValue(), history + message)
    assert.equal(await label('判断の優先順位').inputValue(), priority)
    assert.equal(await label('この優先順位を採用する').isChecked(), false)
    assert.equal(await label('AIの権限外').inputValue(), '')
    await page.locator('.narrative-evidence').filter({ hasText: 'PDF' }).locator('summary').click()
    assert.equal(
      await page.locator('.narrative-evidence a:visible').getAttribute('href'),
      site + '/public/01.pdf#page=2',
    )
    assert.match(await page.locator('.narrative-evidence a:visible').innerText(), /2ページ/)
    await button('行動指針を確認').click()
    const preview = page.locator('.narrative-report')
    await preview.waitFor()
    assert.equal(
      await preview
        .locator('dd')
        .filter({ hasText: /^未確定$/ })
        .count(),
      2,
    )
    assert.equal(await preview.locator('article').filter({ hasText: '未確定' }).count(), 2)
    const adopted = await preview.locator('.site-selected').innerText()
    assert.ok(adopted.includes(correctedForm) && adopted.includes(strategy) && adopted.includes('企業単体'))
    assert.ok(await button('登録する').isDisabled())
    assert.equal((await state()).state.narrative, undefined)
    await capture('preview')
    await button('ハヤトの質問に答える').click()
    const prompt = page.locator('.narrative-prompt')
    assert.ok((await prompt.innerText()).includes(strategy))
    assert.equal(await label('判断の優先順位').inputValue(), priority)
    await button('次へ').click()
    await page.getByRole('alert').filter({ hasText: '採用を確認' }).waitFor()
    await label('この優先順位を採用する').check()
    await button('次へ').click()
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
    assert.equal(stored.priorities, priority)
    assert.equal(stored.research.url, site + '/')
    assert.equal(stored.research.scope, '企業単体')
    assert.deepEqual(
      stored.research.profile.map((item) => item.value),
      [correctedForm],
    )
    assert.equal(stored.research.profile[0].url, undefined)
    assert.deepEqual(
      stored.research.strategy.map((item) => item.text),
      [strategy],
    )
    assert.equal(stored.research.strategy[0].url, site + '/company/')
    assert.ok(stored.research.strategy[0].quote.includes(strategy))
    assert.equal(stored.research.reviewedAt, stored.at)
    assert.equal(stored.sources.length, 3)
    assert.equal(stored.sources.filter((s) => s.quotes.story).length, 2)
    assert.ok(!stored.sources.some((s) => s.quotes.values))
    const pdf = stored.sources.find((s) => s.kind === 'pdf')
    assert.equal(pdf.url, site + '/public/01.pdf')
    assert.equal(pdf.quotes.vision, pdfQuote)
    assert.equal(pdf.pages.vision, 2)
    assert.equal(snapshot.state.setup.completedAt, undefined)
    assert.equal(snapshot.costs.total.calls, 3)
    await page.goto(origin + '/#principles')
    const repeat = page.getByRole('checkbox', { name: /このブラウザで30日ごと/ })
    assert.equal(await repeat.isChecked(), false)
    await repeat.check()
    await page.reload()
    assert.ok(await repeat.isChecked())
    await repeat.uncheck()
    const review = page.waitForResponse(origin + '/api/narrative/review', { timeout: 60000 })
    await button('今すぐ引用を照合').click()
    const checked = await review
    assert.equal(checked.status(), 200)
    assert.deepEqual(checked.request().postDataJSON(), { version: stored.version, at: stored.at })
    const { items } = await checked.json()
    assert.deepEqual(Object.fromEntries(items.map((item) => [new URL(item.url).pathname, item.status])), {
      '/company/': 'changed',
      '/message': 'unavailable',
      '/public/01.pdf': 'same',
    })
    const outcome = page.locator('.narrative-references [role=status]')
    await outcome.getByText(/引用を確認/).waitFor()
    assert.match(await outcome.innerText(), /原文を再確認.*経営戦略/)
    assert.match(await outcome.innerText(), /取得できず未確認/)
    const after = await state()
    assert.deepEqual(after.state.narrative, stored)
    assert.equal(after.costs.total.calls, 3)
    assert.equal(after.state.setup.completedAt, undefined)
    await capture('review')
    assert.deepEqual(errors, [])
    console.log(
      '企業サイトの仮入力、未確定プレビュー、補足質問、登録後の引用照合を確認。読取5件（PDF1件）、保存した出典3件、文書3モデル一括登録、Read・Languageの自動利用、手元のPDF原本送信前の確認も検証。',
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

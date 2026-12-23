// Run after pnpm build. Dedicated PGlite store, synthetic Foundry configuration,
// no real keys or Azure CLI. Default checks only the real Microsoft Learn public
// feed. --offline checks the editor with fixture pages. --setup runs the whole
// initial setup wizard with fixture pages, optionally with --with-voice.
// None of these flags allow external requests.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const id = 'gpt-6-luna'
const setup = process.argv.includes('--setup') || process.argv.includes('--with-voice')
const offline = setup || process.argv.includes('--offline')
const learn = 'https://learn.microsoft.com'
const allowed = new Set(
  [
    '/robots.txt',
    '/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure-region-availability',
    '/en-us/azure/foundry/openai/concepts/model-retirement-schedule',
    '/en-us/azure/foundry/openai/concepts/retired-models',
    '/en-us/azure/ai-services/what-are-ai-services',
  ].map((path) => learn + path),
)

if (process.argv[2] === 'server' && process.send) {
  const fetchPage = offline
    ? (await import('./fixtures/model-catalog.mjs')).offlineCatalog()
    : globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    // Initial estimates are requested with the catalog, before any model
    // is enabled. Keep this GET offline even in the public Learn scenario.
    if (
      href.startsWith('https://prices.azure.com/api/retail/prices?') &&
      init?.method === 'GET' &&
      init.redirect === 'error' &&
      init.credentials === 'omit'
    ) {
      process.send('fixture:prices')
      return new Response(null, { status: 503 })
    }
    if (setup && !allowed.has(href)) return fetchPage(url, init)
    if (
      !allowed.has(href) ||
      init?.method !== 'GET' ||
      init?.redirect !== 'error' ||
      init?.credentials !== 'omit'
    ) {
      process.send('blocked')
      throw Error('初回の公式情報以外への通信を停止しました。')
    }
    process.send(href)
    return fetchPage(url, init)
  }
  await import('../server/main.ts')
} else await check()

async function check() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(join(tmpdir(), 'vivant-onboarding-'))
  const config = join(dir, 'fixture.json')
  const reads = []
  const errors = []
  let server, browser
  const fakeKey = 'synthetic-only-' + crypto.randomUUID()
  const noSecret = (snapshot) => {
    assert.ok(!JSON.stringify(snapshot).includes(fakeKey), '保存したキーが応答に含まれています。')
  }
  const state = async () => {
    const response = await fetch(origin + '/api/state', {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(response.status, 200)
    const snapshot = await response.json()
    noSecret(snapshot)
    assert.equal(snapshot.costs.total.calls, 0)
    assert.equal(
      snapshot.state.assignments.filter((j) => j.presetId && j.approved && j.presetApproval && !j.board)
        .length,
      6,
    )
    assert.equal(snapshot.state.threads.filter((t) => t.jobId).length, 6)
    return snapshot
  }
  const start = async (managed = true) => {
    server = fork(
      new URL(import.meta.url),
      ['server', ...(setup ? ['--setup'] : offline ? ['--offline'] : [])],
      {
        cwd: new URL('../', import.meta.url),
        execArgv: [],
        silent: true,
        env: {
          PATH: dir,
          HOME: dir,
          TMPDIR: dir,
          PORT: String(port),
          VIVANT_AI_CONFIG: managed ? config : '',
          VIVANT_MODEL_KEY_FIXTURE: fakeKey,
          VIVANT_DATA: join(dir, 'db'),
        },
      },
    )
    server.on('message', (href) => reads.push(href))
    server.stderr.pipe(process.stderr, { end: false })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.once('exit', (code) => reject(Error('アプリ起動前に終了しました ' + code)))
      const timeout = setTimeout(() => reject(Error('アプリの起動待ちが終了しました。')), 30000)
      server.stdout.on('data', (chunk) => {
        if (chunk.toString().includes(origin)) {
          clearTimeout(timeout)
          resolve()
        }
      })
    })
    return state()
  }
  const stop = async () => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return
    const exit = once(server, 'exit')
    const timeout = setTimeout(() => server.kill('SIGKILL'), 10000)
    server.kill('SIGTERM')
    const [code, signal] = await exit
    clearTimeout(timeout)
    assert.equal(code, 0, 'テスト用サーバーが正常終了しませんでした ' + (signal ?? code))
  }
  const plugin = (d) => d.modelPlugins.find((p) => p.id === id)
  const checkPermission = (d, expected) => {
    assert.equal(plugin(d).status, expected)
    assert.equal(
      d.endpoints.some((e) => e.id === 'vivant-text'),
      expected === 'enabled',
    )
    assert.equal(d.organization.model === 'vivant-text', expected === 'enabled')
    assert.equal(d.state.modelGrants.length, expected === 'candidate' ? 0 : 1)
  }
  try {
    const resource = 'vivant-fictitious-resource'
    await writeFile(
      config,
      JSON.stringify({ text: { resource, deployment: id }, organization: { text: resource + '/' + id } }),
    )
    const initial = await start(!setup)
    assert.deepEqual(initial.officialCatalog.models, [])
    assert.deepEqual(initial.modelPlugins, [])
    assert.deepEqual(initial.state.modelGrants, [])
    browser = await chromium.launch(
      process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
    )
    let page
    const newPage = async () => {
      page = await browser.newPage({ viewport: { width: 1370, height: 960 }, serviceWorkers: 'block' })
      page.setDefaultTimeout(8000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === origin) return route.continue()
        errors.push('ブラウザから外部への通信を拒否')
        return route.abort()
      })
      return page
    }
    await newPage()
    const button = (name) => page.getByRole('button', { name, exact: true })
    const go = () => page.goto(origin + '/#connections')
    const step = async (label, expected) => {
      const response = page.waitForResponse((r) => r.url() === origin + '/api/command')
      await button(label).click()
      const result = await response
      const snapshot = await result.json()
      noSecret(snapshot)
      assert.equal(result.status(), 200, snapshot.error)
      checkPermission(snapshot, expected)
      return plugin(snapshot)
    }
    const capture = async (name) => {
      if (process.env.VIVANT_SCREENSHOTS)
        await page.screenshot({ path: join(process.env.VIVANT_SCREENSHOTS, 'onboarding-' + name + '.png') })
    }
    if (setup) {
      assert.deepEqual(initial.state.setup, {})
      await page.goto(origin + '/')
      await page.waitForURL(origin + '/#setup')
      await page.getByRole('heading', { name: 'VIVANT の初期設定', level: 1 }).waitFor()
      await capture('setup-initial')
    } else await go()
    const timeout = AbortSignal.timeout(80000)
    let collected
    while (!collected?.officialCatalog.models.length) {
      await sleep(1000, undefined, { signal: timeout })
      collected = await state()
      assert.ok(!collected.catalogIssue, collected.catalogIssue)
    }
    assert.ok(collected.state.assignments.find((j) => j.presetId === 'catalog').presetBootstrapAt)
    assert.equal(collected.officialCatalog.source.split('\n').length, 3)
    assert.equal(
      collected.officialCatalog.serviceSource,
      learn + '/en-us/azure/ai-services/what-are-ai-services',
    )
    assert.ok(collected.officialCatalog.services.some((s) => s.state === 'available'))
    assert.ok(
      collected.modelPlugins
        .filter((p) => p.service)
        .every((p) => collected.officialCatalog.services.some((s) => s.id === p.service) && !p.connection),
    )
    if (offline) {
      assert.ok(collected.modelPlugins.some((p) => p.service === 'example-service'))
      assert.ok(!collected.modelPlugins.some((p) => p.service === 'older-service'))
    }
    checkPermission(collected, 'candidate')
    assert.deepEqual(new Set(reads), new Set([...allowed, 'fixture:prices']))
    assert.equal(reads.filter((item) => item === 'fixture:prices').length, 1)
    assert.ok(collected.state.setupRatesIssue)
    if (setup) {
      const { checkSetup } = await import('./fixtures/setup-wizard.mjs')
      await checkSetup({ page, newPage, origin, state, start, stop, capture, reads, collected, noSecret })
      // The cockpit always opens a chat. A microphone connection is optional
      // and neither this navigation nor preparing a draft should start one.
      const voiceEnabled = process.argv.includes('--with-voice')
      const requests = []
      page.on('request', (request) => {
        const path = new URL(request.url()).pathname
        if (request.method() === 'GET') return
        if (path === '/api/memory' && request.postDataJSON().action === 'read') return
        requests.push(path)
      })
      if (!voiceEnabled) await page.getByText('テキスト設定済み · 音声オフ', { exact: true }).waitFor()
      await page.getByRole('link', { name: '連絡官と話す', exact: true }).click()
      await page.getByLabel('連絡官への相談').fill('テキスト相談の下書き')
      await page.locator('button:enabled').filter({ hasText: '連絡官に送る' }).waitFor()
      for (const name of ['音声を開始', '試聴', '接続テスト'])
        assert.equal(await button(name).isEnabled(), voiceEnabled, name)
      if (!voiceEnabled) {
        const voice = page.getByRole('region', { name: '音声会話' })
        assert.match(await voice.innerText(), /音声モデルが未設定です。テキストで相談できます。/)
        assert.equal(await voice.getByRole('link').getAttribute('href'), '#connections')
      }
      assert.deepEqual(requests, [])
      await capture('setup-chat')
      await page.close()
      await stop()
      assert.deepEqual(errors, [])
      assert.ok(!reads.includes('blocked'))
      return
    }
    console.log(
      offline ? '模擬表の初回収集が完了。カタログ' : '公式の初回収集が完了。カタログ',
      collected.officialCatalog.models.length,
      '件、候補',
      collected.modelPlugins.filter((p) => !p.service).length,
      '件、Azure AI サービス',
      collected.officialCatalog.services.filter((s) => s.state === 'available').length,
      '件。標準承認6件、専用スレッド6件、許可0件。',
    )
    await page.reload()
    await page.getByRole('region', { name: 'Azure AI サービスの追加候補' }).waitFor()
    const name = plugin(collected).name
    await button(name + ' を登録').waitFor()
    await capture('catalog')
    await button(name + ' を登録').click()
    await step('接続定義を登録', 'registered')
    await button('利用を許可して有効化').waitFor()
    await capture('permission')
    await step('利用を許可して有効化', 'enabled')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await button(name + ' の接続設定').waitFor()
    await page.goto('about:blank')
    await stop()
    const firstReads = reads.length
    const restarted = await start()
    checkPermission(restarted, 'enabled')
    assert.equal(restarted.officialCatalog.asOf, collected.officialCatalog.asOf)
    await go()
    await button(name + ' の接続設定').waitFor()
    await capture('enabled')
    await button(name + ' の接続設定').click()
    await step('無効化', 'registered')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await button(name + ' の接続設定').click()
    await button('登録解除').click()
    await step('登録を解除', 'candidate')
    await button(name + ' を登録').waitFor()
    checkPermission(await state(), 'candidate')

    // Remove the environment profile entirely. Individual connections must
    // survive a restart and may be changed only while disabled.
    await page.goto('about:blank')
    await stop()
    const standalone = await start(false)
    checkPermission(standalone, 'candidate')
    assert.deepEqual(plugin(standalone).deployments, [])
    assert.equal(plugin(standalone).directKey, true)
    await go()
    await button(name + ' を登録').click()
    const modal = page.getByRole('dialog')
    const route = {
      endpoint: 'https://vivant-fictitious-resource.services.ai.azure.com',
      deployment: 'team-docs',
      api: 'text',
    }
    await modal.getByLabel('接続先URL').fill(route.endpoint + '/openai/v1/')
    await modal.getByLabel('配備名').fill(route.deployment)
    const auth = modal.getByLabel('認証方式')
    assert.equal(await auth.inputValue(), 'entra')
    await capture('individual')
    const added = await step('接続定義を登録', 'registered')
    assert.deepEqual(added.connection, { ...route, auth: 'entra' })
    const enable = async () => {
      await step('利用を許可して有効化', 'enabled')
      await modal.waitFor({ state: 'hidden' })
    }
    const disable = async () => {
      await button(name + ' の接続設定').click()
      await button('無効化').waitFor()
      assert.equal(await button('編集').count(), 0)
      await step('無効化', 'registered')
      await modal.waitFor({ state: 'hidden' })
      await button(name + ' の接続設定').click()
    }
    await enable()
    await disable()
    await button('編集').click()
    await auth.selectOption('key')
    await modal.getByLabel('キーの設定名').fill('VIVANT_MODEL_KEY_FIXTURE')
    assert.deepEqual((await step('変更を保存', 'registered')).connection, {
      ...route,
      auth: 'key',
      keyEnv: 'VIVANT_MODEL_KEY_FIXTURE',
    })
    await enable()
    await disable()
    await button('編集').click()
    await auth.selectOption('direct')
    const direct = modal.locator('input[type=password]')
    await direct.fill(fakeKey)
    assert.deepEqual((await step('変更を保存', 'registered')).connection, { ...route, auth: 'key' })
    await enable()
    await page.goto('about:blank')
    await stop()
    const individual = await start(false)
    checkPermission(individual, 'enabled')
    assert.deepEqual(plugin(individual).connection, { ...route, auth: 'key' })
    await go()
    await disable()
    await button('編集').click()
    assert.equal(await direct.inputValue(), '')
    assert.equal(await button('変更を保存').isDisabled(), true)
    await button('キャンセル').click()
    await button('登録解除').click()
    await step('登録を解除', 'candidate')
    await button(name + ' を登録').waitFor()
    checkPermission(await state(), 'candidate')
    console.log(
      '環境設定なしで個別接続を登録。Entra ID、環境変数、キー直接入力、再起動、キー非表示、無効化と解除を確認。',
    )
    await page.close()
    await stop()
    assert.equal(reads.length, firstReads, '再起動で公式情報を再取得しました。')
    assert.deepEqual(errors, [])
    assert.ok(!reads.includes('blocked'))
    console.log(
      'GPT-6 Luna の登録、有効化、再起動後の継続、無効化、登録解除を確認しました。',
      offline ? '外部通信なし、模擬GET' : '外部通信はLearnのGET',
      reads.length,
      '件、推論0件。',
    )
  } finally {
    await browser?.close()
    await stop()
    await rm(dir, { recursive: true, force: true })
  }
}

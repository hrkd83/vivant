import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLocalPlan } from './plan-hosted-agents.ts'
import { boardNames } from '../server/headquarters.ts'
import { foundryCatalog } from '../server/legacyCatalog.ts'
import { chromium } from 'playwright-core'

// pnpm build 後に実行。通常の台帳、認証情報、外部サービスを使わない。
// VIVANT_SCREENSHOTS を指定した場合だけ、ホーム、ハヤト、会話一覧、引き継ぎ、委託業務とごみ箱の画面を保存する。
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const dir = await mkdtemp(join(tmpdir(), 'vivant-check-'))
const screenshots = process.env.VIVANT_SCREENSHOTS
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    ['PATH', 'HOME', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot'].includes(key),
  ),
)
const errors = []
let server, browser
let simulate = false
const testModel = {
  id: 'sim',
  name: '接続試験',
  protocol: 'LLM',
  model: 'local-test',
  url: 'https://model.invalid/responses',
  format: 'responses',
}

async function readState() {
  const response = await fetch(origin + '/api/state', {
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  assert.equal(response.status, 200)
  const snapshot = await response.json()
  assert.equal(snapshot.endpoints.filter((e) => e.protocol !== 'WEB').length, simulate ? 1 : 0)
  assert.deepEqual(
    snapshot.endpoints.filter((e) => e.protocol === 'WEB').map((e) => e.id),
    ['vivant-web-page', 'vivant-web-scrape', 'vivant-web-crawl'],
  )
  return snapshot
}

async function start() {
  server = spawn(process.execPath, ['--import', './scripts/offline-responses.mjs', 'server/main.ts'], {
    cwd: new URL('../', import.meta.url),
    env: {
      ...env,
      PORT: String(port),
      VIVANT_AI_CONFIG: '',
      VIVANT_OFFLINE: '1',
      VIVANT_DATA: join(dir, 'db'),
      ...(simulate ? { VIVANT_ENDPOINTS: JSON.stringify([testModel]) } : {}),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const signal = AbortSignal.timeout(30_000)
  await new Promise((resolve, reject) => {
    let output = ''
    server.once('error', reject)
    server.once('exit', (code) => reject(new Error('起動前にサーバーが終了しました ' + code)))
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    server.stdout.on('data', (chunk) => {
      output += chunk
      if (output.includes('VIVANT_TEST_BLOCKED_FETCH')) errors.push('サーバーが外部通信を要求しました')
      if (output.includes(origin)) resolve()
    })
  })
  return readState()
}

async function stop() {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return
  const exited = once(server, 'exit')
  const force = setTimeout(() => server.kill('SIGKILL'), 10_000)
  server.kill('SIGTERM')
  try {
    const [code, signal] = await exited
    assert.equal(code, 0, 'サーバーが正常に終了しませんでした ' + (signal ?? code))
  } finally {
    clearTimeout(force)
  }
}

// Old drafts are still editable through their own liaison thread, even if
// the associated model is no longer available. Seed only the stopped test DB.
async function seedLegacyJob(brief, seq) {
  await stop()
  const { openLedger } = await import('../server/ledger.ts')
  const db = await openLedger({ dir: join(dir, 'db') })
  const id = crypto.randomUUID()
  try {
    // This fixture predates the installation wizard. It already has a
    // registry and must not be forced through new-organization setup.
    await db.change(crypto.randomUUID(), seq, ({ setup: _setup, ...state }) => ({
      state: {
        ...state,
        assignments: [
          {
            id,
            brief,
            outcome: '',
            rules: '',
            sources: [],
            steps: [],
            discussion: [],
            model: '',
            approved: false,
            results: [],
          },
          ...state.assignments,
        ],
      },
      event: { actor: 'あなた', action: 'commission', target: id, label: '旧版の相談' },
    }))
  } finally {
    await db.close()
  }
  assert.equal((await start()).state.setup, undefined)
  return id
}

// 画面上の制御に加え、未接続の設計を直接承認・実行できないことを確認する。
async function expectBlocked(snapshot, action) {
  const response = await fetch(origin + '/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local', 'X-Vivant-External': 'confirmed' },
    body: JSON.stringify({
      action,
      target: snapshot.state.assignments.find((j) => !j.presetId).id,
      text: '',
      requestId: crypto.randomUUID(),
      expectedSeq: snapshot.seq,
    }),
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  assert.equal(response.status, 422, action)
  const reason = snapshot.state.narrative ? /未確定|接続先/ : /企業の原則/
  assert.match((await response.json()).error, action === 'approve' ? reason : /承認/)
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  const initial = await start()
  assert.deepEqual(initial.state.setup, {})
  const routines = initial.state.assignments
  assert.deepEqual(routines.map((j) => j.presetId).sort(), [
    'advisory',
    'blog',
    'catalog',
    'daily',
    'prices',
    'weekly',
  ])
  assert.deepEqual(initial.state.chat, [])
  assert.deepEqual(initial.officialCatalog.models, [])
  assert.deepEqual(initial.state.modelGrants, [])
  for (const job of routines) {
    assert.equal(job.approved, true)
    assert.equal(job.presetApproval.version, 1)
    assert.equal(job.presetApproval.seats.length, 5)
    assert.equal(job.board, undefined)
    assert.equal(job.boardQueue, undefined)
    assert.equal(job.factCheck.required, true)
    assert.deepEqual(job.results, [])
    assert.equal(initial.presets.find((p) => p.id === job.presetId).status, 'waiting')
    assert.equal(initial.state.threads.filter((t) => t.jobId === job.id).length, 1)
    for (const step of job.steps)
      assert.ok(
        initial.directory.some(
          (e) =>
            e.scope === job.id && e.role === step.role && e.name === step.name && e.status === 'active',
        ),
      )
  }
  const stale = await fetch(origin + '/api/command', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Vivant': 'local' },
    body: JSON.stringify({
      action: 'chat',
      text: '古い画面からの送信',
      model: 'sim',
      requestId: crypto.randomUUID(),
      expectedSeq: initial.seq,
    }),
  })
  assert.equal(stale.status, 422)
  assert.match((await stale.json()).error, /記憶の世代/)
  assert.deepEqual((await readState()).state, initial.state)
  const launch = process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: 'chrome' }
  browser = await chromium.launch({ ...launch, headless: true, env })
  // A returning user may still have the old avatar and conversation presets.
  // Seed only this disposable browser context, before the first page loads.
  const legacy = { voice: 'harema', style: '旧口調テスト', persona: '旧人格テスト' }
  const page = await browser.newPage({
    storageState: {
      cookies: [],
      origins: [
        {
          origin,
          localStorage: [
            { name: 'vivant.hayato.portrait.v1', value: 'android' },
            {
              name: 'vivant.liaison.v1',
              value: JSON.stringify({
                current: legacy,
                presets: [{ name: '旧設定テスト', profile: legacy }],
              }),
            },
          ],
        },
      ],
    },
    viewport: { width: 1280, height: 900 },
    serviceWorkers: 'block',
    reducedMotion: 'no-preference',
  })
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.context().route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('.glb')) {
      errors.push('原画表示で3Dモデルを要求しました ' + url.pathname)
      return route.abort()
    }
    if (
      url.origin !== origin ||
      (!simulate &&
        url.pathname === '/api/command' &&
        ['chat', 'intake', 'design', 'nameTeam', 'trial', 'run'].includes(request.postDataJSON()?.action))
    ) {
      errors.push('外部通信につながるリクエスト ' + url.pathname)
      return route.abort()
    }
    return route.continue()
  })

  const field = (label) => page.getByLabel(label, { exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const link = (name) => page.getByRole('link', { name, exact: true })
  const headings = {
    home: '作戦室',
    jobs: '委託業務',
    connections: 'AIモデル',
    tools: 'ツール',
    blog: '経営ブログ',
    liaison: '連絡官',
    history: '操作履歴',
  }
  function expectNoProfile(request) {
    const body = request.postDataJSON()
    for (const key of ['profile', 'voice', 'style', 'persona', 'presets']) {
      assert.ok(!Object.hasOwn(body, key), '会話リクエストに設定を送信しています ' + key)
    }
    for (const value of Object.values(legacy)) {
      assert.ok(!JSON.stringify(body).includes(value), '古い設定が会話に含まれています')
    }
  }
  async function save(name, action, scope = page) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/command' && r.request().method() === 'POST'),
      scope.getByRole('button', { name, exact: true }).click(),
    ])
    if (action === 'chat') expectNoProfile(response.request())
    if (action === 'trashJob' || action === 'restoreJob')
      assert.equal(response.request().headers()['x-vivant-external'], undefined)
    if (action === 'intake') {
      const request = response.request()
      assert.ok(request.postDataJSON().handoffThrough > 0)
      assert.equal(request.postDataJSON().reviewed, true)
      assert.equal(request.postDataJSON().submitBoard, true)
      assert.equal(request.headers()['x-vivant-external'], 'confirmed')
    }
    if (action === 'design') {
      assert.equal(response.request().postDataJSON().submitBoard, true)
      assert.equal(response.request().headers()['x-vivant-external'], 'confirmed')
    }
    const data = await response.json()
    assert.equal(response.status(), 200, data.error || name)
    assert.equal(data.events[0].action, action)
    return data
  }

  async function checkWidth(screen) {
    const { width, overflow } = await page.evaluate(() => ({
      width: innerWidth,
      overflow: document.documentElement.scrollWidth - innerWidth,
    }))
    assert.ok(overflow <= 0, screen + ' 画面幅 ' + width + 'px で ' + overflow + 'px はみ出しています')
  }

  async function screen(hash) {
    await page.goto('about:blank')
    await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/state' && r.status() === 200),
      page.goto(origin + '/#' + hash),
    ])
    const heading = page.locator('h1:visible').first()
    await heading.waitFor()
    assert.equal((await heading.innerText()).trim(), headings[hash], hash + ' の見出しが異なります')
    const text = await page.locator('body').innerText()
    assert.doesNotMatch(
      text,
      /AIニュース|広報|脅威可視化|脅威の可視化|営業週報|INC-2[123]|演習モード/,
      hash,
    )
    for (const width of [390, 827, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await checkWidth(hash)
    }
  }

  async function capture(name) {
    if (!screenshots) return
    await page.locator('img').evaluateAll((images) => Promise.all(images.map((image) => image.decode())))
    await page.screenshot({
      path: join(screenshots, name + '.png'),
      fullPage: true,
      animations: 'disabled',
    })
  }

  const threadList = page.getByRole('complementary', { name: 'スレッド一覧' })
  const threadLink = (id) => threadList.locator('a[href="#liaison/' + id + '"]')
  const journey = page.getByRole('navigation', { name: '業務の表示' })
  const expectTab = (label, timeout = 12000) =>
    journey.locator('a[aria-current="page"]').filter({ hasText: label }).waitFor({ timeout })
  async function selectTab(label) {
    await journey.getByRole('link', { name: new RegExp('^' + label) }).click()
    await expectTab(label)
  }
  const visiblePanel = page.locator('.journey-panel:visible')
  async function expectThread(id) {
    await threadList.waitFor()
    await threadList.locator('a[aria-current="page"][href="#liaison/' + id + '"]').waitFor()
    assert.equal(await threadList.locator('a[aria-current="page"]').count(), 1)
    assert.equal(await page.getByRole('dialog').count(), 0)
    await checkWidth('スレッド一覧')
  }
  async function newThread() {
    const snapshot = await save('新しい会話', 'newThread')
    const id = snapshot.events[0].target
    assert.ok(id && id !== 'general')
    await page.waitForURL(origin + '/#liaison/' + id)
    await field('連絡官への相談').waitFor()
    await expectThread(id)
    return id
  }
  async function switchThread(id) {
    await threadLink(id).click()
    await page.waitForURL(origin + '/#liaison/' + id)
    await expectThread(id)
  }
  async function openReadOnlyJob(id) {
    await page.waitForURL(origin + '/#job/' + id)
    await link('ハヤトとの会話を開く').waitFor()
    assert.equal(
      await page
        .locator('main textarea, main input, main select:not([aria-label="表示する成果物"])')
        .count(),
      0,
    )
    assert.equal(
      await page
        .locator('main button')
        .filter({ hasText: /委託|実行|承認|編集|解除/ })
        .count(),
      0,
    )
    await checkWidth('業務の参照')
  }

  // Use the same controls for an old, unapproved job and a new job with results.
  // Never invoke these actions on the user's running workspace.
  async function checkTrash(id, threadId) {
    const before = await readState()
    const job = before.state.assignments.find((j) => j.id === id)
    const rows = page.locator('.job-directory-row')
    const row = rows.filter({ has: page.locator('a[href="#job/' + id + '"]') })
    await page.goto(origin + '/#jobs')
    await row.waitFor()
    const move = row.getByRole('button', { name: 'ごみ箱へ移動', exact: true })
    const dialog = page.getByRole('dialog', { name: 'ごみ箱へ移動しますか？' })
    if (job.approved) {
      for (const width of [390, 827, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        await checkWidth('委託業務の一覧')
        await capture('job-list-' + width)
      }
    }
    await move.click()
    await dialog.waitFor()
    assert.ok((await dialog.innerText()).includes(job.title || job.brief))
    await checkWidth('ごみ箱への移動確認')
    if (job.approved) await capture('job-confirm')
    await dialog.getByRole('button', { name: 'キャンセル' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await readState()).seq, before.seq, 'キャンセルで台帳が変わりました')
    await move.click()
    const removed = await save('ごみ箱へ移動', 'trashJob', dialog)
    await dialog.waitFor({ state: 'hidden' })
    await row.waitFor({ state: 'hidden' })
    const remaining = before.state.assignments.filter((j) => j.id !== id)
    assert.deepEqual(removed.state.assignments, remaining)
    assert.equal(await rows.count(), remaining.length)
    assert.deepEqual(
      removed.state.trash.map((entry) => entry.job),
      [job],
    )
    assert.ok(!removed.directory.some((e) => e.scope === id))
    const suspended = await readLocalPlan([], String(port))
    assert.equal(suspended.totals.employees, before.directory.length)
    for (const person of before.directory.filter((e) => e.scope === id)) {
      const entry = suspended.agents.find((a) => a.employeeId === person.id)
      assert.equal(entry.status, 'suspended')
      assert.equal(entry.intent, 'disable-if-present')
      assert.equal(entry.agentName, person.agent.name)
    }
    assert.equal(removed.threadActivity[threadId], undefined)
    await page.locator('main a[href="#jobs/trash"]').waitFor()
    await page.goto(origin + '/#job/' + id)
    await page.getByRole('heading', { name: 'この業務はごみ箱にあります' }).waitFor()
    assert.equal(await link('ハヤトとの会話を開く').count(), 0)
    await page.goto(origin + '/#liaison/general')
    await expectThread('general')
    assert.equal(await threadLink(threadId).count(), 0)
    await page.goto(origin + '/#liaison/' + threadId)
    await page.getByText('関連する業務はごみ箱にあります。', { exact: false }).waitFor()
    assert.equal(await field('連絡官への相談').count(), 0)
    assert.ok(await button('新しい会話').isVisible())
    await page.locator('a[href="#jobs/trash"]').click()
    await page.waitForURL(origin + '/#jobs/trash')
    const restore = rows.getByRole('button', { name: '復元', exact: true })
    await restore.waitFor()
    assert.equal(await rows.count(), 1)
    assert.ok((await rows.innerText()).includes(job.title || job.brief))
    await checkWidth('ごみ箱')
    if (job.approved) await capture('job-trash')
    const restored = await save('復元', 'restoreJob', rows)
    assert.equal(restored.state.trash?.length ?? 0, 0)
    assert.equal(restored.state.assignments.length, before.state.assignments.length)
    assert.deepEqual(
      restored.state.assignments.find((j) => j.id === id),
      job,
    )
    assert.deepEqual(restored.directory, before.directory)
    assert.deepEqual(restored.threadActivity[threadId], before.threadActivity[threadId])
    assert.equal(restored.hayato.runs, before.hayato.runs)
    await restore.waitFor({ state: 'hidden' })
    await page.locator('main a[href="#jobs"]').first().click()
    await row.waitFor()
    await row.locator('a[href="#liaison/' + threadId + '"]').click()
    await expectThread(threadId)
    console.log(
      (job.approved ? '承認済みの業務' : '旧版の下書き') +
        'で移動の取消、ごみ箱への移動、担当と成果物の復元、関連スレッドへの復帰を確認しました。',
    )
  }

  const silver = process.env.VITE_HAYATO_STYLE === 'silver'
  const imageSelector = silver ? 'img.hayato-silver' : 'img.hayato-suit'
  const imageExtension = silver ? 'png' : 'svg'
  const homePortrait = page.locator('.assistant .portrait')
  const liaisonPortrait = page.locator('.signal-art')
  const portrait = liaisonPortrait.locator('img')
  const stage = liaisonPortrait.locator('canvas[data-ready="true"]')
  async function expectNoControls(container) {
    assert.equal(await container.locator('[role="slider"], canvas[tabindex]').count(), 0)
    const settings = /キャラクター|会話設定|声・話し方・人格|人格・役割|プリセット/
    assert.equal(await page.getByRole('button', { name: settings, includeHidden: true }).count(), 0)
    assert.equal(await page.locator('dialog').filter({ hasText: settings }).count(), 0)
    assert.doesNotMatch(await page.locator('body').innerText(), /旧口調テスト|旧人格テスト|旧設定テスト/)
  }
  async function expectStill(container) {
    await container.locator('canvas').waitFor({ state: 'detached' })
    const image = container.locator('img')
    await image.waitFor()
    await image.evaluate((el) => el.decode())
    assert.equal(await image.evaluate((el) => getComputedStyle(el).opacity), '1', '静止画が透明です')
    await expectNoControls(container)
    assert.equal(await container.locator(imageSelector).count(), 1)
  }
  async function expectArt(container) {
    const canvas = container.locator('canvas[data-ready="true"][data-entrance="complete"]')
    await canvas.waitFor()
    await container.evaluate((el) =>
      Promise.all(
        el
          .getAnimations({ subtree: true })
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished),
      ),
    )
    assert.equal(await canvas.evaluate((el) => getComputedStyle(el).opacity), '1', '動く原画が透明です')
    assert.equal(
      await container.locator(imageSelector).evaluate((el) => getComputedStyle(el).opacity),
      '0',
      '動く原画に静止画が重なっています',
    )
    await expectNoControls(container)
  }

  // Measure the painted area, independent of panel gradients or CSS opacity.
  async function expectEntrance(container) {
    const [particles, portrait] = await container.locator('canvas').evaluate(async (el) => {
      const sample = document.createElement('canvas')
      sample.width = sample.height = 128
      const ctx = sample.getContext('2d', { willReadFrequently: true })
      function coverage() {
        ctx.clearRect(0, 0, 128, 128)
        ctx.drawImage(el, 0, 0, 128, 128)
        const pixels = ctx.getImageData(0, 0, 128, 128).data
        let sum = 0
        for (let i = 3; i < pixels.length; i += 4) sum += pixels[i]
        return sum / (128 * 128 * 255)
      }
      let first = 0
      const start = performance.now()
      while (performance.now() - start < 8000) {
        await new Promise(requestAnimationFrame)
        if (el.dataset.ready !== 'true') continue
        if (el.dataset.entrance === 'forming' && !first) first = coverage()
        if (el.dataset.entrance === 'complete') return [first, coverage()]
      }
      throw Error('ハヤトの登場が完了しません')
    })
    assert.ok(particles > 0 && portrait > 0.2 && particles < portrait / 2, '粒子から原画に変化しません')
  }

  // Observe every transition, even a replay that finishes before the next assertion.
  async function watchEntrance(container) {
    const guard = await container.locator('canvas').evaluateHandle((el) => {
      let replayed = false
      const observer = new MutationObserver(() => {
        if (el.dataset.entrance !== 'complete') replayed = true
      })
      observer.observe(el, { attributes: true, attributeFilter: ['data-entrance'] })
      return () => {
        observer.disconnect()
        return el.isConnected && !replayed && el.dataset.entrance === 'complete'
      }
    })
    return async () => {
      assert.ok(await guard.evaluate((check) => check()), '更新時に登場演出が再開しました')
      await guard.dispose()
    }
  }

  // Sample just the Canvas2D surface. CSS effects on the surrounding panel
  // should not make a blank or static portrait appear to pass this check.
  async function expectMotion(canvas, moving = true) {
    const changed = await canvas.evaluate(async (el, moving) => {
      if (!el.getContext('2d')) throw Error('ハヤトの描画にCanvas2Dを使っていません')
      const sample = document.createElement('canvas')
      sample.width = sample.height = 128
      const ctx = sample.getContext('2d', { willReadFrequently: true })
      function pixels() {
        ctx.clearRect(0, 0, 128, 128)
        ctx.drawImage(el, 0, 0, 128, 128)
        return ctx.getImageData(0, 0, 128, 128).data
      }
      const first = pixels()
      if (!first.some((v) => v)) throw Error('ハヤトの原画が空です')
      for (let i = 0; i < (moving ? 8 : 2); i++) {
        await new Promise((resolve) => setTimeout(resolve, 160))
        if (pixels().some((v, i) => v !== first[i])) return true
      }
      return false
    }, moving)
    assert.equal(changed, moving, moving ? 'ハヤトが静止しています' : '非表示でも描画しています')
  }

  // Hold the lazy renderer, leaving the original image free to load. Simulate
  // a missing Canvas2D context only in the document under test.
  async function delayedArt(hash, container, fail = false) {
    const chunk = '**/assets/hayatoArt-*.js'
    const gate = Promise.withResolvers()
    await page.route(
      chunk,
      async (route) => {
        await gate.promise
        return route.continue()
      },
      { times: 1 },
    )
    const [response] = await Promise.all([
      page.waitForResponse('**/assets/hayato-*.' + imageExtension),
      page.waitForRequest(chunk).then(async () => {
        try {
          await container.locator(imageSelector).evaluate((el) => el.decode())
          if (fail) {
            await page.evaluate(() => {
              const getContext = HTMLCanvasElement.prototype.getContext
              HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
                if (kind !== '2d') return getContext.call(this, kind, ...args)
                document.documentElement.dataset.canvasUnavailable = 'true'
                return null
              }
            })
          }
        } finally {
          gate.resolve()
        }
        if (!fail) await expectEntrance(container)
      }),
      screen(hash),
    ])
    const src = await container.locator(imageSelector).evaluate((el) => el.currentSrc)
    assert.equal(response.url(), src)
    const reference = await readFile(new URL('../src/hayato.' + imageExtension, import.meta.url))
    assert.ok((await response.body()).equals(reference), '標準の画像がハヤトの原画と異なります')
    if (fail) {
      await page.locator('html[data-canvas-unavailable="true"]').waitFor({ state: 'attached' })
      await expectStill(container)
    } else {
      await expectArt(container)
      await expectMotion(container.locator('canvas'))
    }
  }

  async function cockpit(snapshot, expectedRoutines = routines) {
    const assertNoReplay = await watchEntrance(homePortrait)
    const jobs = snapshot.state.assignments
    const ordinary = jobs.filter((job) => !job.presetId)
    assert.deepEqual(
      jobs.filter((job) => job.presetId),
      expectedRoutines,
    )
    const registrations = new Set()
    for (const employee of snapshot.directory) {
      assert.equal(employee.agent.name, 'va-' + employee.id.replaceAll('-', ''))
      assert.ok(Number.isInteger(employee.agent.revision) && employee.agent.revision > 0)
      registrations.add(employee.agent.name)
    }
    assert.equal(registrations.size, snapshot.directory.length)
    const liaison = page.getByRole('link', { name: '連絡官と話す' })
    assert.equal(await liaison.getAttribute('href'), '#liaison')
    assert.equal(await link('ハヤトに相談').getAttribute('href'), '#liaison')
    assert.equal(await button('業務を委託').count(), 0)
    assert.match(await page.locator('body').innerText(), /AIハヤト/)
    assert.doesNotMatch(await page.locator('body').innerText(), /経営コックピット|秘書|別班/)
    if (!snapshot.endpoints.some((e) => e.protocol === 'LLM'))
      assert.match(await page.locator('body').innerText(), /会話モデル未設定/)
    const views = { ワークフロア: 'floor', 組織図: 'org', 業務フロー: 'flow' }
    for (const width of ordinary.length ? [390, 649, 1280] : [1440, 827, 649, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : width === 649 ? 828 : 900 })
      await checkWidth('作戦室')
      if (!ordinary.length) await capture('presets-' + width)
      for (const [view, key] of Object.entries(views)) {
        await button(view).click()
        for (const other of Object.keys(views)) {
          assert.equal(await button(other).getAttribute('aria-pressed'), String(other === view), view)
        }
        const team = page.locator('.value-team[data-value-group="vivant-operations"]')
        assert.equal(await team.count(), 1)
        assert.equal(await team.locator('.value-row').count(), 5)
        assert.match(await team.innerText(), /Vivantの安定運用と継続改善/)
        const toggle = team.locator('.value-toggle')
        await toggle.click()
        assert.equal(await team.locator('.value-row:visible').count(), 0)
        await toggle.click()
        const writing = page.locator('.value-team[data-value-group="vivant-transparency"]')
        const expand = writing.locator('.value-toggle')
        if ((await expand.getAttribute('aria-expanded')) === 'false') await expand.click()
        assert.equal(await writing.locator('.value-row:visible').count(), 1)
        for (const preset of routines) {
          const row = (preset.presetId === 'blog' ? writing : team)
            .locator('.value-row')
            .filter({ has: page.locator('a[href="#job/' + preset.id + '"]') })
          assert.ok((await row.innerText()).includes(preset.steps[0].name))
          assert.equal(await row.getAttribute('data-approved'), 'true')
          assert.doesNotMatch(await row.innerText(), /設計案/)
        }
        await checkWidth(view)
        if (ordinary.length && width === 1280) await capture('jobs-' + key + '-' + width)
      }
      for (const job of jobs) {
        await page
          .locator('a[href="#job/' + job.id + '"]:visible')
          .first()
          .waitFor()
      }
      await button('経営ボード').click()
      const board = page.getByRole('region', { name: 'AI経営ボード' })
      await board.waitFor()
      assert.equal(await board.locator('.board-seats > button').count(), 5)
      for (const [role, name] of Object.entries(boardNames)) {
        const seat = board.locator('.board-seats > button').filter({ hasText: name })
        await seat.getByText(role, { exact: true }).waitFor()
      }
      const approved = ordinary.find((job) => job.board?.status === 'approved')
      if (approved) {
        const card = board.locator('a[href="#job/' + approved.id + '"]')
        await card.getByText(approved.title || approved.brief, { exact: true }).waitFor()
        assert.match(await card.innerText(), /次回の点検予定/)
        await board.getByText(/日次の議題と実施予定を確認/).waitFor()
      }
      await checkWidth('経営ボード')
      if (approved && (width === 390 || width === 1280)) await capture('board-room-' + width)
      await button('本部メンバー').click()
      const staff = page.getByRole('region', { name: '本部メンバー' })
      await staff.getByText('業務デザイナー', { exact: true }).waitFor()
      assert.equal(await staff.locator('.directory-entry').count(), 7)
      await staff.getByText('Hosted Agent 未配備', { exact: true }).waitFor()
      const find = staff.getByRole('searchbox', { name: /Hosted Agentの登録予定名/ })
      for (const [name, title] of [
        ['AIハヤト', '連絡官'],
        ['AIアヤ', '業務デザイナー'],
        ['AIツカサ', '組織デザイナー'],
        ['AIツナグ', '接続設計担当'],
        ['AIレイ', '分析担当'],
        ['AIシオリ', 'ファクトチェッカー'],
        ['AIリツ', '独立レビュー担当'],
      ]) {
        const row = staff.locator('summary').filter({ hasText: name }).filter({ hasText: 'Vivant本部' })
        assert.equal(await row.count(), 1)
        assert.equal((await row.innerText()).split(name).length, 2)
        await row.getByText(title, { exact: true }).waitFor()
      }
      await find.fill('連絡官')
      await staff.getByText('AIハヤト', { exact: true }).waitFor()
      await find.fill('AIレイ')
      await staff.getByText('分析担当', { exact: true }).waitFor()
      const resident = snapshot.hayato
      assert.ok(resident.pid && resident.name === 'Microsoft Agent Framework')
      assert.equal(
        resident.employeeId,
        snapshot.directory.find((e) => e.scope === 'platform' && e.role === 'AIハヤト').id,
      )
      assert.deepEqual(resident.agent, snapshot.directory.find((e) => e.id === resident.employeeId).agent)
      await find.fill(resident.employeeId)
      await staff.locator('summary').click()
      await staff.getByText(String(resident.pid), { exact: true }).waitFor()
      await checkWidth('ハヤトの専用プロセス')
      await staff.locator('summary').click()
      const person = snapshot.directory.find((e) => e.id === resident.employeeId)
      await find.fill(person.agent.name)
      assert.equal(await staff.locator('.directory-entry').count(), 1)
      await staff.locator('summary').click()
      await staff.getByText(person.agent.name, { exact: true }).waitFor()
      await staff.getByText(`第${person.agent.revision}版`, { exact: true }).waitFor()
      await staff.getByText(person.status === 'active' ? '起動可' : '起動不可', { exact: true }).waitFor()
      assert.equal(await staff.getByText('未連携', { exact: true }).count(), 2)
      await checkWidth('本部メンバー')
      await find.fill('')
      await button('AI社員名簿').click()
      const directory = page.getByRole('region', { name: 'AI社員名簿' })
      await directory.waitFor()
      assert.equal(
        await directory.locator('.directory-entry').count(),
        snapshot.directory.filter((e) => e.scope !== 'platform').length,
      )
      assert.doesNotMatch(await directory.innerText(), /Vivant本部|AIハヤト|AIツナグ|AIリツ/)
      await checkWidth('AI社員名簿')
      if (ordinary.length && (width === 390 || width === 1280)) await capture('agent-registration-' + width)
      if (ordinary.length) {
        await directory.getByRole('searchbox', { name: /Hosted Agentの登録予定名/ }).fill('AIアオイ')
        assert.equal(await directory.locator('.directory-entry').count(), 1)
        const summary = await directory.locator('summary').innerText()
        assert.match(summary, /AIアオイ/)
        assert.match(summary, /照合/)
      }
      await button('ワークフロア').click()
      if (width === 649) {
        await button('組織を拡大').click()
        const expanded = page.getByRole('dialog', { name: 'AI組織の稼働状況' })
        await expanded.waitFor()
        if (ordinary.length) {
          await expanded.getByRole('button', { name: '工程2 作成 AIレン', exact: true }).click()
          await expanded.getByText('変更を一覧化', { exact: true }).waitFor()
          await button('業務フロー').click()
          await expanded.getByText('変更を一覧化', { exact: true }).waitFor()
        }
        await page.keyboard.press('Escape')
        await expanded.waitFor({ state: 'hidden' })
        await button('ワークフロア').click()
        if (!ordinary.length) assert.ok(await link('ハヤトに相談').isVisible())
        await page.getByRole('button', { name: /^本日の成果物/ }).click()
        await page.getByRole('dialog').waitFor()
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
      }
    }
    await assertNoReplay()
    assert.deepEqual(await readState(), snapshot, '表示切替で台帳が変わりました')
  }

  await delayedArt('home', homePortrait)
  const original = await homePortrait.locator('img').getAttribute('src')
  const smallPortrait = silver ? original : original + '#portrait'
  await cockpit(initial)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expectStill(homePortrait)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expectArt(homePortrait)
  const brief = '毎週、納期が変わった注文だけ教えてください。'
  const outcome = '注文番号と変更前後の納期を一覧にする。未回答は別に示す。'
  const source = { name: '発注台帳', scope: '注文番号と納期のみ、閲覧権限で参照する。' }
  const rules = '金曜に前回との差を確認し、責任者が承認する。仕入先への連絡はしない。'
  const step = { role: '納期照合担当', instruction: '注文番号ごとに前回の納期と比較する。' }
  await page.setViewportSize({ width: 390, height: 844 })
  await link('ハヤトに相談').click()
  await field('連絡官への相談').waitFor()
  assert.equal(await field('委託したい業務').count(), 0)
  const rejected = await fetch(origin + '/api/command', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Vivant': 'local' },
    body: JSON.stringify({
      action: 'commission',
      text: brief,
      requestId: crypto.randomUUID(),
      expectedSeq: initial.seq,
    }),
  })
  assert.ok([403, 422].includes(rejected.status), '旧画面から新規業務を作成できてしまいます')
  assert.deepEqual(await readState(), initial)
  await screen('blog')
  assert.deepEqual(initial.blog, [])
  await page.getByRole('heading', { name: '経営ボードの5つの視点' }).waitFor()
  for (const name of Object.values(boardNames))
    assert.ok((await page.locator('body').innerText()).includes(name))
  assert.equal(
    await link('掲載業務を見る').getAttribute('href'),
    '#job/' + routines.find((j) => j.presetId === 'blog').id,
  )
  await screen('jobs')
  assert.equal(await page.locator('.jobs-team').count(), 2)
  assert.equal(await button('提供価値でまとめる').count(), 0)
  const routineRows = page.locator('.job-directory-row')
  assert.equal(await routineRows.count(), routines.length)
  assert.equal(await button('ごみ箱へ移動').count(), 0)
  for (const preset of routines) {
    const row = routineRows.filter({ has: page.locator('a[href="#job/' + preset.id + '"]') })
    const thread = initial.state.threads.find((entry) => entry.jobId === preset.id)
    assert.equal(await row.count(), 1)
    assert.equal(await row.locator('a[href="#liaison/' + thread.id + '"]').count(), 1)
    assert.match(await row.innerText(), /定例.*毎(日|週)/)
    assert.match(await row.innerText(), /標準承認済み/)
    assert.doesNotMatch(await row.innerText(), /承認後に決定/)
    assert.match(await row.innerText(), /累計概算.*記録なし/)
  }
  const daily = routines.find((item) => item.presetId === 'daily')
  await page.locator('a[href="#job/' + daily.id + '"]').click()
  await openReadOnlyJob(daily.id)
  await link('ハヤトとの会話を開く').click()
  await selectTab('業務設計')
  assert.equal(await button('情報源を追加').count(), 0)
  assert.equal(await button('AIに設計を依頼').count(), 0)
  await selectTab('経営ボード')
  assert.equal(await button('開始審議を依頼').count(), 0)
  assert.ok(await button('この業務を個別に点検').isDisabled())
  await selectTab('実行・成果物')
  assert.equal(await page.getByLabel('今回の入力').count(), 0)
  assert.ok(await button('定例業務を今すぐ実行').isDisabled())
  assert.deepEqual((await readState()).state, initial.state)
  console.log(
    '標準承認済みの定例6件を通常一覧・詳細・連絡官で確認し、未設定時の実行・編集・削除がないことを確認しました。',
  )
  await page.goto('about:blank')
  const id = await seedLegacyJob(brief, initial.seq)
  await page.goto(origin + '/')
  await page.getByRole('heading', { level: 1, name: '作戦室' }).waitFor()
  await page.getByRole('link', { name: '運用モデル' }).click()
  await page.getByRole('heading', { level: 1, name: '現在の運用設定' }).waitFor()
  assert.equal(await button('自動運用を開始').count(), 0)
  await page.goto('about:blank')
  await checkTrash(id, id)
  await page.goto(origin + '/#jobs')
  const editor = page.getByRole('dialog', { name: '提供価値でまとめる' })
  await button('提供価値でまとめる').click()
  await editor.getByLabel('チーム名').fill('会議の合意を実行につなげる')
  await editor.getByLabel('提供価値', { exact: true }).fill('参加者が次の行動を把握できる')
  await save('保存する', 'setValueGroup', editor)
  await editor.waitFor({ state: 'hidden' })
  await page.reload()
  await page.locator('.jobs-team summary').filter({ hasText: '会議の合意を実行につなげる' }).waitFor()
  await button('チームを変更').click()
  await editor.getByRole('combobox').selectOption('vivant-operations')
  await save('保存する', 'setValueGroup', editor)
  await editor.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.jobs-team .job-directory-row').count(), routines.length + 1)
  await button('チームを変更').click()
  await editor.getByRole('combobox').selectOption('')
  await save('保存する', 'setValueGroup', editor)
  await editor.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.jobs-team .job-directory-row').count(), routines.length)
  await page
    .locator('a[href="#job/' + id + '"]')
    .first()
    .click()
  await openReadOnlyJob(id)
  await link('ハヤトとの会話を開く').click()
  await page.waitForURL(origin + '/#liaison/' + id)
  await selectTab('業務設計')
  await page.waitForURL(origin + '/#liaison/' + id + '/design')
  await page.setViewportSize({ width: 1280, height: 900 })
  await field('成果と完了条件').fill(outcome)
  await save('次へ', 'outcome')
  await field('情報源の名前').fill(source.name)
  await field('必要な情報と権限').fill(source.scope)
  assert.equal(await field('接続方法').inputValue(), 'unknown')
  await field('接続方法').selectOption('WEB')
  await field('Webの取得方法').selectOption('vivant-web-crawl')
  await field('公開ページのURL').fill('https://example.org/articles/')
  assert.equal(await field('開始ページを含む上限').inputValue(), '3')
  await page.getByText('巡回先と抽出箇所を絞る', { exact: true }).click()
  await field('対象パス').fill('/articles/updates\n/articles/updates\n')
  await field('除外パス').fill('/articles/updates/old')
  await field('各リンク先で抽出する要素').fill('article')
  assert.equal(await field('対象パス').inputValue(), '/articles/updates')
  assert.equal(await field('開始ページを含む上限').inputValue(), '3')
  await field('Webの取得方法').selectOption('vivant-web-scrape')
  assert.equal(await field('公開ページのURL').inputValue(), '')
  await field('抽出する要素').fill('table.prices')
  await field('接続方法').selectOption('unknown')
  await save('情報源を保存', 'source')
  await field('手順と承認条件').fill(rules)
  await save('設計に進む', 'rules')
  await field('工程1の職務').fill(step.role)
  await field('工程1の指示').fill(step.instruction)
  await button('共通確認1 ファクトチェッカー AIシオリ').click()
  const checkPanel = page.getByRole('region', { name: '共通確認1の詳細' })
  await checkPanel.getByText('本部の確認工程・編集不可').waitFor()
  assert.match(await checkPanel.innerText(), /根拠のリサーチ/)
  assert.equal(await checkPanel.getByRole('textbox').count(), 0)
  await button('工程を追加').click()
  await field('工程2の職務').fill('確認')
  assert.ok(await button('設計案を保存').isDisabled())
  await button('次の工程').click()
  await checkPanel.waitFor()
  assert.equal(await checkPanel.getByRole('button', { name: /削除/ }).count(), 0)
  await button('前の工程').click()
  assert.equal(await field('工程2の職務').inputValue(), '確認')
  await button('工程2を削除').click()
  await button('工程1 ' + step.role).click()
  assert.equal(await field('工程1の指示').inputValue(), step.instruction)
  await page.keyboard.press('Escape')
  await field('工程1の指示').waitFor({ state: 'hidden' })
  const plan = await save('設計案を保存', 'plan')
  assert.deepEqual(
    plan.state.assignments.filter((job) => job.presetId),
    routines,
  )
  const ordinary = plan.state.assignments.filter((job) => !job.presetId)
  assert.equal(ordinary.length, 1)
  const [job] = ordinary
  assert.equal(job.id, id)
  assert.equal(job.brief, brief)
  assert.equal(job.outcome, outcome)
  assert.equal(job.rules, rules)
  assert.deepEqual(job.sources, [{ ...source, route: 'unknown', endpoint: '', operation: '' }])
  assert.deepEqual(job.steps, [step])
  assert.equal(job.approved, false)
  assert.deepEqual(job.results, [])
  assert.ok(!plan.state.active)
  await expectBlocked(plan, 'approve')
  await expectBlocked(plan, 'run')
  assert.deepEqual(await readState(), plan, '拒否した操作で台帳が変わりました')
  await page.goto('about:blank')
  await stop()
  const restarted = await start()
  assert.notEqual(restarted.hayato.id, plan.hayato.id)
  assert.equal(restarted.hayato.employeeId, plan.hayato.employeeId)
  assert.deepEqual(restarted.hayato.agent, plan.hayato.agent)
  assert.equal(restarted.hayato.state, 'ready')
  assert.equal(restarted.hayato.runs, 0)
  assert.deepEqual(
    restarted,
    {
      ...plan,
      hayato: { ...plan.hayato, id: restarted.hayato.id, pid: restarted.hayato.pid },
    },
    '再起動後に業務・履歴が一致しません',
  )
  for (const hash of Object.keys(headings)) await screen(hash)
  await delayedArt('liaison', liaisonPortrait, true)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await screen('liaison')
  await expectStill(liaisonPortrait)
  assert.equal(await portrait.getAttribute('src'), original)
  const captureStage = async (locator, name) => {
    if (screenshots) await locator.screenshot({ path: join(screenshots, 'hayato-' + name + '.png') })
  }
  await captureStage(portrait, 'still')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expectArt(liaisonPortrait)
  await expectMotion(stage)
  await delayedArt('liaison', liaisonPortrait)
  assert.ok(await button('音声を開始').isDisabled())
  const voiceConsole = page.locator('.voice-console')
  assert.doesNotMatch(await voiceConsole.innerText(), /shida|harema|前回の声/i)
  await captureStage(stage, 'idle')
  await page.evaluate(() => {
    Object.defineProperties(document, {
      hidden: { value: true, configurable: true },
      visibilityState: { value: 'hidden', configurable: true },
    })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  })
  await expectMotion(stage, false)
  await page.evaluate(() => {
    delete document.hidden
    delete document.visibilityState
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  })
  await expectMotion(stage)
  await captureStage(stage, 'resumed')
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth('ハヤトの原画')
  await expectArt(liaisonPortrait)
  if (screenshots) await page.screenshot({ path: join(screenshots, 'hayato-mobile.png') })
  await page.setViewportSize({ width: 1280, height: 900 })
  if (screenshots) await page.screenshot({ path: join(screenshots, 'hayato-preview.png') })
  console.log(
    '作戦室と連絡官でハヤトの粒子からの登場、原画の動き、静止画への切り替え、非表示時の停止と再開を確認しました。',
  )
  assert.equal(await portrait.getAttribute('src'), original)
  console.log('古い設定が残っていても原画を表示し、未接続時は音声を開始できないことを確認しました。')
  assert.deepEqual(await readState(), restarted, 'ページを開くだけで台帳が変わりました')
  await page.goto('about:blank')
  await stop()
  simulate = true
  const connected = await start()
  const models = [testModel.name, '模擬推論', '模擬通話', '模擬判定']
  await page.route(origin + '/api/state', (route) =>
    route.fulfill({
      json: {
        ...connected,
        modelPlugins: undefined,
        officialCatalog: { ...foundryCatalog, source: '試験' },
        organization: { model: testModel.id, voice: true },
        boardRoute: { executionModel: testModel.id, name: models[1], effort: 'high' },
        advisors: [models[1]],
        voice: { configured: true, name: models[2] },
        decision: { name: models[3] },
        speech: true,
        modelCatalog: [
          {
            id: 'text',
            name: models[0],
            kind: 'text',
            status: 'ready',
            deployment: 'test-text',
            efforts: ['low', 'medium'],
            purpose: '会話・要約',
          },
          {
            id: 'think',
            name: models[1],
            kind: 'text',
            status: 'ready',
            efforts: ['high'],
            purpose: '専門検討',
          },
          { id: 'route', name: models[3], kind: 'decision', status: 'ready', efforts: [], purpose: '判定' },
          {
            id: 'gpt-6.3-astra',
            name: 'GPT-6.3 Astra',
            kind: 'text',
            status: 'unconfigured',
            efforts: [],
            purpose: '複雑な分析',
          },
          {
            id: 'image',
            name: '模擬画像',
            kind: 'image',
            status: 'unavailable',
            efforts: [],
            purpose: '画像生成',
          },
          {
            id: 'embed',
            name: '模擬埋め込み',
            kind: 'embedding',
            status: 'unconfigured',
            efforts: [],
            purpose: '類似検索',
          },
        ],
      },
    }),
  )
  await screen('tools')
  const webTable = page.getByRole('table', { name: '情報源と外部エージェント' })
  for (const tool of [
    '公開ページの取得',
    '公開サイトの巡回',
    'HTMLの部分抽出',
    'Microsoft Learn',
    'Azure Retail Prices API',
  ])
    await webTable.getByRole('rowheader', { name: tool }).waitFor()
  assert.equal(await webTable.locator('tbody tr').count(), 5)
  assert.equal(await page.getByRole('table', { name: '登録済みのモデル' }).count(), 0)
  await page.getByRole('navigation', { name: '外部接続' }).getByRole('link', { name: 'AIモデル' }).click()
  await page.waitForURL(origin + '/#connections')
  await screen('connections')
  assert.equal(await page.getByText('ツールはまだ登録されていません').count(), 0)
  const table = page.getByRole('table', { name: '登録済みのモデル' })
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), [
    'モデル名',
    'カテゴリ',
    '用途',
    '接続方式',
    '推論強度の候補',
    '利用状態',
  ])
  for (const name of models) {
    const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) })
    assert.equal(await row.count(), 1, name + ' のモデル名に説明が混在しています')
    const purpose = (await row.locator('td[data-label="用途"]').innerText()).trim()
    assert.ok(purpose && !purpose.includes(name), name + ' の用途が独立していません')
  }
  assert.equal(await table.getByRole('rowheader').count(), 6)
  assert.match(
    await table.getByRole('row').filter({ hasText: 'Azure Speech TTS' }).innerText(),
    /音声合成.*Speech REST API/s,
  )
  assert.match(
    await table.getByRole('row').filter({ hasText: 'Azure Speech STT' }).innerText(),
    /音声認識.*Speech REST API/s,
  )
  const choiceRow = table.getByRole('row').filter({ hasText: models[3] })
  assert.match(await choiceRow.innerText(), /工程.*モデルと推論強度を選定/)
  assert.doesNotMatch(await choiceRow.innerText(), /テスト専用|テストのみ/)
  assert.match(await choiceRow.innerText(), /承認済み工程での分類・振り分け/)
  assert.doesNotMatch(await table.innerText(), /接続テスト|接続未確認/)
  assert.deepEqual(await table.locator('[data-effort]').allTextContents(), ['low', 'medium', 'high'])
  assert.doesNotMatch(await table.innerText(), /提供外|未設定/)
  const categories = page.getByRole('group', { name: '登録済みのカテゴリ' })
  await categories.getByRole('button', { name: /^音声/ }).click()
  assert.equal(await table.getByRole('rowheader').count(), 2)
  await table.getByRole('button', { name: /Azure Speech TTS のカテゴリを編集/ }).click()
  const tags = page.getByRole('dialog', { name: 'カテゴリを編集' })
  await tags.getByLabel('新しいタグ名').fill('検証用')
  await tags.getByRole('button', { name: '追加', exact: true }).click()
  assert.equal(await tags.getByRole('button', { name: '検証用' }).getAttribute('aria-pressed'), 'true')
  await tags.getByRole('button', { name: 'キャンセル' }).click()
  await categories.getByRole('button', { name: /^すべて/ }).click()
  await page.getByRole('button', { name: /Foundry の追加候補/ }).click()
  const catalog = page.getByRole('region', { name: 'Foundry の追加候補' })
  const candidates = catalog.getByRole('table', { name: '追加候補のモデル' })
  assert.match(await candidates.getByRole('row').filter({ hasText: '模擬画像' }).innerText(), /提供外/)
  assert.match(await candidates.getByRole('row').filter({ hasText: '模擬埋め込み' }).innerText(), /未設定/)
  const catalogSearch = catalog.getByRole('searchbox', { name: '追加候補を検索' })
  const categoryFilter = catalog.getByRole('group', { name: '追加候補のカテゴリ' })
  await categoryFilter.getByRole('button', { name: /^画像生成/ }).click()
  assert.match(await candidates.innerText(), /模擬画像/)
  assert.doesNotMatch(await candidates.innerText(), /模擬埋め込み/)
  await categoryFilter.getByRole('button', { name: /^すべて/ }).click()
  await catalog.getByRole('button', { name: '次のページ' }).click()
  assert.equal(await catalog.getByLabel('ページ番号').inputValue(), '2')
  await catalogSearch.fill('GPT-6.3 Astra')
  assert.equal(await candidates.getByRole('rowheader', { name: 'gpt-6.3-astra', exact: true }).count(), 1)
  await catalog.getByLabel('提供元', { exact: true }).selectOption('OpenAI')
  assert.match(await candidates.innerText(), /複雑な分析/)
  await catalogSearch.fill('GPT-6.3 Responses API')
  assert.match(await candidates.innerText(), /Responses API/)
  await catalogSearch.fill('GPT-6.2 Chat Completions')
  await catalog.getByLabel('掲載地域', { exact: true }).selectOption('other')
  assert.match(await candidates.innerText(), /他地域で確認/)
  await candidates.getByRole('row').filter({ hasText: 'gpt-6.2-astra' }).locator('summary').click()
  assert.match(await candidates.innerText(), /japaneast/)
  await catalogSearch.fill('存在しない検索2026')
  await catalog.getByText('条件に合う候補はありません。').waitFor()
  await catalog.getByRole('button', { name: '条件を解除' }).click()
  assert.equal(await catalog.getByLabel('ページ番号').inputValue(), '1')
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth('用途別モデルと推論強度')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('about:blank')
  await page.unroute(origin + '/api/state')
  await page.goto(origin + '/#home')
  await page.getByRole('link', { name: /最初に、企業の原則を登録/ }).click()
  const setupDialog = page.getByRole('dialog', { name: '会社のナラティブ' })
  await setupDialog.waitFor()
  assert.match(await setupDialog.innerText(), /再設計して最適化し続ける/)
  await button('資料から入力').click()
  const companyText = [
    '物流の現場を支える',
    '待ち時間をなくす',
    '対話と信頼',
    '創業時から現場と共に歩んだ',
    '速度より正確さ',
    '外部送信は人間が担当',
  ].join('\n')
  await field('企業の資料').setInputFiles({
    name: '会社案内.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(companyText),
  })
  await field('会社案内.txtの本文').waitFor()
  await button('LLMで整理').click()
  await button('空欄に反映して確認').waitFor()
  await capture('narrative-materials')
  await button('空欄に反映して確認').click()
  await button('行動指針を確認').click()
  await button('登録する').waitFor()
  await capture('narrative-principles')
  const charter = await save('登録する', 'narrative')
  assert.equal(charter.state.narrative.version, 1)
  const readyRoutines = charter.state.assignments.filter((job) => job.presetId)
  assert.equal(readyRoutines.length, routines.length)
  for (const job of readyRoutines) {
    const before = routines.find((original) => original.id === job.id)
    assert.ok(Date.parse(job.nextReviewAt) > Date.parse(before.nextReviewAt))
    assert.deepEqual(job, {
      ...before,
      nextReviewAt: job.nextReviewAt,
      presetApproval: { ...before.presetApproval, charter: charter.state.narrative.version },
    })
  }
  assert.equal(charter.state.narrative.sources[0].quotes.mission, '物流の現場を支える')
  assert.equal(Object.keys(charter.state.narrative.principles).length, 5)
  await expectBlocked(charter, 'approve')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  console.log('企業資料を取り込み、引用を照合し、固定目的と社員5名の行動指針を確認して登録しました。')
  await page.goto(origin + '/#liaison/general')
  await expectArt(liaisonPortrait)
  await expectThread('general')
  assert.match(await threadLink('general').innerText(), /全業務を横断/)
  assert.equal(await threadList.locator('.thread-results a[href="#liaison/general"]').count(), 0)
  assert.equal(await button('スレッド名を変更').count(), 0)
  const assertNoChatReplay = await watchEntrance(liaisonPortrait)
  const dialogs = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type())
    return dialog.accept()
  })
  const handoff = page.getByRole('region', { name: '引き継ぎ要件' })
  const sendText = async (text) => {
    await field('連絡官への相談').fill(text)
    await save('連絡官に送る', 'chat')
    await page.locator('.chat-log .human-text').getByText(text, { exact: true }).waitFor()
  }
  await page.getByLabel('外部モデル').selectOption('sim')
  const resident = page.locator('.hayato-runtime')
  await resident.locator('summary').click()
  await resident.getByText(connected.hayato.employeeId, { exact: true }).waitFor()
  await resident.getByText(connected.hayato.agent.name, { exact: true }).waitFor()
  await resident.getByText(`Vivant 第${connected.hayato.agent.revision}版`, { exact: true }).waitFor()
  await resident.getByText(String(connected.hayato.pid), { exact: true }).waitFor()
  await checkWidth('ハヤトの実行環境')
  await capture('hayato-runtime')
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth('ハヤトの実行環境・モバイル')
  await capture('hayato-runtime-mobile')
  await page.setViewportSize({ width: 1280, height: 900 })
  await resident.locator('summary').click()
  const firstQuestion = 'Vivantって何ができる？'
  await sendText(firstQuestion)
  await page.getByRole('button', { name: /会話の記憶.*保存済み/ }).waitFor()
  assert.equal(await handoff.count(), 0, '通常の会話で引き継ぎが始まりました')
  assert.equal(await button('この内容で委託を始める').count(), 0)
  assert.equal(await button('会話から委託業務を下書きする').count(), 0)
  await assertNoChatReplay()
  const general = await readState()
  assert.deepEqual(general.state.chat, [])
  const threadId = await newThread()
  await page.getByLabel('外部モデル').selectOption('sim')
  await page.getByRole('button', { name: /会話の記憶.*履歴なし/ }).waitFor()
  const chatLog = page.locator('.chat-log')
  assert.equal(await chatLog.getByText(firstQuestion).count(), 0)
  await expectArt(liaisonPortrait)
  const assertNoDraftReplay = await watchEntrance(liaisonPortrait)
  const secondQuestion = '発注台帳を前回と比べて、毎週月曜に変更点を一覧にする仕事を引き継ぎたい。'
  await sendText(secondQuestion)
  await handoff.getByText('毎週月曜').waitFor()
  const withMessages = await readState()
  assert.deepEqual(withMessages.state.threads.find((t) => t.id === threadId).discussion, [])
  assert.equal(
    withMessages.threadActivity[threadId].firstText,
    Array.from(secondQuestion).slice(0, 40).join(''),
  )
  await handoff.getByText('一覧を作った後、誰が確認しますか？').waitFor()
  await sendText('私が確認します。やっぱり毎週金曜にしてください。')
  await handoff.getByText('毎週金曜').waitFor()
  assert.doesNotMatch(await handoff.innerText(), /毎週月曜|一覧の確認者/)
  assert.match(await handoff.innerText(), /依頼者が一覧を確認する/)
  assert.equal((await readState()).state.assignments.length, charter.state.assignments.length)
  assert.deepEqual(dialogs, [], '連絡官へのテキスト送信でダイアログが表示されました')
  await assertNoDraftReplay()
  assert.equal(await page.locator('.chat-log .ai-text img').first().getAttribute('src'), smallPortrait)
  await button('引き継ぎ要件を折りたたむ').click()
  await button('引き継ぎ要件を開く').click()
  for (const width of [390, 827, 1440, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await handoff.getByText('毎週金曜').waitFor()
    await expectThread(threadId)
    await checkWidth('引き継ぎ要件')
    await capture('handoff-' + width)
  }
  await page.getByRole('button', { name: /会話の記憶.*保存済み/ }).click()
  await page.getByText('資料を確認する', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog[open] .ai-text img').first().getAttribute('src'), smallPortrait)
  await checkWidth('引き継ぎメモ')
  await button('記憶を閉じる').click()
  assert.equal(await portrait.getAttribute('src'), original)
  await expectArt(liaisonPortrait)
  const threadName = '毎週の仕入れ確認'
  await button('スレッド名を変更').click()
  await field('スレッド名').fill(threadName)
  await save('変更を保存', 'renameThread')
  const currentThread = page.getByRole('region', { name: '現在のスレッド' })
  await currentThread.getByText(threadName, { exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await switchThread('general')
  await chatLog.getByText(firstQuestion, { exact: true }).waitFor()
  assert.equal(await chatLog.getByText(secondQuestion).count(), 0)
  assert.equal(await handoff.count(), 0)
  await capture('threads-mobile')
  await button('スレッド一覧を折りたたむ').click()
  await threadList.getByRole('searchbox').waitFor({ state: 'hidden' })
  await button('スレッド一覧を開く').click()
  await expectThread('general')
  await threadList.getByRole('searchbox').fill('仕入れ')
  assert.equal(await threadList.locator('.thread-results').getByRole('link').count(), 1)
  assert.ok(await threadLink('general').isVisible())
  await capture('thread-search-mobile')
  await save(threadName + 'をアーカイブ', 'archiveThread')
  await threadList.getByText(threadName, { exact: true }).waitFor({ state: 'hidden' })
  await threadList.getByRole('button', { name: /^アーカイブ/ }).click()
  await save(threadName + 'を復元', 'archiveThread')
  await threadList.getByRole('button', { name: /^会話/ }).click()
  await switchThread(threadId)
  await chatLog.getByText(secondQuestion, { exact: true }).waitFor()
  assert.equal(await chatLog.getByText(firstQuestion).count(), 0)
  assert.equal(await threadList.getByRole('searchbox').inputValue(), '')
  await page.reload()
  await handoff.getByText('毎週金曜').waitFor()
  await expectThread(threadId)
  await button('業務の下書きを作る').click()
  const review = page.getByRole('dialog')
  await review.waitFor()
  assert.match(await review.innerText(), /発注台帳の変更点を報告する/)
  assert.ok((await review.innerText()).includes(threadName))
  await checkWidth('業務登録の確認')
  await capture('thread-confirm-mobile')
  await page.keyboard.press('Escape')
  await review.waitFor({ state: 'hidden' })
  assert.deepEqual((await readState()).state.assignments, charter.state.assignments)
  await page.setViewportSize({ width: 1280, height: 900 })
  await button('業務の下書きを作る').click()
  const intake = await save('この業務を登録', 'intake')
  assert.deepEqual(dialogs, [], '整理済みの要件の転記でブラウザの確認ダイアログが表示されました')
  assert.equal(intake.state.assignments.length, charter.state.assignments.length + 1)
  const transferredId = intake.state.threads.find((thread) => thread.id === threadId).jobId
  const transferred = intake.state.assignments.find((job) => job.id === transferredId)
  assert.ok(
    transferred && !transferred.presetId && !charter.state.assignments.some((j) => j.id === transferred.id),
  )
  assert.equal(transferred.approved, false)
  assert.equal(transferred.sources[0].route, 'unknown')
  assert.equal(transferred.sources[0].endpoint, '')
  assert.match(transferred.rules, /依頼者が一覧を確認する/)
  assert.match(JSON.stringify(transferred), /毎週金曜/)
  assert.doesNotMatch(JSON.stringify(transferred), /毎週月曜/)
  await page.waitForURL(origin + '/#liaison/' + threadId + '/manage')
  await expectThread(threadId)
  await expectTab('業務設計')
  assert.equal(await journey.getByRole('link').count(), 6)
  await checkWidth('連絡官の業務設計')
  await page.getByRole('button', { name: '発注台帳を編集' }).click()
  await field('接続方法').selectOption('manual')
  await save('情報源を保存', 'source')
  await page.getByRole('combobox', { name: '外部モデル（設計・実行）' }).selectOption('sim')
  const designed = await save('AIに設計を依頼', 'design')
  const designTitle = '発注台帳の変更確認'
  const designedJob = designed.state.assignments.find((j) => j.id === transferred.id)
  assert.equal(designedJob.title, designTitle)
  assert.equal(designedJob.brief, transferred.brief)
  assert.equal(designed.state.threads.find((t) => t.id === threadId).title, designTitle)
  await currentThread.getByText(designTitle, { exact: true }).waitFor()
  await threadLink(threadId).getByText(designTitle, { exact: true }).waitFor()
  assert.equal(await button('スレッド名を変更').count(), 0)
  const designer = page.locator('.agent-roster[data-kind="design"] .agent-role').first()
  await designer.waitFor({ state: 'attached' })
  assert.match(await designer.textContent(), /AIツカサ組織デザイナー/)
  assert.deepEqual(
    designedJob.steps.map((step) => step.name),
    ['AIアオイ', 'AIレン'],
  )
  assert.equal(designedJob.boardQueue, 'launch')
  assert.equal(designedJob.approved, false)
  assert.equal(designed.directory.filter((e) => e.scope === transferred.id).length, 0)
  await expectTab('サンドボックス', 45000)
  await selectTab('経営ボード')
  const report = visiblePanel.filter({
    has: page.getByRole('heading', { name: '経営ボード', exact: true }),
  })
  await report.locator('.board-count[data-approved="true"]').waitFor()
  assert.match(await report.innerText(), /全員承認\s+5 \/ 5/)
  const trialState = await readState()
  const draft = trialState.state.assignments.find((j) => j.id === transferred.id)
  const permit = draft.candidate.decision
  assert.equal(draft.approved, false)
  assert.equal(permit.stage, 'pre')
  assert.equal(permit.agents.length, 7)
  assert.ok(permit.agents.some((a) => a.role === '接続設計担当'))
  assert.ok(permit.agents.some((a) => a.role === '分析担当'))
  assert.ok(permit.analysis)
  assert.ok((await report.innerText()).includes(permit.analysis))
  assert.equal(trialState.directory.filter((e) => e.scope === transferred.id).length, 0)
  await selectTab('業務設計')
  const flow = page.getByRole('list', { name: '工程の流れ' })
  assert.deepEqual(await flow.locator('.flow-caption > span').allTextContents(), [
    '照合',
    '作成',
    'ファクトチェッカー',
    '独立レビュー担当',
  ])
  assert.deepEqual(await flow.locator('.flow-caption > strong').allTextContents(), [
    'AIアオイ',
    'AIレン',
    'AIシオリ',
    'AIリツ',
  ])
  assert.equal(await flow.getByRole('listitem').last().innerText(), '成果物')
  await flow.getByRole('button', { name: '工程1 照合 AIアオイ', exact: true }).click()
  assert.equal(await field('工程1の指示').inputValue(), '差異を確認')
  await button('次の工程').click()
  assert.equal(await field('工程2の指示').inputValue(), '変更を一覧化')
  for (const width of [390, 827, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await checkWidth('工程図と詳細パネル')
    await capture('workflow-' + width)
  }
  await button('次の工程').click()
  await page.getByRole('region', { name: '共通確認1の詳細' }).waitFor()
  await button('次の工程').click()
  const finalCheck = page.getByRole('region', { name: '共通確認2の詳細' })
  await finalCheck.waitFor()
  assert.match(await finalCheck.innerText(), /先の判定を見ずに原資料を自ら確認/)
  assert.match(await finalCheck.innerText(), /両方で合格/)
  assert.equal(await finalCheck.getByRole('textbox').count(), 0)
  assert.equal(await finalCheck.getByRole('button', { name: /削除/ }).count(), 0)
  assert.ok(await button('次の工程').isDisabled())
  await checkWidth('共通確認と納品条件')
  await button('工程の詳細を閉じる').click()
  await selectTab('実行・成果物')
  assert.equal(await button('チームを生成して実行').count(), 0)
  await selectTab('サンドボックス')
  const trial = button('隔離試行と再審議')
  assert.ok(await trial.isDisabled())
  const material = '変更なしの行\n'.repeat(620) + '変更は末尾の1件'
  await field('試行用の入力').fill(material)
  assert.equal(await field('試行用の入力').inputValue(), material)
  await page.setViewportSize({ width: 390, height: 900 })
  await checkWidth('隔離試行の準備')
  if (screenshots)
    await visiblePanel.getByRole('region', { name: '試行の準備' }).screenshot({
      path: join(screenshots, 'board-trial-390.png'),
      animations: 'disabled',
    })
  await trial.click()
  await expectTab('実行・成果物', 45000)
  await page.getByText('まだ成果物はありません。', { exact: true }).waitFor()
  await selectTab('サンドボックス')
  await visiblePanel.getByText('独立検査を通過', { exact: true }).waitFor()
  await selectTab('経営ボード')
  await report.locator('[data-stage="post"] .board-count[data-approved="true"]').waitFor()
  await report.getByRole('region', { name: '隔離試行の結果' }).waitFor()
  const accepted = await readState()
  const approved = accepted.state.assignments.find((j) => j.id === transferred.id)
  assert.ok(approved.approved && approved.nextReviewAt && !approved.boardQueue && !approved.results.length)
  assert.equal(approved.candidate, undefined)
  assert.equal(approved.board.stage, 'post')
  assert.equal(approved.board.trial.preId, permit.id)
  assert.equal(approved.board.trial.passed, true)
  const [postMinute, preMinute] = accepted.boardKnowledge.minutes
  assert.equal(await report.locator('.review-row').count(), 2)
  assert.equal(approved.board.kind, 'launch')
  assert.equal(approved.board.votes.length, 5)
  assert.equal(approved.board.agents.length, 5)
  assert.ok(approved.board.agents.every((a) => a.outcome === 'completed' && a.state === 'released'))
  assert.equal(
    new Set([...permit.agents, ...approved.board.agents].map((a) => a.runtime.sessionId)).size,
    12,
  )
  for (const [role, name] of Object.entries(boardNames)) {
    const vote = approved.board.votes.find((v) => v.role === role)
    assert.ok(vote?.approve && vote.name === name)
    const employee = accepted.directory.find((e) => e.scope === 'platform' && e.role === role)
    assert.equal(vote.employeeId, employee.id)
    const line = report
      .locator('[data-stage="post"] .board-votes li[data-approved="true"]')
      .filter({ hasText: name })
    await line.getByText(vote.reason, { exact: true }).waitFor()
  }
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await checkWidth('審議結果')
    if (screenshots)
      await report.screenshot({
        path: join(screenshots, 'board-report-' + width + '.png'),
        animations: 'disabled',
      })
  }
  console.log('試行前の5票、手渡し試行、試行後の5票、配置と次回定例会議の登録を確認しました。')
  // Read-only display regression. Do not write a fabricated decision to the
  // ledger or submit any actions while previewing old or interrupted reviews.
  const previewReview = async (patch, active) => {
    await page.goto('about:blank')
    const json = structuredClone(accepted)
    Object.assign(
      json.state.assignments.find((j) => j.id === transferred.id),
      patch,
    )
    if (active) json.state.active = active
    await page.unroute(origin + '/api/state')
    await page.route(origin + '/api/state', (route) => route.fulfill({ json }))
    await page.goto(origin + '/#liaison/' + threadId + '/manage')
    await expectThread(threadId)
    assert.equal(await button('リスクを引き受けて運用を許可').count(), 0)
  }
  const held = {
    ...approved.board,
    id: crypto.randomUUID(),
    status: 'held',
    risks: [{ role: 'CRO', risk: '出典を確認できません。', mitigation: '資料を再確認してください。' }],
    votes: approved.board.votes.map((vote) => ({ ...vote, approve: vote.role !== 'CRO' })),
  }
  // An in-progress ballot is visible in the originating thread and cannot
  // authorize execution. Keep this view entirely in the intercepted response.
  await previewReview(
    { approved: false, board: undefined },
    {
      id: crypto.randomUUID(),
      target: transferred.id,
      action: 'approve',
      since: permit.at,
      role: '経営ボード',
      review: {
        phase: 'voting',
        stage: 'pre',
        round: 2,
        revision: 1,
        steps: draft.steps,
        directives: ['担当者を再確認'],
        analysis: permit.analysis,
        votes: permit.votes.slice(0, 2),
      },
    },
  )
  await expectTab('経営ボード')
  const live = report.locator('.live-review')
  assert.equal(await live.locator('[data-status="審議中"]').count(), 3)
  assert.equal(await live.locator('.live-vote').count(), 2)
  assert.ok((await live.innerText()).includes(permit.votes[0].reason))
  await selectTab('実行・成果物')
  assert.equal(await button('チームを生成して実行').count(), 0)
  await previewReview({ approved: false, board: { ...held, stage: undefined, trial: undefined } })
  await expectTab('業務設計')
  assert.ok(await button('試行前審議を依頼').isEnabled())
  await selectTab('実行・成果物')
  assert.equal(await button('チームを生成して実行').count(), 0)
  await previewReview({ approved: false, board: undefined, lastReview: held })
  await expectTab('人間承認')
  await selectTab('実行・成果物')
  assert.equal(await button('チームを生成して実行').count(), 0)
  await selectTab('人間承認')
  assert.ok(await button('再検討を依頼').isDisabled())
  assert.ok(await button('設計に戻す').isDisabled())
  await field('判断理由').fill('照合条件を追加してください。')
  assert.ok(await button('再検討を依頼').isEnabled())
  assert.ok(await button('設計に戻す').isEnabled())
  assert.ok(await button('見送り').isEnabled())
  await selectTab('経営ボード')
  await selectTab('人間承認')
  assert.equal(await field('判断理由').inputValue(), '照合条件を追加してください。')
  await page.goto(origin + '/#approvals')
  await field('判断理由').fill('資料の再確認が必要')
  assert.ok(await button('再検討を依頼').isEnabled())
  assert.equal(await button('再編を承認して切り替え').count(), 0)
  await button('審議の経緯').click()
  await page.locator('.ap-round').last().locator('summary').first().click()
  assert.match(await page.locator('.ap-round').last().innerText(), /保留/)
  await previewReview({ lastReview: { ...held, kind: 'improvement' } })
  await expectTab('人間承認')
  assert.match(await visiblePanel.innerText(), /保留\s+承認 4 \/ 5/)
  await button('再検討を依頼').waitFor()
  assert.equal(await button('設計に戻す').count(), 0)
  await selectTab('実行・成果物')
  await button('チームを生成して実行').waitFor()
  await page.goto(origin + '/#approvals')
  await field('判断理由').waitFor()
  assert.match(await page.locator('.ap-header').innerText(), /日次改善/)
  await previewReview({ reviewError: '日次点検を中断しました。' })
  await expectTab('経営ボード')
  assert.match(await report.getByRole('alert').innerText(), /日次点検を中断/)
  assert.ok(await button('この業務を再点検').isEnabled())
  await selectTab('実行・成果物')
  await button('チームを生成して実行').waitFor()
  // Only the pair of votes linked by the same trial can expose the weekly
  // switch. A prior-format pending record can still be dismissed.
  const weekly = crypto.randomUUID()
  const finalVote = approved.board
  for (const complete of [false, true]) {
    await page.goto('about:blank')
    await page.unroute(origin + '/api/state')
    const json = structuredClone(accepted)
    json.boardRoute = { executionModel: testModel.id, name: '模擬審議', effort: 'high' }
    json.state.pendingPortfolio = {
      id: weekly,
      target: approved.id,
      groups: [[approved.id]],
      portfolio: {
        status: 'pending',
        meetingId: weekly,
        before: [{ id: approved.id, title: approved.title, steps: approved.steps }],
        after: [],
        moves: [],
      },
      rounds: complete ? [permit, finalVote] : [permit],
    }
    await page.route(origin + '/api/state', (route) => route.fulfill({ json }))
    await page.goto(origin + '/#home/board')
    await field('横断再編の判断理由').fill('比較結果を確認しました。')
    assert.ok(await button('再編を見送る').isEnabled())
    const promote = button('再編を承認して切り替え')
    if (complete) assert.ok(await promote.isEnabled())
    else assert.equal(await promote.count(), 0)
    await page.getByRole('link', { name: '承認一覧で試行結果と審議の経緯を確認' }).click()
    await page.waitForURL(origin + '/#approvals/' + weekly)
    await page.locator('.ap-detail').waitFor()
    if (complete) assert.match(await page.locator('.ap-evidence').innerText(), /サンドボックス/)
    await field('横断再編の判断理由').waitFor()
    if (complete) assert.ok(await promote.isDisabled())
    else assert.equal(await promote.count(), 0)
    await button('審議の経緯').click()
    assert.equal(await page.locator('.ap-round').count(), complete ? 2 : 1)
    await field('横断再編の判断理由').fill('承認一覧から確認')
    assert.ok(await button('再編を見送る').isEnabled())
    if (complete) {
      const outgoing = []
      await page.route(origin + '/api/command', async (route) => {
        outgoing.push(route.request().postDataJSON())
        await page.unroute(origin + '/api/state')
        await page.route(origin + '/api/state', (request) => request.fulfill({ json: accepted }))
        return route.fulfill({ json: accepted })
      })
      await promote.click()
      await promote.waitFor({ state: 'hidden' })
      assert.equal(outgoing.length, 1)
      assert.equal(outgoing[0].action, 'resolvePortfolio')
      assert.equal(outgoing[0].target, approved.id)
      assert.equal(outgoing[0].decision, weekly)
      assert.equal(outgoing[0].reason, '承認一覧から確認')
      assert.equal(outgoing[0].accept, true)
      await page.unroute(origin + '/api/command')
    }
  }
  await page.goto('about:blank')
  await page.unroute(origin + '/api/state')
  await page.goto(origin + '/#liaison/' + threadId + '/manage')
  assert.equal((await readState()).seq, accepted.seq)
  console.log('旧版の保留案、事後の保留、日次点検の中断、週次の最終判断の操作を表示のみで確認しました。')
  await page.getByLabel('今回の入力').fill(material)
  assert.equal(await page.getByLabel('今回の入力').inputValue(), material)
  const result = await save('チームを生成して実行', 'run')
  assert.equal(result.state.active, undefined)
  const completed = result.state.assignments.find((j) => j.id === transferred.id).results[0]
  assert.equal(completed.steps.length, 2)
  const staff = result.directory.filter((e) => e.scope === transferred.id)
  assert.equal(staff.length, 2)
  assert.deepEqual(staff.map((e) => e.name).sort(), ['AIアオイ', 'AIレン'])
  assert.deepEqual(
    completed.steps.map((step) => step.name),
    ['AIアオイ', 'AIレン'],
  )
  const inventory = origin + '/api/hosted-plan-input'
  for (const headers of [
    {},
    { Origin: origin },
    { 'X-Vivant': 'local', Origin: 'https://other.invalid' },
  ]) {
    assert.equal((await fetch(inventory, { headers })).status, 403)
  }
  const response = await fetch(inventory, { headers: { Origin: origin, 'X-Vivant': 'local' } })
  assert.deepEqual(await response.json(), {
    employees: result.directory.map(({ id, status, agent }) => ({ id, status, agent })),
  })
  assert.equal((await readLocalPlan(['--summary'], String(port))).totals.employees, result.directory.length)
  const team = completed.agents
  assert.equal(new Set(team.map((a) => a.runtime.sessionId)).size, staff.length)
  for (const agent of team) {
    assert.equal(agent.runtime.name, 'Microsoft Agent Framework')
    assert.equal(agent.state, 'released')
    const employee = staff.find((e) => e.role === agent.role)
    assert.equal(agent.employeeId, employee.id)
    assert.equal(agent.name, employee.name)
    assert.deepEqual(agent.agent, employee.agent)
    assert.notEqual(agent.employeeId, agent.id)
  }
  await page.locator('.job-results .job-output').filter({ hasText: '変更一覧を作成しました' }).waitFor()
  await currentThread.locator('a[href="#job/' + transferred.id + '"]').click()
  await openReadOnlyJob(transferred.id)
  for (const [label, minute] of [
    ['試行前審議', preMinute],
    ['試行後審議', postMinute],
  ]) {
    const record = page.getByRole('link', { name: label + 'の議事録 #' + minute.seq })
    assert.equal(await record.getAttribute('href'), '#home/board/' + minute.seq)
  }
  assert.equal(await link('ハヤトとの会話を開く').getAttribute('href'), '#liaison/' + threadId)
  assert.ok((await link('ハヤトとの会話を開く').innerText()).includes(designTitle))
  await page.getByText('変更一覧を作成しました', { exact: true }).first().waitFor()
  const firstAgent = page.locator('.agent-roster[data-kind="history"] .agent-entry').first()
  assert.match(await firstAgent.innerText(), /AIアオイ/)
  await firstAgent.locator('summary').click()
  await firstAgent.getByText('実行時のプロセスID', { exact: true }).waitFor()
  await firstAgent.getByText(String(team[0].runtime.pid), { exact: true }).waitFor()
  await firstAgent.getByText(team[0].runtime.sessionId, { exact: true }).waitFor()
  await firstAgent.getByText(team[0].agent.name, { exact: true }).waitFor()
  await firstAgent.getByText(`Vivant 第${team[0].agent.revision}版`, { exact: true }).waitFor()
  await checkWidth('エージェントの実行記録')
  await capture('job-results')
  await link('ハヤトとの会話を開く').click()
  await page.waitForURL(origin + '/#liaison/' + threadId)
  await chatLog.getByText(secondQuestion, { exact: true }).waitFor()
  assert.equal(await button('業務の下書きを作る').count(), 0)
  await screen('home')
  await expectArt(homePortrait)
  await cockpit(result, readyRoutines)
  await checkTrash(transferred.id, threadId)
  await screen('liaison')
  await chatLog.getByText(secondQuestion, { exact: true }).waitFor()
  for (const width of [390, 827, 1440, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expectThread(threadId)
    await capture((width >= 1280 ? 'thread-desktop-' : 'thread-linked-') + width)
  }
  const archived = await save(designTitle + 'をアーカイブ', 'archiveThread', threadList)
  await button('会話を復元').waitFor()
  await expectThread(threadId)
  assert.deepEqual(archived.state.assignments, result.state.assignments)
  assert.equal(await field('連絡官への相談').isEditable(), false)
  await save('会話を復元', 'archiveThread')
  await button('会話を復元').waitFor({ state: 'hidden' })
  await expectThread(threadId)
  assert.ok(await field('連絡官への相談').isEditable())
  await page.getByRole('button', { name: /会話の記憶.*保存済み/ }).click()
  assert.equal(await page.locator('section.handoff').count(), 0, '転記済みの下書きが残っています')
  const forgotten = await save('記憶を消去', 'forget')
  assert.equal(forgotten.hayato.pid, connected.hayato.pid)
  assert.equal(forgotten.hayato.id, connected.hayato.id)
  assert.equal(forgotten.hayato.sessions, general.hayato.sessions)
  assert.ok(forgotten.hayato.runs >= 3)
  assert.deepEqual(forgotten.state.chat, general.state.chat)
  const cleared = forgotten.state.threads.find((thread) => thread.id === threadId)
  assert.deepEqual(cleared.discussion, [])
  assert.equal(cleared.jobId, transferred.id)
  assert.deepEqual(forgotten.state.assignments, result.state.assignments)
  await page.getByRole('button', { name: /会話の記憶.*履歴なし/ }).waitFor()
  console.log('引き継ぎメモの表示・履歴の再読み込み・作成済み業務を残す記憶の消去を確認しました。')
  await switchThread('general')
  await chatLog.getByText(firstQuestion, { exact: true }).waitFor()
  console.log(
    '会話の分離、名前変更と検索、アーカイブと復元、業務登録の確認・取消、成果物から関連する会話への復帰を確認しました。',
  )
  console.log(
    '委託前後の6ビュー、提供価値の設定と本部・業務担当の名前検索、設計・名簿・実行記録の名前の一致を確認しました。',
  )
  console.log('模擬モデルで連絡官との会話、要件抽出、2工程の設計と承認、実行・回収を確認しました。')
  // No device or provider. Feed both meter directions into the normal voice UI.
  const voiceThread = await newThread()
  const voiceData = await readState()
  await page.route(origin + '/api/state', (route) =>
    route.fulfill({
      json: {
        ...voiceData,
        organization: { model: 'sim', voice: true },
        voice: { configured: true, name: '模擬通話' },
      },
    }),
  )
  const callId = crypto.randomUUID()
  const prepared = []
  const advised = []
  const answers = ['照合係です。', '何を見て状況を確認しますか？']
  await page.route(origin + '/api/voice', (route) =>
    route.fulfill({
      body: 'test-answer',
      headers: { 'X-Vivant-Voice-Status': 'enabled', 'X-Vivant-Voice-Advisor': callId },
    }),
  )
  await page.route(origin + '/api/voice/prepare', (route) => {
    prepared.push(route.request())
    return route.fulfill({ json: { ok: true } })
  })
  await page.route(origin + '/api/voice/advice', (route) => {
    advised.push(route.request())
    return route.fulfill({ json: { answer: answers[route.request().postDataJSON().turn - 1] } })
  })
  await page.addInitScript(() => {
    window.shared = []
    window.micLevel = 0.08
    const track = { kind: 'audio', stop() {} }
    navigator.mediaDevices.getUserMedia = async () => ({
      getTracks: () => [track],
      getAudioTracks: () => [track],
    })
    window.RTCPeerConnection = class {
      iceGatheringState = 'complete'
      localDescription = { sdp: 'test-offer' }
      channel = {
        readyState: 'open',
        send(text) {
          const { type, delegation_id, content } = JSON.parse(text)
          window.shared.push({ type, delegation_id, content })
          // Echo only the resident's reply. Live never emits a delegation.
          if (type === 'session.commentary.append')
            queueMicrotask(() =>
              this.onmessage({
                data: JSON.stringify({ type: 'session.output_transcript.delta', delta: content }),
              }),
            )
        },
        close() {},
      }
      addTransceiver() {}
      createDataChannel() {
        return this.channel
      }
      async createOffer() {
        return this.localDescription
      }
      async setLocalDescription() {}
      async setRemoteDescription() {
        window.call = this.channel
        this.channel.onopen()
        this.channel.onmessage({
          data: JSON.stringify({
            type: 'session.started',
            session: { audio: { output: { voice: 'harema' } } },
          }),
        })
      }
      async getStats() {
        return [
          { type: 'media-source', kind: 'audio', audioLevel: window.micLevel },
          { type: 'inbound-rtp', kind: 'audio', audioLevel: 0.16 },
        ]
      }
      close() {}
    }
  })
  await page.reload()
  await expectArt(liaisonPortrait)
  await page.getByLabel('外部モデル').selectOption('sim')
  await page.getByText(/ハヤトの参照範囲.*稼働中のAI社員/).waitFor()
  const assertNoCallReplay = await watchEntrance(liaisonPortrait)
  const [offer] = await Promise.all([
    page.waitForRequest(origin + '/api/voice'),
    button('音声を開始').click(),
  ])
  expectNoProfile(offer)
  await page.getByText('通話中・音声受信済み').waitFor()
  assert.ok(await button('新しい会話').isDisabled())
  assert.equal(await threadList.locator('a[href^="#liaison/"]').count(), 0)
  assert.ok(await threadList.getByRole('button', { name: designTitle + 'をアーカイブ' }).isDisabled())
  const captions = voiceConsole.locator('.caption-lines')
  await page.evaluate(() => {
    window.micLevel = 0
    window.call.onmessage({
      data: JSON.stringify({ type: 'session.input_transcript.delta', delta: 'いまの担当は？' }),
    })
    for (const delta of ['はい。', 'ちょっと確認しますね。']) {
      window.call.onmessage({ data: JSON.stringify({ type: 'session.output_transcript.delta', delta }) })
    }
  })
  await captions.getByText(answers[0]).waitFor()
  assert.match(await captions.innerText(), /はい。ちょっと確認しますね。照合係です。/)

  await expectArt(liaisonPortrait)
  await expectMotion(stage)
  await captureStage(stage, 'voice')
  await page.evaluate(() => {
    for (const delta of ['毎朝、出荷状況を', '点検する仕事も任せたい。']) {
      window.call.onmessage({ data: JSON.stringify({ type: 'session.input_transcript.delta', delta }) })
    }
  })
  await captions.getByText(answers[1]).waitFor()
  const scope = offer.postDataJSON().memory
  assert.equal(scope.target, voiceThread)
  for (const request of [...prepared, ...advised]) {
    assert.equal(request.headers()['x-vivant-voice-advisor'], callId)
    expectNoProfile(request)
  }
  assert.deepEqual(
    prepared.map((r) => r.postDataJSON()),
    [
      { ...scope, turn: 1 },
      { ...scope, turn: 2 },
    ],
  )
  assert.deepEqual(
    advised.map((r) => r.postDataJSON()).map(({ requestId, ...body }) => body),
    [
      { ...scope, turn: 1, query: 'いまの担当は？' },
      { ...scope, turn: 2, query: '毎朝、出荷状況を点検する仕事も任せたい。' },
    ],
  )
  assert.deepEqual(
    await page.evaluate(() => window.shared),
    answers.map((content) => ({ type: 'session.commentary.append', delegation_id: null, content })),
  )
  console.log('委任通知を待たずに字幕をハヤトへ送り、回答だけを同じ通話へ返すことを確認しました。')
  await handoff.getByText('出荷状況を点検する').waitFor()
  assert.ok(await button('通話を終了').isVisible())
  assert.ok(await button('業務の下書きを作る').isDisabled())
  assert.deepEqual((await readState()).state.assignments, voiceData.state.assignments)
  await capture('handoff-mic')
  await button('通話を終了').click()
  await page.getByRole('button', { name: /音声を開始|続きから話す/ }).waitFor()
  await expectArt(liaisonPortrait)
  await assertNoCallReplay()
  assert.doesNotMatch(await voiceConsole.innerText(), /shida|harema|前回の声/i)
  await sendText('倉庫日報を見てください。')
  await handoff.getByText('倉庫日報').waitFor()
  assert.match(await handoff.innerText(), /出荷状況を点検する/)
  assert.match(await handoff.innerText(), /毎朝/)
  assert.deepEqual((await readState()).state.assignments, voiceData.state.assignments)
  console.log('通話中の要件表示とテキストでの追記、明示的な下書き転記を確認しました。')
  console.log('模擬通話の開始・終了を通して同じ原画のアニメーションが維持されることを確認しました。')
  assert.deepEqual(errors, [])
  console.log(
    '定例6件と通常の委託相談、情報源、工程の保存、未接続時の実行拒否、再起動後の復元、7画面の表示を確認しました。',
  )
} finally {
  try {
    await browser?.close()
  } finally {
    try {
      await stop()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

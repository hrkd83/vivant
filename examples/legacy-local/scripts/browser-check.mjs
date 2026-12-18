import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

// pnpm build 後に実行。CI では CHROME_PATH で Chromium の実行ファイルを指定できる。
const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const demoHome = origin + '/?demo=1#home'
const dir = await mkdtemp(join(tmpdir(), 'vivant-check-'))
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    ['PATH', 'HOME', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot'].includes(key),
  ),
)
let server, browser

async function readState(demo) {
  const response = await fetch(origin + (demo ? '/api/demo/state' : '/api/state'), {
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  assert.equal(response.status, 200)
  const snapshot = await response.json()
  assert.equal(snapshot.demo, demo)
  assert.equal(snapshot.draftEnabled, false)
  return snapshot
}

async function normalCommand(seq, command, expectedStatus) {
  const response = await fetch(origin + '/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local' },
    body: JSON.stringify({ requestId: crypto.randomUUID(), expectedSeq: seq, ...command }),
    signal: AbortSignal.timeout(6000),
    redirect: 'error',
  })
  assert.equal(response.status, expectedStatus, command.action)
  return response.json()
}

async function start() {
  // 通常側の morning が誤って許可されても、子サーバーから RSS を取得させない。
  const offline = `
    const localFetch = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      if (!/^(file|data):/.test(input?.url ?? String(input))) throw new Error("外部取得はテスト対象外です")
      return localFetch(input, init)
    }
  `
  server = spawn(
    process.execPath,
    ['--import', 'data:text/javascript,' + encodeURIComponent(offline), 'server/main.ts'],
    {
      cwd: new URL('../', import.meta.url),
      env: { ...env, VIVANT_LEGACY_PORT: String(port), VIVANT_LEGACY_DATA: join(dir, 'db') },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const signal = AbortSignal.timeout(30_000)
  let output = ''
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('exit', (code) => reject(new Error('サーバー起動失敗 ' + code)))
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    server.stdout.on('data', (chunk) => {
      output += chunk
      if (output.includes(origin)) resolve()
    })
  })
  return { normal: await readState(false), demo: await readState(true) }
}

async function stop() {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return
  const exited = once(server, 'exit')
  const force = setTimeout(() => server.kill('SIGKILL'), 10_000)
  server.kill('SIGTERM')
  try {
    const [code] = await exited
    assert.equal(code, 0, 'サーバーが正常に終了しませんでした')
  } finally {
    clearTimeout(force)
  }
}

try {
  const { normal, demo: initial } = await start()
  assert.equal(normal.state.company, '')
  for (const key of ['teams', 'articles', 'incidents', 'lessons']) assert.deepEqual(normal.state[key], [])
  assert.equal(initial.seq, 1)
  assert.equal(initial.state.teams.length, 2)
  assert.equal(initial.state.incidents.length, 3)
  assert.equal(initial.state.articles.length, 3)
  const launch = process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: 'chrome' }
  browser = await chromium.launch({ ...launch, headless: true, env })
  const errors = []
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(12_000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (
      url.origin !== origin ||
      (url.pathname.endsWith('/command') &&
        ['draft', 'collect', 'morning'].includes(request.postDataJSON()?.action))
    ) {
      errors.push('外部通信につながる操作を拒否しました ' + url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const nav = (id) => page.locator('header.mast nav a[href="#' + id + '"]').click()
  const saved = (seq) =>
    page
      .locator('footer')
      .filter({ hasText: '#' + seq })
      .waitFor()
  async function command(name, action, demo = true) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url() === origin + (demo ? '/api/demo/command' : '/api/command') &&
          r.request().method() === 'POST',
      ),
      button(name).click(),
    ])
    const data = await response.json()
    assert.equal(response.status(), 200, data.error || name)
    assert.equal(data.demo, demo)
    assert.equal(data.events[0].action, action)
    await saved(data.seq)
    return data
  }

  async function normalScreen(id) {
    await page.goto('about:blank')
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/state'),
      page.goto(origin + '/#' + id),
    ])
    assert.equal((await response.json()).demo, false)
    await page.locator('h1').waitFor()
    const text = await page.locator('body').innerText()
    assert.doesNotMatch(
      text,
      /NEC|Gemini Live|テックタッチ|INC-2[123]|演習を初期化|通知を再集約|朝の業務を実行/,
      id,
    )
    for (const team of initial.state.teams) {
      for (const member of team.members) assert.ok(!text.includes(member.name), id + ' に ' + member.name)
    }
    for (const sample of [...initial.state.incidents, ...initial.state.articles]) {
      assert.ok(!text.includes(sample.title), id + ' に ' + sample.title)
    }
    return text
  }
  const home = await normalScreen('home')
  for (const label of ['LLM', '未設定', '音声', '未接続']) assert.ok(home.includes(label), label)
  for (const id of ['pr', 'sec', 'history']) await normalScreen(id)
  assert.match(await normalScreen('org'), /0部門\s*・\s*AI社員\s*0人/)
  for (const action of ['reset', 'morning', 'replay']) await normalCommand(normal.seq, { action }, 422)
  assert.deepEqual(await readState(false), normal, '拒否した操作で通常台帳が変わりました')
  const company = '通常環境の検証会社'
  const team = { id: '', name: '商品企画部', goal: '企画の整理', members: [{ name: '岡本', role: '企画' }] }
  await nav('home')
  await page.getByRole('link', { name: '最初の部門を作成' }).click()
  for (const [label, value] of [
    ['会社名', company],
    ['部門名', team.name],
    ['部門の目標', team.goal],
    ['1人目の名前', team.members[0].name],
    ['1人目の職務', team.members[0].role],
  ]) {
    const field = page.getByLabel(label, { exact: true })
    assert.equal(await field.inputValue(), '')
    await field.fill(value)
  }
  const configured = await command('部門を作成', 'org', false)
  assert.equal(configured.demo, false)
  assert.equal(configured.state.company, company)
  assert.equal(configured.state.teams.length, 1)
  assert.equal(configured.state.teams[0].name, team.name)
  assert.deepEqual(configured.state.teams[0].members, team.members)
  await nav('home')
  await page.getByRole('link', { name: /商品企画部/ }).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /稼働中|専属AI秘書/)
  assert.deepEqual(await readState(true), initial, '通常側の編成が演習台帳に影響しました')

  await page.goto(demoHome)
  await saved(initial.seq)
  assert.ok(!(await page.locator('body').innerText()).includes(company))
  await page.locator('#inbox a[href="#pr/nec"]').click()
  await button('根拠に沿って修正').waitFor()
  assert.ok(await button('原稿を承認').isDisabled())
  await command('根拠に沿って修正', 'fix')
  assert.match(await page.locator('#detail .bodycopy').innerText(), /起票額.*伸び率.*87.*21/)
  const approved = await command('原稿を承認', 'approve')
  assert.equal(approved.state.lessons.length, 1)
  await page.getByText('この業務に残した教訓').waitFor()
  const changed = await command('原典の更新を模擬', 'sourceChanged')
  assert.equal(changed.state.lessons.length, 0)
  assert.ok(await button('原稿を承認').isDisabled())
  await command('原典と再照合', 'fix')
  const reviewed = await command('原稿を承認', 'approve')
  assert.equal(reviewed.state.lessons[0].sourceVersion, 2)

  await nav('sec')
  await page.getByLabel('調査担当', { exact: true }).selectOption('文書管理班')
  const assigned = await command('調査担当を決定', 'assign')
  const replayed = await command('通知を再集約', 'replay')
  assert.equal(replayed.state.incidents[0].owner, '文書管理班')
  assert.deepEqual(replayed.state.incidents, assigned.state.incidents)
  await page.locator('#detail .success').filter({ hasText: '文書管理班' }).waitFor()

  await nav('org')
  await page.getByLabel('会社名', { exact: true }).fill('検証株式会社')
  await page.getByLabel('部門名', { exact: true }).fill('企業広報部')
  await command('変更を保存', 'org')
  await nav('home')
  await page.locator('.teamtitle').filter({ hasText: '企業広報部' }).waitFor()
  const paused = await command('一時停止', 'pause')
  assert.ok(paused.state.paused)
  await page.goto('about:blank')
  await stop()
  const restored = await start()
  assert.deepEqual(restored.demo, paused, 'サーバー再起動後の演習台帳が一致しません')
  assert.deepEqual(restored.normal, configured, 'サーバー再起動後の通常台帳が一致しません')
  const organization = await normalScreen('org')
  assert.ok(organization.includes(company) && organization.includes(team.name))
  assert.doesNotMatch(organization, /検証株式会社|企業広報部|業務を再開/)
  await page.goto(demoHome)
  await saved(restored.demo.seq)
  await page.getByText('検証株式会社', { exact: true }).filter({ visible: true }).waitFor()
  await button('業務を再開').waitFor()
  await nav('sec')
  await button('通知を再集約').waitFor()
  assert.ok(await button('通知を再集約').isDisabled())
  const resumed = await command('業務を再開', 'resume')
  assert.equal(resumed.state.paused, false)
  await nav('home')
  await page.reload()
  await saved(resumed.seq)
  await page.getByText('演習モード', { exact: true }).first().waitFor()
  await page.locator('#inbox').waitFor()
  assert.equal(await page.locator('#inbox .ticket').count(), 4)
  await page.getByRole('button', { name: /対応済み/ }).click()
  await page.locator('#inbox a[href="#pr/nec"]').waitFor()
  await page.locator('#inbox a[href="#sec/INC-21"]').waitFor()
  await button('オフィス').click()
  await page.getByLabel('セキュリティ部の編成を確認').click()
  await page.getByRole('heading', { name: 'セキュリティ部', exact: true }).waitFor()
  await button('部門を追加').click()
  await page.getByRole('heading', { name: '新しい部門', exact: true }).waitFor()
  await page.getByLabel('部門名', { exact: true }).fill('調達部')
  await page.getByLabel('部門の目標').fill('調達状況の整理')
  await page.getByLabel('1人目の名前', { exact: true }).fill('伊藤')
  await page.getByLabel('1人目の職務', { exact: true }).fill('企画')
  await command('部門を作成', 'org')
  await page.getByRole('heading', { name: '調達部', exact: true }).waitFor()
  for (const homeUrl of [demoHome, origin + '/#home']) {
    await page.goto(homeUrl)
    await page.locator(homeUrl === demoHome ? '#inbox' : '.workspace').waitFor()
    for (const width of [390, 827, 1280]) {
      await page.setViewportSize({ width, height: 870 })
      for (const id of ['home', 'org', 'sec', 'pr', 'history']) {
        await nav(id)
        await page.locator('header.mast nav a[href="#' + id + '"][aria-current=page]').waitFor()
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
        assert.equal(overflow, 0, id + ' overflows at ' + width + 'px by ' + overflow + 'px')
      }
    }
  }
  assert.deepEqual(await readState(false), configured, '演習の変更が通常台帳に影響しました')
  assert.deepEqual(errors, [])
  console.log(
    '通常と演習の画面・台帳の分離、広報の訂正・承認と再照合、担当割当と再集約、組織変更、停止・再起動・再開を確認しました。',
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

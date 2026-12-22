// node tests/schedule-ui.mjs — render the actual React controls with synthetic data, no running API.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const fixture = `
  import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import '../src/style.css'
  import '../src/Routine.css'
  import { ModelPluginDialog } from '../src/ModelPlugin'
  import { InterruptionNotice, SchedulePanel } from '../src/WorkSchedule'
  import { nextOccurrence } from '../server/schedule'
  function Demo() {
    const [schedule, setSchedule] = useState()
    const [interruption, setInterruption] = useState()
    const [show, open] = useState(true)
    const [connection, setConnection] = useState()
    const gateway = globalThis.withDefault ? 'https://gateway.example.invalid' : undefined
    const plugin = { name: 'テストモデル', kind:'text', id:'demo-text', status:connection ? 'registered' : 'candidate',
      connection, configurable:true, deployments:[], gateway, directKey:true, apim:true, operation:'text',
      purpose:'文章の要約とレポートの作成' }
    const job = {id:'sample', sources:[{name:'更新一覧', route:'API', scope:'発表資料の本文'}], schedule, interruption}
    function interrupt() {
      setInterruption({reference:'example-run',scheduledFor:schedule.nextAt,completedSteps:2, stage:'画像生成'})
      setSchedule({...schedule,enabled:false,status:'held'})
    }
    async function send(cmd, message) {
      if (message && !confirm(message)) return false
      if (cmd.action==='modelPlugin') setConnection(cmd.connection)
      if (cmd.mode==='save') setSchedule({...cmd.plan, status:'scheduled', enabled:true, nextAt:nextOccurrence(cmd.plan, Date.now())})
      if (cmd.mode==='pause') setSchedule({...schedule, status:'paused', enabled:false})
      if (cmd.mode==='resume') setSchedule({...schedule, status:'scheduled', enabled:true})
      if (cmd.mode==='cancel') setSchedule(undefined)
      if (cmd.mode==='acknowledge' && cmd.reference===interruption.reference)
        setInterruption({...interruption,acknowledgedAt:new Date().toISOString()})
      return true
    }
    return <main className="studio job-operations stack">
      {show && <ModelPluginDialog plugin={plugin} send={send} busy={false} close={() => open(false)} />}
      <InterruptionNotice job={job} send={send} busy={false} />
      <SchedulePanel job={job} send={send} busy={false} blocked={false} audio={false} model="テストモデル" />
      {schedule?.enabled && <button onClick={interrupt}>中断を再現</button>}
    </main>
  }
  createRoot(document.querySelector('#app')).render(<Demo />)
`

const input = resolve('tests/schedule-screen.tsx').replaceAll('\\', '/')
const { output } = await build({
  configFile: false,
  logLevel: 'error',
  plugins: [
    react(),
    {
      name: 'sample-screen',
      resolveId: (id) => (id === input ? id : undefined),
      load: (id) => (id === input ? fixture : undefined),
    },
  ],
  build: { write: false, cssCodeSplit: false, rollupOptions: { input } },
})
const chrome = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  headless: true,
})
try {
  for (const width of [390, 1152]) {
    const page = await chrome.newPage({ viewport: { width, height: 900 }, locale: 'ja-JP', offline: true })
    const errors = []
    page.on('pageerror', (e) => errors.push(e))
    page.setDefaultTimeout(5000)
    await page.setContent('<!doctype html><html lang="ja"><body><div id="app"></div></body></html>')
    const withDefault = width === 390
    await page.evaluate((withDefault) => {
      globalThis.withDefault = withDefault
      globalThis.requests = []
      globalThis.fetch = async (url, options) => {
        if (
          url !== '/api/model-connection/check' ||
          options.method !== 'POST' ||
          options.headers['X-Vivant'] !== 'local' ||
          options.headers['X-Vivant-External'] !== 'confirmed'
        )
          throw Error()
        globalThis.requests.push(JSON.parse(options.body))
        const ok = globalThis.requests.length !== 2
        return Response.json(
          { ok, message: ok ? '模擬応答を確認しました。' : '接続先を確認してください。' },
          { status: ok ? 200 : 422 },
        )
      }
    }, withDefault)
    await page.addStyleTag({ content: output.find((a) => a.fileName.endsWith('.css')).source })
    await page.addScriptTag({
      type: 'module',
      content: output.find((a) => a.type === 'chunk' && a.isEntry).code,
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const confirm = (accept = true) => page.once('dialog', (d) => (accept ? d.accept() : d.dismiss()))
    async function check(name) {
      assert.equal(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll('dialog, .schedule-panel')].every(
              (e) => e.scrollWidth <= e.clientWidth + 1,
            ),
        ),
        true,
        name + ' ' + width,
      )
      if (process.env.VIVANT_SCREENSHOTS) {
        await mkdir(process.env.VIVANT_SCREENSHOTS, { recursive: true })
        await page.screenshot({
          path: join(process.env.VIVANT_SCREENSHOTS, name + '-' + width + '.png'),
          fullPage: true,
        })
      }
    }
    const modal = page.getByRole('dialog')
    const auth = modal.getByLabel('認証方式')
    const path = modal.getByLabel('接続経路')
    const url = modal.getByLabel('ゲートウェイURL')
    const secret = modal.locator('input[type=password]')
    const preview = modal.locator('.plugin-endpoint code')
    const probe = button('接続確認')
    const register = button('接続定義を登録')
    const sample = 'A'.repeat(20)
    const requests = () => page.evaluate(() => globalThis.requests)
    await modal.waitFor()
    assert.equal(await path.locator('option[value=azure]').textContent(), 'Foundry 直接接続')
    if (withDefault) {
      assert.equal(await url.inputValue(), 'https://gateway.example.invalid')
      await auth.selectOption('key')
      assert.equal(await page.getByLabel('キーの設定名').inputValue(), 'VIVANT_APIM_KEY_MAIN')
      assert.equal(await probe.isEnabled(), true)
      await auth.selectOption('direct')
    } else {
      assert.equal(await auth.inputValue(), 'entra')
      await path.selectOption('apim')
      assert.equal(await url.inputValue(), '')
    }
    assert.equal(await auth.locator('option[value="entra"]').count(), 0)
    assert.equal(await auth.inputValue(), 'direct')
    await secret.fill(sample)
    await path.selectOption('azure')
    assert.equal(await auth.inputValue(), 'entra')
    const foundry = 'https://fixture-' + width + '.openai.azure.com'
    await modal.getByLabel('接続先URL').fill(foundry + '/openai/v1/')
    assert.equal(await preview.innerText(), 'POST ' + foundry + '/openai/v1/responses')
    await path.selectOption('apim')
    assert.equal(await secret.inputValue(), '')
    await url.fill('http://gateway.example.invalid')
    assert.equal(await preview.count(), 0)
    assert.equal(await probe.isDisabled(), true)
    const endpoint = 'https://models.example.org/team'
    await url.fill(endpoint)
    const post = 'POST ' + endpoint + '/models/openai/v1/responses'
    assert.equal(await preview.innerText(), post)
    await auth.selectOption('key')
    assert.equal(await register.isDisabled(), true)
    assert.equal(await probe.isDisabled(), true)
    await auth.selectOption('direct')
    await secret.fill(sample)
    await check('gateway')
    assert.deepEqual(await requests(), [])
    await probe.click()
    await modal.getByText('模擬応答を確認しました。').waitFor()
    assert.equal(await secret.inputValue(), sample)
    assert.deepEqual(await requests(), [
      {
        target: 'demo-text',
        connection: { endpoint, gateway: true, deployment: 'demo-text', auth: 'key', api: 'text' },
        apiKey: sample,
      },
    ])
    await secret.fill('B'.repeat(20))
    assert.equal(await modal.getByText('模擬応答を確認しました。').count(), 0)
    await probe.click()
    await modal.getByText('接続先を確認してください。').waitFor()
    await url.fill('models.example.org/other/')
    assert.equal(await secret.inputValue(), '')
    assert.equal(
      await preview.innerText(),
      'POST https://models.example.org/other/models/openai/v1/responses',
    )
    assert.equal(await modal.getByText('接続先を確認してください。').count(), 0)
    await url.fill(endpoint)
    await secret.fill(sample)
    await register.click()
    await page.getByText('APIM 購読キー', { exact: true }).waitFor()
    assert.equal(await preview.innerText(), post)
    assert.equal(await secret.count(), 0)
    assert.equal((await requests()).length, 2)
    await probe.click()
    await modal.getByText('模擬応答を確認しました。').waitFor()
    assert.deepEqual((await requests())[2], { target: 'demo-text' })
    await check('gateway-saved')
    await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).last().click()
    await button('予定を設定').click()
    await page.getByRole('combobox', { name: '繰り返し' }).selectOption('weekly')
    await page.getByRole('combobox', { name: '曜日' }).selectOption('0')
    await page.getByLabel('タイムゾーン').selectOption('UTC')
    await page.getByLabel('開始時刻').fill('08:15')
    await page.getByRole('spinbutton').fill('0')
    assert.equal(await button('予定を確認して開始').isDisabled(), true)
    await page.getByRole('spinbutton').fill('300')
    await check('schedule')
    confirm(false)
    await button('予定を確認して開始').click()
    assert.equal(await button('予定を確認して開始').isVisible(), true)
    confirm()
    await button('予定を確認して開始').click()
    await page.getByText(/毎週日曜 08:15（UTC）.*300円/).waitFor()
    await button('一時停止').click()
    await page.getByText('一時停止中').waitFor()
    confirm()
    await button('次回から再開').click()
    await button('一時停止').waitFor()
    await button('中断を再現').click()
    assert.equal(await button('次回から再開').isDisabled(), true)
    confirm()
    await button('予定を取り消す').click()
    await button('予定を設定').waitFor()
    assert.equal(await button('予定を設定').isDisabled(), true)
    await check('interruption')
    confirm(false)
    await button('照合済みとして記録').click()
    assert.equal(await button('予定を設定').isDisabled(), true)
    confirm()
    await button('照合済みとして記録').click()
    assert.equal(await button('予定を設定').isEnabled(), true)
    assert.deepEqual(errors, [])
    await page.close()
    console.log('APIM registration and schedule controls passed at ' + width + 'px')
  }
} finally {
  await chrome.close()
}

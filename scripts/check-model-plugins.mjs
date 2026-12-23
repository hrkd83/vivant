// Browser-only contract test. The app bundle and API responses stay in memory.
// No live ledger, deployment, credential, provider or listening port is needed.
import assert from 'node:assert/strict'
import { build } from 'vite'
import { chromium } from 'playwright-core'
import { serviceEntries, serviceOperation } from '../server/azureServices.ts'

const origin = 'http://127.0.0.1:46171'
const bundle = await build({ logLevel: 'error', build: { write: false } })
const files = new Map(bundle.output.map((f) => ['/' + f.fileName, f]))
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png' }
const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
)
try {
  const page = await browser.newPage({ viewport: { width: 1270, height: 900 } })
  page.setDefaultTimeout(5000)
  const issues = []
  page.on('pageerror', (e) => issues.push(e.message))
  const commands = []
  const runs = []
  const readerToken = crypto.randomUUID()
  const settings = []
  let secrets = 0
  const data = {
    seq: 1,
    events: [],
    endpoints: [],
    state: { assignments: [], chat: [] },
    catalogIssue: '初回の台帳取得に失敗しました。',
    modelPlugins: [],
    modelConnectionDefaults: { directKey: true },
  }
  const plugin = {
    id: 'test-text',
    name: '試験用モデル',
    kind: 'text',
    suggestedApi: 'text',
    operation: 'text',
    purpose: '要約',
    usage: '組織内の割当先',
    deployments: ['test-a', 'test-b'],
    configurable: true,
    status: 'candidate',
  }
  const waiting = { ...plugin, id: 'test-wait', name: '個別接続モデル', deployments: [], directKey: true }
  const services = ['Speech', 'Document Intelligence', 'Language', 'Example Service'].map((name) => ({
    id: name.toLowerCase().replaceAll(' ', '-'),
    name,
    state: 'available',
    url: 'https://learn.microsoft.com/en-us/azure/ai-services/',
  }))
  const retired = { ...waiting, id: 'test-old', name: '旧モデル' }
  let fail = true
  await page.route('**/*', (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      issues.push('想定外の通信先 ' + url.origin)
      return route.abort()
    }
    if (url.pathname === '/api/state') return route.fulfill({ json: data })
    if (url.pathname === '/api/azure-service/run') {
      const call = req.postDataJSON()
      runs.push({ call, confirmed: req.headers()['x-vivant-external'] })
      const response =
        call.target === 'azure:catalog:immersive-reader'
          ? { session: { subdomain: 'example', token: readerToken } }
          : { result: '<検証> ' + call.target }
      return route.fulfill({ json: { ok: true, ...response } })
    }
    if (url.pathname === '/api/model-connection/check') {
      const { target, connection } = req.postDataJSON()
      const item = data.modelPlugins.find((p) => p.id === target)
      assert.equal(target, 'vendor/new-image-v1')
      assert.equal(connection, undefined)
      const ok = !!item.check
      item.check = { ok, at: '2026-12-20T00:00:00Z' }
      data.seq++
      return route.fulfill({ json: { ok, message: ok ? '確認しました。' : '配備が見つかりません。' } })
    }
    if (url.pathname === '/api/command') {
      const { action, target, operation, deployment, connection, apiKey } = req.postDataJSON()
      commands.push([action, target, operation, deployment])
      if (connection) settings.push(connection)
      if (apiKey) secrets++
      if (
        apiKey &&
        (apiKey !== 'synthetic-test-value' ||
          connection?.keyEnv ||
          connection?.auth !== 'key' ||
          operation !== 'update')
      )
        issues.push('キーの送信範囲が不正です')
      if (action === 'refreshCatalog' && data.officialCatalog) {
        Object.assign(data.officialCatalog, {
          services,
          servicesAsOf: '2026-12-19',
          serviceSource: 'https://learn.microsoft.com/en-us/azure/ai-services/what-are-ai-services',
        })
        for (const service of serviceEntries(services).values())
          data.modelPlugins.push({
            ...service,
            deployments: [],
            status: 'candidate',
            ...(serviceOperation(service.id)
              ? { configurable: true, operation: serviceOperation(service.id) }
              : { reason: 'この接続方式は未対応です。' }),
          })
      } else if (action === 'refreshCatalog') {
        data.catalogIssue = undefined
        data.modelPlugins = [retired, waiting, plugin]
        data.voice = { configured: true, name: '社内ゲートウェイ音声' }
        data.officialCatalog = {
          asOf: '2026-12-18',
          region: 'eastus2',
          source: '試験用',
          models: data.modelPlugins.map(({ id, purpose }) => ({
            id,
            purpose,
            provider: '試験',
            regions: id === 'test-wait' ? ['westus'] : [],
            offerings:
              id === 'test-wait'
                ? [{ type: 'Data Zone Standard', version: '2026-12', regions: ['westus'] }]
                : undefined,
          })),
        }
        data.officialCatalog.models.push({
          id: 'history-only',
          purpose: '過去のモデル',
          provider: '試験',
          regions: [],
          retirement: '2025-12-18',
        })
        const previous = { version: 'v1', date: '2020-01-01' }
        const [old, current, mixed] = data.officialCatalog.models
        old.retirements = [previous, { version: 'v2', date: '2021-01-01' }]
        current.retirements = [previous]
        mixed.retirements = [previous, { version: 'v2', date: '2099-01-01' }]
      } else if (action === 'modelPlugin') {
        let item = data.modelPlugins.find((m) => m.id === target)
        if (!item && target === 'vendor/new-image-v1' && operation === 'register') {
          item = {
            id: target,
            name: target,
            kind: 'other',
            purpose: '用途未確認',
            deployments: [],
            configurable: true,
            apim: true,
          }
          data.modelPlugins.push(item)
        }
        if (operation === 'enable' && fail) {
          fail = false
          return route.fulfill({ status: 422, json: { error: '配備を再確認してください。' } })
        }
        item.status = {
          register: 'registered',
          update: 'registered',
          enable: 'enabled',
          disable: 'registered',
          remove: 'candidate',
        }[operation]
        item.deployment = operation === 'remove' ? undefined : (deployment ?? item.deployment)
        if (operation === 'enable' && item.service) {
          data.state.modelGrants ??= []
          data.state.modelGrants.push({ id: target, enabled: true, binding: 'test-' + target })
        }
        if (operation === 'register' || operation === 'update') {
          if (target === 'azure:document-read') item.documentModels = ['read', 'layout', 'invoice']
          item.connection = connection
          item.managed = !connection
          item.deployment = connection?.deployment ?? deployment
          item.check = undefined
          if (connection?.api) {
            item.operation = connection.api
            item.kind = connection.api
          }
        }
      }
      data.seq++
      return route.fulfill({ json: data })
    }
    const asset = files.get(url.pathname === '/' ? '/index.html' : url.pathname)
    if (!asset) return route.abort()
    return route.fulfill({
      body: asset.code ?? asset.source,
      contentType: types[asset.fileName.split('.').at(-1)],
    })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const checkWidth = async () =>
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const modal = page.getByRole('dialog')
  const capture = async (name) => {
    if (process.env.VIVANT_SCREENSHOTS)
      await page.screenshot({ path: process.env.VIVANT_SCREENSHOTS + '/plugins-' + name + '.png' })
  }
  await page.goto(origin + '/#connections')
  await button('再取得').waitFor()
  assert.equal(await page.getByRole('table').count(), 0)
  await button('再取得').click()
  await button('試験用モデル を登録').waitFor()
  const candidates = page.getByRole('region', { name: 'Foundry の追加候補' })
  assert.doesNotMatch(await candidates.textContent(), /登録可能|登録不可/)
  const coverage = candidates.getByLabel('提供形態・廃止情報・単価')
  await coverage.selectOption('Data Zone Standard')
  assert.equal(await candidates.getByRole('rowheader').count(), 1)
  await button('test-wait のモデル情報と単価').click()
  await modal.locator('summary').click()
  assert.match(await modal.innerText(), /Data Zone Standard.*2026-12.*westus/s)
  await page.keyboard.press('Escape')
  await coverage.selectOption('')
  await page.getByRole('rowheader', { name: '社内ゲートウェイ音声' }).waitFor()
  await checkWidth()
  await capture('candidates')
  assert.doesNotMatch(await candidates.innerText(), /廃止情報のみ|history-only|旧モデル|組織内の割当先/)
  assert.equal(await candidates.getByRole('rowheader').count(), 2)
  await coverage.selectOption('scheduled')
  assert.equal(await candidates.getByRole('rowheader').count(), 1)
  assert.match(await candidates.innerText(), /試験用モデル.*廃止予定/s)
  await button('test-text のモデル情報と単価').click()
  assert.doesNotMatch(await modal.innerText(), /配備|test-a|test-b/)
  assert.match(await modal.innerText(), /廃止済み.*廃止予定/s)
  await page.keyboard.press('Escape')
  await coverage.selectOption('')
  await button('試験用モデル を登録').click()
  assert.equal(await button('接続定義を登録').isDisabled(), true)
  await button('個別に入力').click()
  assert.equal(await modal.getByLabel('認証方式').inputValue(), 'entra')
  assert.equal(await modal.getByRole('option', { name: /直接入力/ }).count(), 0)
  await button('環境の設定を使う').click()
  await modal.getByLabel('配備名').selectOption('test-b')
  await button('接続定義を登録').click()
  await button('利用を許可して有効化').waitFor()
  assert.match(await modal.innerText(), /現在は無効/)
  assert.equal(commands.length, 2)
  assert.match(await modal.innerText(), /test-b/)
  await capture('register')
  await button('利用を許可して有効化').click()
  await modal.getByRole('alert').waitFor()
  assert.match(await modal.innerText(), /配備を再確認/)
  await button('利用を許可して有効化').click()
  await modal.waitFor({ state: 'hidden' })
  const registered = page.getByRole('table', { name: '登録済みのモデル' })
  assert.match(await registered.innerText(), /有効/)
  const row = registered.getByRole('row').filter({ hasText: '試験用モデル' })
  assert.equal(await row.locator('td[data-label="用途"]').innerText(), '要約')
  await page.reload()
  await button('試験用モデル の接続設定').click()
  await button('無効化').click()
  await modal.waitFor({ state: 'hidden' })
  assert.match(await registered.innerText(), /無効/)
  await button('試験用モデル の接続設定').click()
  await button('登録解除').click()
  await button('登録を解除').click()
  await modal.waitFor({ state: 'hidden' })
  await button('試験用モデル を登録').waitFor()
  await button('個別接続モデル を登録').click()
  const endpoint = modal.getByLabel('接続先URL')
  const name = modal.getByLabel('配備名')
  const auth = modal.getByLabel('認証方式')
  assert.equal(await button('接続定義を登録').isDisabled(), true)
  await name.fill('team-docs')
  for (const bad of [
    'http://example.openai.azure.com',
    'https://example.openai.azure.com/?key=private',
    'https://example.openai.azure.com.example.org',
    'https://test@example.openai.azure.com',
  ]) {
    await endpoint.fill(bad)
    assert.equal(await button('接続定義を登録').isDisabled(), true)
  }
  const url = 'https://example.services.ai.azure.com'
  const api = modal.getByLabel('API方式')
  await endpoint.fill(url + '/openai/v1/embeddings')
  assert.match(await api.locator('option:checked').textContent(), /Embeddings API/)
  await api.selectOption('text')
  assert.equal(await button('接続定義を登録').isDisabled(), true)
  assert.equal(await button('接続確認').isDisabled(), true)
  assert.match(await modal.innerText(), /URLと選択したAPI方式が異なります/)
  await api.selectOption('')
  await endpoint.fill(url + '/openai/v1/responses')
  assert.match(await api.locator('option:checked').textContent(), /Responses API/)
  assert.equal(await auth.inputValue(), 'entra')
  await capture('manual')
  await page.setViewportSize({ width: 390, height: 844 })
  await checkWidth()
  await button('接続定義を登録').click()
  await modal.getByRole('status').waitFor()
  assert.equal(await button('利用を許可して有効化').count(), 1)
  assert.match(await modal.innerText(), /test-wait/)
  assert.match(await modal.innerText(), /example.services.ai.azure.com/)
  assert.deepEqual(settings[0], { endpoint: url, deployment: 'team-docs', auth: 'entra', api: 'text' })
  await capture('manual-mobile')
  await button('編集').click()
  assert.equal(await endpoint.inputValue(), url)
  await auth.selectOption('key')
  const keyEnv = modal.getByLabel('キーの設定名')
  await keyEnv.fill('invalid-env')
  assert.equal(await button('変更を保存').isDisabled(), true)
  await keyEnv.fill('VIVANT_MODEL_KEY_TEAM')
  await capture('key-mobile')
  await button('変更を保存').click()
  await button('編集').waitFor()
  assert.deepEqual(settings[1], {
    endpoint: url,
    deployment: 'team-docs',
    api: 'text',
    auth: 'key',
    keyEnv: 'VIVANT_MODEL_KEY_TEAM',
  })
  await button('編集').click()
  await auth.selectOption('direct')
  const direct = modal.locator('input[type=password]')
  assert.equal(await direct.inputValue(), '')
  await direct.fill('synthetic-test-value')
  await auth.selectOption('key')
  assert.equal(await keyEnv.inputValue(), 'VIVANT_MODEL_KEY_TEAM')
  await auth.selectOption('direct')
  assert.equal(await direct.inputValue(), '')
  await direct.fill('synthetic-test-value')
  await button('変更を保存').click()
  await button('編集').waitFor()
  assert.deepEqual(settings[2], { endpoint: url, deployment: 'team-docs', auth: 'key', api: 'text' })
  assert.doesNotMatch(await modal.innerText(), /synthetic-test-value|VIVANT_MODEL_KEY_TEAM/)
  await button('編集').click()
  assert.equal(await direct.inputValue(), '')
  assert.equal(await button('変更を保存').isDisabled(), true)
  await button('キャンセル').click()
  await button('利用を許可して有効化').click()
  await modal.waitFor({ state: 'hidden' })
  await button('個別接続モデル の接続設定').click()
  assert.equal(await button('編集').count(), 0)
  await page.keyboard.press('Escape')
  await checkWidth()
  await capture('registered-mobile')
  const directory = page.getByRole('region', { name: 'Azure AI サービスの追加候補' })
  assert.equal(await directory.getByRole('table').count(), 0)
  await button('サービス一覧を取得').click()
  await button('Azure Speech TTS を登録').waitFor()
  assert.equal(await button('サービス一覧を取得').count(), 0)
  assert.match(await directory.innerText(), /2026-12-19/)
  assert.doesNotMatch(await directory.innerText(), /グローバル標準/)
  assert.doesNotMatch(
    await page.getByRole('region', { name: 'Foundry の追加候補' }).innerText(),
    /Azure Speech|Document Intelligence|Azure Language/,
  )
  await checkWidth()
  assert.match(await directory.innerText(), /Azure Example Service.*接続未対応/s)
  await button('Azure Example Service の理由を見る').click()
  assert.match(await modal.innerText(), /未対応/)
  assert.equal(await button('接続定義を登録').count(), 0)
  await page.keyboard.press('Escape')
  await button('Azure Speech TTS を登録').click()
  assert.equal(await name.count(), 0)
  await endpoint.fill('https://example.cognitiveservices.azure.com')
  await button('接続定義を登録').click()
  await button('編集').waitFor()
  assert.equal(settings[3].deployment, '')
  await page.keyboard.press('Escape')
  const read = 'Azure Document Intelligence'
  await directory.getByRole('searchbox').fill('OCR')
  assert.equal(await directory.getByRole('rowheader').count(), 1)
  await button(read + ' のサービス情報と単価').click()
  assert.match(await modal.innerText(), /提供中/)
  assert.doesNotMatch(await modal.innerText(), /グローバル標準/)
  await page.keyboard.press('Escape')
  await button(read + ' を登録').click()
  assert.equal(await name.count(), 0)
  assert.equal(await auth.inputValue(), 'entra')
  const cognitive = 'https://example.cognitiveservices.azure.com'
  await page.route(cognitive + '/immersivereader/webapp/v1.0/reader?*', (route) => {
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><body><script>
      window.addEventListener('message', e => {
        const payload = JSON.parse(e.data).messageValue
        if (payload.cogSvcsAccessToken === ${JSON.stringify(readerToken)} && payload.request.chunks[0].content === '確認用の文章') {
          parent.postMessage('ImmersiveReader-LaunchResponse:{"success":true}', e.origin)
          document.body.textContent = '起動しました'
        }
      })
      parent.postMessage('ImmersiveReader-ReadyForContent', '${origin}')
    </script></body>`,
    })
  })
  await endpoint.fill(cognitive)
  await button('3モデルを一括登録').click()
  await button('3モデルの利用を許可して有効化').waitFor()
  assert.doesNotMatch(await modal.innerText(), /配備名/)
  assert.deepEqual(settings[4], { endpoint: cognitive, deployment: '', auth: 'entra' })
  await button('3モデルの利用を許可して有効化').click()
  await modal.waitFor({ state: 'hidden' })
  assert.match(
    await registered.getByRole('row').filter({ hasText: read }).innerText(),
    /登録モデル.*Read・Layout・Invoice.*有効/s,
  )
  await directory.getByRole('searchbox').fill('')
  await button('Azure Language を登録').waitFor()
  await directory.getByRole('button', { name: /^言語処理/ }).click()
  await button('Azure Language を登録').waitFor()
  assert.equal(await directory.getByRole('rowheader').count(), 1)
  await button('Azure Language を登録').click()
  assert.equal(await name.count(), 0)
  await endpoint.fill(cognitive)
  await auth.selectOption('key')
  await keyEnv.fill('VIVANT_MODEL_KEY_LANGUAGE')
  await button('接続定義を登録').click()
  await button('編集').waitFor()
  assert.deepEqual(settings[5], {
    endpoint: cognitive,
    deployment: '',
    auth: 'key',
    keyEnv: 'VIVANT_MODEL_KEY_LANGUAGE',
  })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1270, height: 900 })
  await checkWidth()
  await capture('services')
  await button('モデルIDで追加').click()
  const modelId = modal.getByLabel('モデルID')
  await modelId.fill('https://bad.example.com')
  assert.equal(await button('接続設定へ').isDisabled(), true)
  await modelId.fill('vendor/new-image-v1')
  await button('接続設定へ').click()
  assert.match(await api.locator('option:checked').textContent(), /自動判別.*未判明/s)
  const path = modal.getByLabel('接続経路')
  await path.selectOption('apim')
  await modal
    .getByLabel('ゲートウェイURL')
    .fill('https://gateway.example.org/team/models/openai-live/v1/sessions')
  assert.match(await api.locator('option:checked').textContent(), /Live API/)
  await name.fill('team-live')
  assert.equal(await name.inputValue(), 'team-live')
  await path.selectOption('azure')
  await endpoint.fill(url)
  await name.fill('team-media')
  assert.equal(await button('接続確認').isDisabled(), true)
  await button('接続定義を登録').click()
  await button('編集').waitFor()
  assert.equal(await button('利用を許可して有効化').count(), 0)
  assert.deepEqual(settings[6], { endpoint: url, deployment: 'team-media', auth: 'entra' })
  await button('編集').click()
  await modal.getByLabel('API方式').selectOption('image')
  assert.match(await modal.innerText(), /images\/generations/)
  await button('変更を保存').click()
  await button('利用を許可して有効化').waitFor()
  assert.deepEqual(settings[7], { ...settings[6], api: 'image' })
  await button('接続確認').click()
  await modal.getByText('接続確認失敗').waitFor()
  await button('接続確認').click()
  await modal.getByText('接続確認成功').waitFor()
  await page.keyboard.press('Escape')
  await page.reload()
  assert.match(
    await registered.getByRole('row').filter({ hasText: 'vendor/new-image-v1' }).innerText(),
    /Images API.*無効.*接続確認成功/s,
  )
  await button('モデルIDで追加').click()
  await modelId.fill('vendor/new-image-v1')
  await button('接続設定へ').click()
  await button('編集').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(commands.filter(([action]) => action === 'refreshCatalog').length, 2)
  assert.deepEqual(
    commands
      .filter(([action]) => action === 'modelPlugin')
      .map(([, target, op, deployment]) => [target, op, deployment]),
    [
      ['test-text', 'register', 'test-b'],
      ['test-text', 'enable', 'test-b'],
      ['test-text', 'enable', 'test-b'],
      ['test-text', 'disable', undefined],
      ['test-text', 'remove', undefined],
      ['test-wait', 'register', undefined],
      ['test-wait', 'update', undefined],
      ['test-wait', 'update', undefined],
      ['test-wait', 'enable', undefined],
      ['speech:tts', 'register', undefined],
      ['azure:document-read', 'register', undefined],
      ['azure:document-read', 'enable', undefined],
      ['azure:language', 'register', undefined],
      ['vendor/new-image-v1', 'register', undefined],
      ['vendor/new-image-v1', 'update', undefined],
    ],
  )
  const extra = [
    'Translator',
    'Content Understanding',
    'Vision',
    'Foundry IQ',
    'Content Safety',
    'Custom Vision',
    'Immersive Reader',
  ].map((name) => ({
    name,
    id: name.toLowerCase().replaceAll(' ', '-'),
    state: 'available',
    url: services[0].url,
  }))
  data.officialCatalog.services.push(...extra)
  const entries = [...serviceEntries(extra).values()]
  for (const entry of entries)
    data.modelPlugins.push({
      ...entry,
      deployments: [],
      configurable: true,
      status: 'candidate',
      operation: serviceOperation(entry.id),
    })
  data.seq++
  await page.reload()
  await page.setViewportSize({ width: 390, height: 844 })
  for (const { id, name, service } of entries) {
    await button(name + ' を登録').click()
    assert.equal(await modal.getByLabel('接続経路').count(), 0)
    await endpoint.fill(service === 'foundry-iq' ? 'https://example.search.windows.net' : cognitive)
    if (service === 'translator') await modal.getByLabel('リソースのリージョン').fill('japaneast')
    if (service === 'foundry-iq') {
      assert.equal(await button('接続定義を登録').isDisabled(), true)
      await modal.getByLabel('ナレッジベース名').fill('manuals')
      assert.match(await modal.innerText(), /knowledgebases\('manuals'\)\/retrieve/)
    }
    if (service === 'custom-vision') {
      assert.equal(await auth.inputValue(), 'key')
      await keyEnv.fill('VIVANT_MODEL_KEY_TEST')
      await modal.getByLabel('プロジェクトID').fill(crypto.randomUUID())
      await modal.getByLabel('公開名').fill('Iteration1')
      await modal.getByLabel('予測の種類').selectOption('detect')
      assert.match(await modal.innerText(), /detect\/iterations\/Iteration1\/image\/nostore/)
    }
    if (service === 'immersive-reader') assert.equal(await auth.locator('option').count(), 1)
    await button('接続定義を登録').click()
    await button('利用を許可して有効化').waitFor()
    assert.equal(await modal.locator('.service-runner').count(), 0)
    await button('利用を許可して有効化').click()
    await modal.waitFor({ state: 'hidden' })
    await button(name + ' の接続設定').click()
    const runner = modal.locator('.service-runner')
    const reading = service === 'immersive-reader'
    const submit = button(reading ? '送信して閲覧画面を開く' : '送信して実行')
    assert.equal(await submit.isDisabled(), true)
    const count = runs.length
    let input = { text: '確認用の文章' }
    if (service === 'content-safety') await runner.getByLabel('入力の種類').selectOption('image')
    if (await runner.locator('input[type=file]').count()) {
      const file = { name: 'test.png', mimeType: 'image/png', buffer: Buffer.from('png') }
      await runner.locator('input[type=file]').setInputFiles(file)
      input = { base64: file.buffer.toString('base64'), mime: file.mimeType }
    } else {
      await runner.locator('textarea').fill(input.text)
      if (service === 'translator') {
        await runner.getByLabel('翻訳先の言語コード').fill('en')
        input.to = 'en'
      }
      if (reading) input = {}
    }
    await checkWidth()
    assert.equal(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, name)
    if (service === 'translator') assert.match(await runner.innerText(), /&to=en/)
    if (service === 'content-safety') assert.match(await runner.innerText(), /image:analyze/)
    assert.equal(runs.length, count)
    await submit.click()
    if (reading) {
      await page.locator('.immersive-reader iframe').waitFor()
      await page.frameLocator('iframe').getByText('起動しました').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.immersive-reader').waitFor({ state: 'detached' })
    } else {
      await runner.getByText('<検証> ' + id, { exact: true }).waitFor()
      if (service === 'content-safety') {
        await runner.getByLabel('入力の種類').selectOption('text')
        assert.equal(await runner.getByRole('status').count(), 0)
      }
    }
    assert.equal(runs.length, count + 1)
    assert.deepEqual(runs.at(-1), {
      call: { target: id, binding: 'test-' + id, input },
      confirmed: 'confirmed',
    })
    await page.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
  }
  assert.equal(runs.length, 7)
  assert.deepEqual(issues, [])
  assert.equal(secrets, 1)
  console.log('Azure AI 7サービスの無効登録・有効化・手動送信・結果表示・閲覧画面を確認しました。')
  console.log(
    'モデルとサービスの台帳、検索とタグ、個別URL・配備名、Entra ID・キー設定名・直接入力、無効登録・編集、許可と停止、登録解除、Speech・文書解析・言語処理、廃止、スマホ幅を確認しました。',
  )
} finally {
  await browser.close()
}

// Run with node scripts/check-model-onboarding.mjs --setup [--with-voice] after pnpm build.
// This scenario shares the disposable server, browser and origin allowlist
// with the model editor test. Only remote responses are replaced.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

export async function checkSetup({
  page,
  newPage,
  origin,
  state,
  start,
  stop,
  capture,
  reads,
  collected,
  noSecret,
}) {
  const initialReads = [...reads]
  const button = (name) => page.getByRole('button', { name, exact: true })
  const link = (name) => page.getByRole('link', { name, exact: true })
  const heading = (name) => page.getByRole('heading', { name, exact: true }).waitFor()
  const modal = page.getByRole('dialog')
  const plugin = (data, id) => data.modelPlugins.find((item) => item.id === id)
  const luna = 'gpt-6-luna'
  const live = 'gpt-live-1'
  const voice = process.argv.includes('--with-voice')
  const execution = 'gpt-6-terra'
  const board = 'gpt-6.1-sol'
  const width = async (name) => {
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name)
    await capture('setup-' + name + '-mobile')
    await page.setViewportSize({ width: 1370, height: 960 })
  }
  const waiting = (snapshot) => {
    assert.equal(snapshot.state.setup.completedAt, undefined)
    assert.equal(snapshot.state.active, undefined)
    assert.equal(snapshot.costs.total.calls, 0)
    assert.equal(snapshot.presets.length, 6)
    for (const job of snapshot.state.assignments.filter((j) => j.presetId)) {
      assert.equal(job.approved, true)
      assert.equal(job.presetAttemptAt, undefined)
      assert.deepEqual(job.results, [])
      assert.equal(snapshot.presets.find((p) => p.id === job.presetId).status, 'waiting')
    }
    assert.deepEqual(reads, initialReads, '自動運用の開始前に候補収集以外の処理が走りました。')
  }
  async function command(label, expected) {
    const [response] = await Promise.all([
      page.waitForResponse(origin + '/api/command'),
      button(label).click(),
    ])
    const request = response.request()
    const data = await response.json()
    noSecret(data)
    assert.equal(response.status(), 200, data.error)
    assert.partialDeepStrictEqual(request.postDataJSON(), expected)
    if (expected.operation === 'start') assert.equal(request.headers()['x-vivant-external'], 'confirmed')
    else waiting(data)
    return data
  }
  async function connect(id) {
    await button(plugin(collected, id).name + ' を登録').click()
    await modal.getByLabel('接続先URL').fill('https://setup-fixture.openai.azure.com')
    await modal.getByLabel('配備名').fill('test-' + id.replaceAll('.', '-'))
    await modal.getByLabel('認証方式').selectOption('key')
    await modal.getByLabel('キーの設定名').fill('VIVANT_MODEL_KEY_FIXTURE')
    const spec = { action: 'modelPlugin', target: id }
    const saved = await command('接続定義を登録', { ...spec, operation: 'register' })
    assert.equal(plugin(saved, id).status, 'registered')
    if (id === luna) assert.equal(saved.organization.model, undefined)
    else assert.ok(!saved.setupOptions.execution.includes(id))
    const allowed = await command('利用を許可して有効化', { ...spec, operation: 'enable' })
    await modal.waitFor({ state: 'hidden' })
    assert.equal(plugin(allowed, id).status, 'enabled')
    return allowed
  }
  async function rejectEarlyStart(snapshot, confirmed = true) {
    const response = await fetch(origin + '/api/command', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Vivant': 'local',
        ...(confirmed && { 'X-Vivant-External': 'confirmed' }),
      },
      body: JSON.stringify({
        action: 'setup',
        operation: 'start',
        expectedSeq: snapshot.seq,
        requestId: crypto.randomUUID(),
      }),
    })
    assert.equal(response.status, 422)
    assert.equal((await state()).seq, snapshot.seq)
  }

  waiting(collected)
  await rejectEarlyStart(collected)
  await page.getByText('モデル台帳を取得しました', { exact: true }).waitFor({ timeout: 15000 })
  await button('次へ').click()
  await heading('AIハヤトとの会話')
  assert.match(await page.locator('.setup-body').innerText(), /軽量モデル.*音声はあとから/s)
  assert.equal(await button('次へ').isDisabled(), true)
  assert.equal(await button('最終確認').isDisabled(), true)
  await width('hayato')
  await button(plugin(collected, live).name + ' を登録').waitFor()
  const conversation = await connect(luna)
  assert.equal(conversation.organization.model, 'vivant-text')
  assert.equal(conversation.organization.voice, false)
  assert.ok(await button('次へ').isEnabled())
  if (voice) assert.equal((await connect(live)).organization.voice, true)
  await button('次へ').click()
  await heading('業務に使うモデルとサービス')
  const executionField = () => page.getByRole('combobox', { name: '定例業務の実行モデル' })
  const boardField = () => page.getByRole('combobox', { name: '経営ボードの審議・企業調査モデル' })
  const jobs = executionField()
  const votes = boardField()
  const save = button('保存して次へ')
  assert.equal(await jobs.inputValue(), '')
  assert.equal(await votes.inputValue(), '')
  assert.ok(await save.isDisabled())
  const choices = await jobs.locator('option').allTextContents()
  assert.ok(choices.some((s) => s.includes('軽量・応答重視')))
  assert.ok(choices.some((s) => s.includes('汎用・文書作成')))
  assert.ok(choices.some((s) => s.includes('高推論・照合と判断')))
  assert.doesNotMatch(await page.locator('.setup-body').textContent(), /推奨/)
  assert.match(await jobs.getAttribute('aria-describedby'), /medium/)
  assert.match(await votes.getAttribute('aria-describedby'), /high/)
  const review = page.locator('.setup-review')
  assert.match(await review.innerText(), /モデル点検と自動切替/)
  await review.locator('summary').click()
  assert.match(await review.innerText(), /90日前.*30日前.*全員.*作戦室と外部接続/s)
  assert.doesNotMatch(await review.innerText(), /Decision|オフ|自動では変わりません/)
  assert.equal(await review.locator('button').count(), 0)
  await review.locator('summary').click()
  assert.deepEqual(
    await votes.locator('option').evaluateAll((items) =>
      items
        .map((el) => el.value)
        .filter(Boolean)
        .sort(),
    ),
    await jobs.locator('option').evaluateAll((items) =>
      items
        .map((el) => el.value)
        .filter(Boolean)
        .sort(),
    ),
  )
  await jobs.selectOption(board)
  await votes.selectOption(board)
  assert.equal(await button(plugin(collected, board).name + ' を登録').count(), 1)
  await jobs.selectOption(execution)
  assert.ok(await save.isDisabled())
  await width('roles')
  await connect(execution)
  assert.ok(await save.isDisabled())
  const routes = await connect(board)
  assert.ok(routes.setupOptions.execution.includes(execution))
  assert.deepEqual([...routes.setupOptions.board].sort(), [luna, execution, board].sort())
  assert.deepEqual(routes.state.setup, {})
  await capture('setup-roles')
  await button('AIハヤト（完了）').click()
  const other = page.getByRole('combobox', { name: 'AIハヤトの会話に使うモデル' })
  for (const text of [execution, luna]) {
    await other.selectOption(text)
    const next = await command('会話モデルを変更', { action: 'setup', operation: 'conversation', text })
    assert.equal(next.setupOptions.text, text)
    assert.equal(next.state.setup.conversation.model, text)
    assert.equal(next.organization.model, 'vivant-text')
  }
  await button('次へ').click()
  const selected = await command('保存して次へ', { action: 'setup', operation: 'select', execution, board })
  assert.partialDeepStrictEqual(selected.state.setup, { execution, board })
  await rejectEarlyStart(selected)
  await link('あとで続ける').click()
  await page.waitForURL(origin + '/#home')
  await heading('作戦室')
  if (process.argv.includes('--with-decision')) {
    // The classification model is a standard connection, never a setup prerequisite.
    await page.goto(origin + '/#connections')
    const classifier = collected.modelPlugins.find(
      (m) => m.kind === 'decision' && m.configurable && !m.reason,
    )
    assert.ok(classifier)
    assert.equal(classifier.id, 'microsoft-decision-9.9')
    assert.ok(!plugin(collected, 'microsoft-decision-9.8'))
    assert.ok(!plugin(collected, 'microsoft-decision-1.1'))
    const withRouting = await connect(classifier.id)
    assert.equal(withRouting.setupOptions.automatic, true)
    assert.deepEqual(withRouting.state.setup, selected.state.setup)
    const row = page.getByRole('row').filter({ hasText: classifier.name })
    assert.match(await row.innerText(), /意思決定.*有効/s)
    assert.doesNotMatch(await row.innerText(), /接続テスト/)
  }
  await page.goto(origin + '/')
  await page.waitForURL(origin + '/#setup')
  await heading('経営ボードの判断基準')
  await link('企業の原則を登録').click()
  await page.waitForURL(origin + '/#principles/setup')
  await modal.getByRole('button', { name: '閉じる' }).click()
  await page.waitForURL(origin + '/#setup')
  await link('企業の原則を登録').click()
  const fields = {
    ミッション: '架空の図書館で、探している本と読者をつなぐ',
    ビジョン: 'どの世代も迷わず資料にたどり着ける',
    バリュー: '正確な書誌情報と読者のプライバシーを大切にする',
    背景: '地域の小さな文庫を起点に設立した',
    判断の優先順位: '速度より正確さを優先する',
    AIの権限外: '貸出履歴の第三者提供',
  }
  for (const [name, value] of Object.entries(fields))
    await modal.getByLabel(name, { exact: true }).fill(value)
  await button('行動指針を確認').click()
  const charter = await command('登録する', { action: 'narrative' })
  assert.equal(charter.state.narrative.mission, fields.ミッション)
  assert.equal(Object.keys(charter.state.narrative.principles).length, 5)
  await page.waitForURL(origin + '/#setup')
  await heading('自動運用の開始前に')
  // Restart the server after all prerequisites have been met. Explicit
  // operator consent is still required and setup must resume on the last step.
  // Release speculative browser sockets as well as any pending polling
  // requests, then verify that a fresh browser resumes from the ledger.
  await page.context().close()
  await stop()
  const ready = await start(false)
  page = await newPage()
  waiting(ready)
  await rejectEarlyStart(ready, false)
  assert.deepEqual(ready.state.setup, selected.state.setup)
  await page.goto(origin + '/')
  await page.waitForURL(origin + '/#setup')
  await heading('自動運用の開始前に')
  const summary = await page.getByRole('region', { name: '自動運用の開始前に' }).innerText()
  assert.match(summary, /GPT-6 Luna.*音声会話.*GPT-6 Terra.*medium.*GPT-6\.1 Sol.*high.*第1版/s)
  assert.match(summary, voice ? /音声会話\s*GPT-Live 1/ : /音声会話\s*オフ/)
  await page.getByText(/自動運用の対象.*6 件/).click()
  for (const preset of ready.presets) await page.getByText(preset.title, { exact: true }).waitFor()
  await width('confirm')
  await capture('setup-confirm')
  waiting(await state())
  const started = await command('自動運用を開始', { action: 'setup', operation: 'start' })
  assert.ok(Date.parse(started.state.setup.completedAt))
  assert.equal(started.state.setup.execution, execution)
  assert.equal(started.state.setup.board, board)
  assert.equal(plugin(started, live).status, voice ? 'enabled' : 'candidate')
  assert.equal(started.boardRoute.effort, 'high')
  assert.equal(started.boardRoute.name, 'GPT-6.1 Sol')
  await page.goto(origin + '/#setup')
  await heading('初期設定が完了しました')
  assert.equal(await button('自動運用を開始').count(), 0)
  // Reviewing the instructions is never an operational reconfiguration.
  const edits = []
  page.on('request', (request) => {
    if (request.url() === origin + '/api/command') edits.push(request.postDataJSON().action)
  })
  await button('初期設定の手順を見る').click()
  await button('運用モデル').click()
  await executionField().selectOption(luna)
  await boardField().selectOption('gpt-6.2-sol')
  assert.match(await page.locator('.setup-purpose').last().innerText(), /廃止予定/)
  assert.equal(await button('保存して次へ').count(), 0)
  await button('最終確認').click()
  assert.ok(await button('自動運用を開始').isDisabled())
  const preview = await page.getByRole('region', { name: '自動運用の開始前に' }).innerText()
  assert.match(preview, /定例業務の実行\s*GPT-6 Luna.*GPT-6\.2 Sol.*high/s)
  await button('概要に戻る').click()
  await heading('初期設定が完了しました')
  assert.deepEqual(edits, [])
  await page.goto(origin + '/')
  await heading('作戦室')
  const timeout = AbortSignal.timeout(15000)
  while (!reads.slice(initialReads.length).includes('fixture:prices'))
    await sleep(100, undefined, { signal: timeout })
  const running = await state()
  assert.deepEqual(running.state.setup, started.state.setup)
  assert.ok(running.state.assignments.some((j) => j.presetId === 'prices' && j.presetAttemptAt))
  await checkLifecycle({ page, origin, running, width, capture })
  console.log(
    '初回収集、Luna と実行用 Terra、審議用 Sol の選択・個別許可、' +
      (voice ? '音声の有効化' : '音声の省略') +
      '、企業の原則、再開、開始後の定例処理を確認。外部通信なし。',
  )
}

// These dashboard fixtures check the UI only. They do not change the disposable
// server's ledger or simulate a completed run in the scheduler.
async function checkLifecycle({ page, origin, running, width, capture }) {
  const at = '2027-01-01T00:00:00.000Z'
  const notice = {
    model: 'gpt-live-1',
    status: 'prepare',
    retirement: '2027-03-01',
    remaining: 59,
    uses: ['ハヤトの音声会話'],
    candidates: [],
    preparation: 'リアルタイム音声モデルの配備名と接続先URLを準備してください。',
  }
  const modelLifecycle = {
    notices: [
      {
        ...notice,
        model: 'gpt-6-luna',
        uses: ['テキスト会話'],
        status: 'pending',
        candidates: ['gpt-6-terra'],
        preparation: '',
      },
      notice,
    ],
    reviews: [
      {
        role: 'decision',
        at,
        from: 'microsoft-decision-1.1',
        to: 'gpt-6-terra',
        status: 'failed',
        detail: '分類の試行に失敗しました。',
        before: [{ employeeId: 'test', revision: 1, seat: 'CEO', approve: true, reason: '影響範囲を確認' }],
        trial: '分類結果の不一致',
      },
    ],
  }
  const url = origin + '/api/state'
  await page.route(url, (route) => route.fulfill({ json: { ...running, modelLifecycle } }))
  try {
    await page.reload()
    const alert = page.getByRole('link', { name: /モデルの廃止対応/ })
    assert.match(await alert.innerText(), /1件.*あと59日/s)
    await alert.click()
    await page.waitForURL(origin + '/#connections')
    const lifecycle = page.getByRole('region', { name: 'モデルの廃止対応' })
    assert.match(await lifecycle.innerText(), /ハヤトの音声会話.*配備名と接続先URL.*許可済みの候補.*Terra/s)
    await lifecycle.getByText(/共通モデルの切替履歴/).click()
    await lifecycle.getByText('切替未完了', { exact: true }).click()
    await lifecycle.getByText(/試行前の審議/).click()
    assert.match(
      await lifecycle.innerText(),
      /分類の試行に失敗.*AIアキラ.*影響範囲を確認.*分類結果の不一致/s,
    )
    await capture('lifecycle')
    await width('lifecycle')
    await lifecycle.getByRole('button', { name: '追加候補を見る' }).click()
    assert.equal(await page.evaluate(() => document.activeElement.id), 'foundry-candidates')
  } finally {
    await page.unroute(url)
    await page.goto(origin + '/')
  }
}

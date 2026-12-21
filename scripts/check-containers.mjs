// Use a unique Compose project, new volumes and a free loopback port. Never
// reuse the running workspace or its AI settings. Test data is discarded.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { chromium } from 'playwright-core'

const probe = createServer().listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const origin = 'http://127.0.0.1:' + port
const project = 'vivant-check-' + crypto.randomUUID()
const hosted = process.argv.includes('--hosted')
const profile = JSON.stringify({
  services: {
    app: {
      // A separately tagged local build can be checked without changing the running workspace image.
      ...(process.env.VIVANT_CHECK_IMAGE && { image: process.env.VIVANT_CHECK_IMAGE }),
      command: ['node', '--import', './offline-responses.mjs', 'server/main.ts'],
      volumes: ['./scripts/offline-responses.mjs:/app/offline-responses.mjs:ro'],
      environment: {
        VIVANT_OFFLINE: '1',
        VIVANT_MODEL_GATEWAY_ORIGIN: '',
        VIVANT_APIM_KEY_MAIN: '',
        VIVANT_ENDPOINTS: JSON.stringify([
          {
            id: 'sim',
            name: '接続試験',
            protocol: 'LLM',
            model: 'local-test',
            url: 'https://model.invalid/responses',
            format: 'responses',
          },
        ]),
      },
    },
  },
})
function compose(...args) {
  return execFileSync(
    'docker',
    [
      'compose',
      '-p',
      project,
      '-f',
      'compose.yaml',
      ...(hosted ? ['-f', 'compose.hosted.yaml'] : []),
      '-f',
      '-',
      ...args,
    ],
    {
      cwd: new URL('../', import.meta.url),
      input: profile,
      encoding: 'utf8',
      timeout: 150000,
      env: { ...process.env, VIVANT_LOCAL_PORT: String(port), VIVANT_FOUNDRY_DIGEST: '' },
    },
  ).trim()
}
const up = () => compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '90')
const sql = (query) =>
  compose('exec', '-T', 'postgres', 'psql', '-X', '-U', 'vivant_app', '-d', 'vivant', '-Atqc', query)

// Runs inside the disposable app container. Keep IDs in that process, including
// when an assertion fails. Only the model's propose/accept responses are faked.
async function checkSpecialists() {
  const { default: assert } = await import('node:assert/strict')
  const { Client } = await import('pg')
  const { createAgents } = await import('./server/agentRuntime.ts')
  const { localSessions } = await import('./server/hostedSessions.ts')
  const { agentNameFor } = await import('./server/agentTypes.ts')
  const { hostedPosts, isBoardRole, isQualityRole } = await import('./server/headquarters.ts')
  const db = new Client({ host: '/var/run/postgresql', database: 'vivant', user: 'vivant_app' })
  await db.connect()
  const { rows } = await db
    .query(
      `
    SELECT e.id, e.role, e.name, h.agent_name, d.revision, d.definition->>'profile' AS profile
    FROM vivant_ai_employees e
    JOIN vivant_hosted_agents h ON h.employee_id = e.id
    JOIN LATERAL (
      SELECT revision, definition FROM vivant_agent_definitions
      WHERE employee_id = e.id ORDER BY revision DESC LIMIT 1
    ) d ON true
    WHERE e.scope = 'platform' AND e.status = 'active'
      AND d.definition->>'profile' IN ('specialist','quality','board')`,
    )
    .finally(() => db.end())
  assert.equal(rows.length, Object.keys(hostedPosts).length)
  assert.equal(new Set(rows.map((e) => e.id)).size, rows.length)
  const members = new Map(rows.map((e) => [e.role, e]))
  assert.deepEqual([...members.keys()].sort(), Object.keys(hostedPosts).sort())
  const resolve = Object.assign(
    async (role) => {
      const member = members.get(role)
      assert.ok(member && member.agent_name === agentNameFor(member.id))
      return { employeeId: member.id, agent: { name: member.agent_name, revision: member.revision } }
    },
    {
      headquarters: true,
      specialists: new Map(rows.map(({ role }) => [role, { manager: localSessions, version: 'local' }])),
    },
  )
  const runtime = createAgents(AbortSignal.timeout(60000), resolve)
  try {
    const runs = new Map()
    // Bound the test's footprint on small development machines.
    for (let i = 0; i < rows.length; i += 3) {
      await Promise.all(
        rows.slice(i, i + 3).map(async ({ role, name, profile }) => {
          assert.equal(name, hostedPosts[role])
          assert.equal(
            profile,
            isBoardRole(role) ? 'board' : isQualityRole(role) ? 'quality' : 'specialist',
          )
          const proposal = '確認案・' + role
          const result = await runtime.run({
            role,
            model: 'offline',
            task: { 今回の入力: role },
            requireDraft: true,
            async think({ turn, draft, memory }) {
              assert.deepEqual(memory, [])
              if (turn === 1) {
                assert.equal(draft, undefined)
                return { action: 'propose', value: proposal }
              }
              assert.equal(turn, 2)
              assert.equal(draft, proposal)
              return { action: 'accept' }
            },
          })
          assert.equal(result.value, proposal)
          runs.set(role, result.id)
        }),
      )
    }
    const views = runtime.snapshots()
    assert.equal(views.length, rows.length)
    assert.equal(new Set(views.map((v) => v.runtime.sessionId)).size, rows.length)
    for (const view of views) {
      const member = members.get(view.role)
      assert.ok(view.id === runs.get(view.role) && view.employeeId === member.id)
      assert.ok(view.agent.name === member.agent_name && view.agent.revision === member.revision)
      assert.equal(view.name, member.name)
      assert.equal(view.runtime.hostedVersion, 'local')
      assert.equal(view.turns, 2)
      assert.equal(view.state, 'released')
      assert.equal(view.outcome, 'completed')
    }
  } finally {
    await runtime.close()
  }
}

async function state() {
  // Compose recreates the app on the same port while the event loop is blocked.
  // Never reuse a keep-alive socket from the previous container.
  const r = await fetch(origin + '/api/state', {
    headers: { connection: 'close' },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  assert.ok(r.ok)
  const snapshot = await r.json()
  assert.equal(snapshot.hayato.name, 'Microsoft Agent Framework')
  assert.equal(!!snapshot.hayato.hosted, hosted)
  assert.equal(snapshot.runtime, 'local')
  assert.deepEqual(
    snapshot.endpoints.filter((x) => x.protocol !== 'WEB').map((x) => x.id),
    ['sim'],
  )
  assert.deepEqual(
    snapshot.endpoints
      .filter((x) => x.protocol === 'WEB')
      .map((x) => x.id)
      .sort(),
    ['vivant-web-crawl', 'vivant-web-page', 'vivant-web-scrape'],
  )
  return snapshot
}
let browser
try {
  up()
  const initial = await state()
  assert.equal(initial.seq, 2)
  assert.deepEqual(initial.modelPlugins, [])
  assert.deepEqual(initial.officialCatalog.models, [])
  assert.equal(sql('SELECT count(*) FROM vivant_model_definitions'), '0')
  assert.deepEqual(
    initial.events.map((e) => e.action),
    ['presets', 'init'],
  )
  assert.equal(initial.hayato.state, 'ready')
  const routines = initial.state.assignments
  assert.deepEqual(routines.map((j) => j.presetId).sort(), [
    'advisory',
    'blog',
    'catalog',
    'daily',
    'prices',
    'weekly',
  ])
  assert.equal(initial.state.threads.length, routines.length)
  for (const routine of routines) {
    assert.equal(routine.approved, true)
    assert.equal(routine.presetApproval.version, 1)
    assert.equal(routine.board, undefined)
    assert.equal(routine.presetApproval.seats.length, 5)
    assert.equal(routine.boardQueue, undefined)
    assert.deepEqual(routine.results, [])
    assert.equal(initial.presets.find((p) => p.id === routine.presetId).status, 'waiting')
    const linked = initial.state.threads.filter((t) => t.jobId === routine.id)
    assert.equal(linked.length, 1)
    assert.equal(linked[0].title, routine.title)
  }
  assert.equal(sql('SELECT count(*) FROM vivant_threads WHERE assignment_id IS NOT NULL'), '6')
  assert.equal(sql('SELECT count(*) FROM vivant_board_minutes'), '0')
  const extracted = await fetch(origin + '/api/narrative/extract', {
    method: 'POST',
    headers: {
      Origin: origin,
      'X-Vivant': 'local',
      'X-Vivant-Filename': 'policy.txt',
      'Content-Type': 'application/octet-stream',
    },
    body: '業務移管の品質を確認する',
  })
  assert.equal(extracted.status, 200)
  assert.equal((await extracted.json()).text, '業務移管の品質を確認する')
  assert.equal(
    sql("SELECT current_schema(),current_user,current_setting('listen_addresses')"),
    'vivant|vivant_app|',
  )
  assert.match(sql('SHOW server_version'), /^17\./)
  // A concurrent scheduler must leave the web process in charge of the clock.
  compose(
    'exec',
    '-T',
    'app',
    'node',
    '--input-type=module',
    '-e',
    `import assert from 'node:assert/strict'
     import { openLedger, RuntimeBusy } from './server/ledger.ts'
     import { runtimeConfig } from './server/runtime.ts'
     const { dedicatedPg } = runtimeConfig()
     assert.ok(dedicatedPg)
     await assert.rejects(openLedger({ dedicatedPg }), RuntimeBusy)`,
  )
  assert.equal((await state()).seq, initial.seq)
  console.log('Web本体の稼働中は同じ台帳で二重起動できず、台帳の版も変わらないことを確認しました。')
  assert.equal(
    sql(
      "SELECT count(*) FROM pg_stat_activity WHERE application_name='vivant' AND usename='vivant_app' AND client_addr IS NULL",
    ) > 0,
    true,
  )
  console.log(
    '専用DBとハヤトの起動を確認',
    sql('SHOW server_version'),
    initial.hayato.version ?? '独立コンテナ',
  )
  if (hosted) {
    compose(
      'exec',
      '-T',
      'app',
      'node',
      '--input-type=module',
      '-e',
      `await (${checkSpecialists.toString()})()`,
    )
    console.log(
      '専門担当4名・品質管理担当2名・経営ボード5名を最大3名ずつ並列実行し、社員ごとのセッション、提案、採用と回収を確認しました。',
    )
  }

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      ['PATH', 'HOME', 'LANG', 'TMPDIR', 'TEMP', 'TMP'].includes(k),
    ),
  )
  browser = await chromium.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
    headless: true,
    env,
  })
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(18000)
  await page
    .context()
    .route('**/*', (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    )
  page.on('dialog', (dialog) => dialog.accept())
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  async function save(name, action) {
    const [r] = await Promise.all([
      page.waitForResponse((r) => r.url() === origin + '/api/command'),
      button(name).click(),
    ])
    const info = await r.json()
    assert.equal(r.status(), 200, info.error || action)
    assert.equal(info.events[0].action, action)
    return info
  }
  for (const [path, title] of Object.entries({
    home: '作戦室',
    jobs: '委託業務',
    connections: 'AIモデル',
    tools: 'ツール',
    blog: '経営ブログ',
    history: '操作履歴',
    liaison: '連絡官',
  })) {
    await page.goto(origin + '/#' + path)
    await page.locator('h1:visible').filter({ hasText: title }).first().waitFor()
  }
  const threadList = page.getByRole('complementary', { name: 'スレッド一覧' })
  for (const preset of initial.state.threads) {
    await threadList
      .locator('a[href="#liaison/' + preset.id + '"]')
      .getByText(preset.title, { exact: true })
      .waitFor()
  }
  const tabs = page.getByRole('navigation', { name: '業務の表示' })
  const selectTab = (name) => tabs.getByRole('link', { name: new RegExp('^' + name) }).click()
  const thread = (await save('新しい会話', 'newThread')).events[0].target
  const url = origin + '/#liaison/' + thread
  await page.waitForURL(url)
  const threadName = 'コンテナ保存試験'
  await button('スレッド名を変更').click()
  await field('スレッド名').fill(threadName)
  const renamed = await save('変更を保存', 'renameThread')
  assert.equal(renamed.state.threads.find((t) => t.id === thread).title, threadName)
  await page.getByLabel('外部モデル').selectOption('sim')
  const question = '発注台帳を前回と比べて、毎週月曜に変更点を一覧にする仕事を引き継ぎたい。'
  await field('連絡官への相談').fill(question)
  await save('連絡官に送る', 'chat')
  const handoff = page.getByRole('region', { name: '引き継ぎ要件' })
  await handoff.getByText('毎週月曜').waitFor()
  await page.locator('.chat-log').getByText('一覧を作った後、誰が確認しますか？', { exact: true }).waitFor()
  await button('業務の下書きを作る').click()
  const registered = await save('この業務を登録', 'intake')
  const job = registered.state.assignments.find((j) => !j.presetId)
  assert.equal(registered.state.assignments.length, routines.length + 1)
  assert.ok(job)
  const assignment = (snapshot) => snapshot.state.assignments.find((j) => j.id === job.id)
  assert.equal(registered.state.threads.find((t) => t.id === thread).jobId, job.id)
  assert.equal(job.approved, false)
  assert.ok(registered.hayato.runs > 0)
  await page.goto(origin + '/#principles')
  await button('資料から入力').click()
  const policy = {
    ミッション: '業務を支える',
    ビジョン: '確認待ちを減らす',
    バリュー: '正確さ',
    背景: '共同創業',
    判断の優先順位: '品質優先',
    AIの権限外: '社外送信',
  }
  await field('企業の資料').setInputFiles({
    name: 'policy.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(Object.values(policy).join('\n')),
  })
  await field('policy.txtの本文').waitFor()
  assert.equal(await field('policy.txtの本文').inputValue(), Object.values(policy).join('\n'))
  // This new installation has a simulated text endpoint but no saved board.
  assert.ok(await button('LLMで整理').isDisabled())
  await button('直接入力').click()
  for (const [name, value] of Object.entries(policy)) await field(name).fill(value)
  await button('行動指針を確認').click()
  await save('登録する', 'narrative')
  await page.goto(url + '/manage')
  await button('発注台帳を編集').click()
  await field('接続方法').selectOption('manual')
  await save('情報源を保存', 'source')
  await page.getByRole('combobox', { name: '外部モデル（設計・実行）' }).selectOption('sim')
  const designed = await save('AIに設計を依頼', 'design')
  const title = '発注台帳の変更確認'
  assert.equal(assignment(designed).title, title)
  assert.equal(designed.state.threads.find((t) => t.id === thread).title, title)
  await field('試行用の入力').waitFor({ timeout: 45000 })
  await selectTab('経営ボード')
  await page.locator('[data-stage="pre"] .board-count[data-approved="true"]').first().waitFor()
  const before = await state()
  assert.equal(assignment(before).approved, false)
  assert.equal(before.directory.filter((e) => e.scope === job.id).length, 0)
  assert.equal(before.boardKnowledge.minutes[0].rounds[0].stage, 'pre')
  assert.equal(before.boardKnowledge.minutes[0].rounds[0].votes.length, 5)
  assert.equal(sql('SELECT count(*) FROM vivant_board_minutes'), '1')
  await selectTab('サンドボックス')
  await field('試行用の入力').fill('試行用台帳の変更は1件')
  await button('隔離試行と再審議').click()
  await button('チームを生成して実行').waitFor({ timeout: 60000 })
  const admitted = await state()
  assert.equal(assignment(admitted).results.length, 0)
  assert.equal(assignment(admitted).board.stage, 'post')
  assert.equal(assignment(admitted).board.trial.preId, assignment(before).candidate.decision.id)
  assert.ok(assignment(admitted).board.trial.passed)
  assert.equal(sql('SELECT count(*) FROM vivant_board_minutes'), '2')
  const originalIDs = admitted.directory
    .filter((e) => e.scope === job.id)
    .map((e) => e.id)
    .sort()
  assert.equal(originalIDs.length, 2)
  await page.getByLabel('今回の入力').fill('本日の台帳の変更は2件')
  await button('チームを生成して実行').click()
  await page
    .locator('.job-output')
    .filter({ hasText: '変更一覧を作成しました' })
    .waitFor({ timeout: 45000 })
  await selectTab('経営ボード')
  await button('この業務を個別に点検').click()
  // An accepted improvement returns /manage to the run panel. Wait for the
  // meeting to be recorded, then open its visible evidence in the board tab.
  const period = page.getByText('前回決議以降', { exact: true }).first()
  await period.waitFor({ state: 'attached', timeout: 120000 })
  await selectTab('経営ボード')
  await period.waitFor()
  const meeting = (await state()).boardKnowledge.minutes[0]
  assert.equal(meeting.kind, 'regular')
  assert.deepEqual(
    meeting.rounds.map((r) => r.stage),
    ['monitor', 'pre', 'post'],
  )
  assert.equal(meeting.rounds.at(-1).trial.preId, meeting.rounds[1].id)
  assert.deepEqual(
    meeting.rounds.map((r) => r.votes.filter((v) => v.approve).length),
    [4, 5, 5],
  )
  assert.equal(sql('SELECT count(*) FROM vivant_board_minutes'), '3')
  if (hosted) {
    assert.match(registered.hayato.version, /^\d+\.\d+\.\d+$/)
    assert.equal(registered.hayato.pid, undefined)
    assert.doesNotMatch(compose('logs', 'hayato'), /gen_ai\.input|gen_ai\.output|発注台帳/)
  }
  const rows = () =>
    sql(`SELECT t.title,t.assignment_id,count(m.*) FROM vivant_threads t
    JOIN vivant_thread_streams s USING(thread_id) JOIN vivant_platform_messages m USING(scope)
    GROUP BY t.thread_id`)
  assert.equal(rows(), [title, job.id, 2].join('|'))
  console.log(
    'Chromeで7画面、定例6件の相談スレッド、会話、要件抽出、委託を確認。PostgreSQLの発言2件と業務IDが一致しました。',
  )
  const normal = await state()

  // Only the app's standard routes exist. The former read-only export and the
  // separate rehearsal runner cannot return data or start a paid operation.
  for (const [path, method] of [
    ['/api/lab', 'GET'],
    ['/api/lab/run', 'POST'],
    ['/api/lab/cancel', 'POST'],
    ['/api/verification', 'GET'],
    ['/experiment/', 'GET'],
    ['/experiment/api/state', 'GET'],
    ['/experiment/api/command', 'POST'],
  ]) {
    const r = await fetch(origin + path, {
      method,
      headers: { Origin: origin, 'X-Vivant': 'local', 'Content-Type': 'application/json' },
      ...(method === 'POST' && { body: '{}' }),
    })
    assert.equal(r.status, path === '/experiment/' ? 410 : 404, path)
  }
  const stale = await fetch(origin + '/api/command', {
    method: 'POST',
    headers: {
      Origin: origin,
      'X-Vivant': 'local',
      'Content-Type': 'application/json',
      'X-Vivant-Organization': 'experiment',
    },
    body: JSON.stringify({ action: 'newThread', expectedSeq: normal.seq, requestId: crypto.randomUUID() }),
  })
  assert.equal(stale.status, 404)
  for (const route of ['home', 'approvals']) {
    await page.goto(origin + '/#' + route)
    await page
      .getByRole('heading', { name: route === 'home' ? '作戦室' : '承認一覧', exact: true })
      .first()
      .waitFor()
    assert.equal(
      await page
        .locator('.org-switch, a[href="#lab"], a[href^="#verification"], a[href^="/experiment/"]')
        .count(),
      0,
    )
    assert.equal(await page.getByText(/実験組織|検証組織|組織を切り替え/).count(), 0)
  }
  const unchanged = await state()
  for (const key of ['seq', 'state', 'directory', 'boardKnowledge', 'threadActivity'])
    assert.deepEqual(unchanged[key], normal[key])
  assert.equal(rows(), [title, job.id, 2].join('|'))
  assert.equal(sql('SELECT count(*) FROM vivant_board_minutes'), '3')
  console.log('旧実験・検証APIの廃止、作戦室と承認一覧に組織切替がないことを確認しました。')
  await page.goto('about:blank')
  assert.doesNotMatch(compose('logs', 'app'), /VIVANT_TEST_BLOCKED_FETCH/)
  compose('down')
  up()
  const reopened = await state()
  assert.deepEqual(reopened.state.threads, normal.state.threads)
  assert.equal(reopened.hayato.employeeId, initial.hayato.employeeId)
  assert.notEqual(reopened.hayato.id, initial.hayato.id)
  assert.equal(assignment(reopened).id, job.id)
  assert.deepEqual(
    reopened.state.assignments.filter((j) => j.presetId),
    normal.state.assignments.filter((j) => j.presetId),
  )
  assert.equal(sql('SELECT count(*) FROM vivant_threads WHERE assignment_id IS NOT NULL'), '7')
  assert.equal(reopened.state.narrative.version, 1)
  assert.equal(reopened.boardKnowledge.minutes[0].target, job.id)
  const [daily, launch, permit] = reopened.boardKnowledge.minutes
  assert.equal(launch.rounds.at(-1).trial.preId, permit.rounds[0].id)
  assert.equal(assignment(reopened).results.length, 1)
  assert.equal(daily.related.find((link) => link.relation === 'prior').seq, launch.seq)
  await page.goto(origin + '/#home/board/' + daily.seq)
  await page.getByRole('link', { name: /前回の判断.*記録/ }).click()
  await page.getByRole('link', { name: new RegExp('その後の点検.*記録 #' + daily.seq + '$') }).click()
  await page.getByRole('link', { name: /前回の判断.*記録/ }).waitFor()
  console.log('組織ナレッジで日次改善と前回の判断を往復できることを確認しました。')
  assert.equal(assignment(reopened).board.status, 'approved')
  assert.equal(assignment(reopened).board.kind, 'improvement')
  assert.equal(assignment(reopened).steps[2].instruction, '原典の行番号を追記')
  assert.deepEqual(
    reopened.directory
      .filter((e) => e.scope === job.id)
      .map((e) => e.id)
      .sort(),
    originalIDs,
  )
  console.log(
    '定例会議での保留、3工程への改善と全員の再承認を確認しました。再起動後も2人の社員IDは同一です。',
  )
  console.log('会社資料からの原則登録、5席の投票、決議と議事録の復元を確認しました。')
  assert.equal(rows(), [title, job.id, 2].join('|'))
  await page.goto(url)
  await page.getByLabel('外部モデル').selectOption('sim')
  await page.locator('.chat-log').getByText(question, { exact: true }).waitFor()
  await page.getByRole('region', { name: '現在のスレッド' }).getByText(title, { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'アプリとDBのコンテナを作り直し、同じ社員ID・業務・発言・スレッドを復元しました。外部モデル応答は模擬です。',
  )
} finally {
  try {
    await browser?.close()
  } finally {
    compose('down', '--volumes')
  }
}

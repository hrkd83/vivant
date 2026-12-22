// Explicitly paid local smoke test. Use the same commands as the setup wizard
// on an empty, process-local PGlite. No server, scheduler, or production DB.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  aiTextId,
  boardRoute,
  decisionEndpoint,
  installLocalFoundry,
  modelPlugins,
  organizationAccess,
  presetModel,
  readLocalFoundryKey,
  setupOptions,
} from '../server/ai-config.ts'
import { authorized } from '../server/boardPolicy.ts'
import { initialDiscovery, installDefaults, savePlugin, saveSetup } from '../server/installation.ts'
import { openLedger } from '../server/ledger.ts'
import { currentCatalog, currentRates } from '../server/modelRegistry.ts'
import { isListedModel } from '../server/foundryCatalog.ts'
import { apply, initial } from '../server/platform.ts'
import { createPresets } from '../server/presets.ts'
import type { Session } from '../server/schema.ts'
import { flushCharges, recordCharges } from '../server/usage.ts'
import { shareWebPacing } from '../server/webTransport.ts'
import { executionLabel } from '../server/workflow.ts'

if (
  process.argv.length !== 3 ||
  process.argv[2] !== '--real' ||
  process.env.VIVANT_RUNTIME ||
  process.env.CONTAINER_APP_NAME ||
  process.env.IDENTITY_ENDPOINT
)
  throw Error('ローカルから有料の初期設定検証を行う場合だけ --real を指定してください。')

const luna = 'gpt-6-luna',
  sol = 'gpt-6.1-sol'
const profile = await readFile(localPaths().aiConfig, 'utf8')
const key = await readLocalFoundryKey(profile)
process.env.VIVANT_RUNTIME = 'local-container'
process.env.VIVANT_AI_CONFIG = ''
delete process.env.VIVANT_ENDPOINTS
installLocalFoundry(profile, key)
const db = await openLedger<Session>({ dir: 'memory://' })
recordCharges(db.usage.write)
shareWebPacing(db.webPacing)
const request = () => crypto.randomUUID()
const read = async () => (await db.read())!
try {
  const presets = createPresets(db.presets)
  await presets.init(true)
  await db.change('init', 0, initial)
  const created = await installDefaults(db)
  assert.deepEqual(created.state.setup, {})
  assert.deepEqual(created.state.modelGrants, [])
  assert.equal(created.state.assignments.length, 6)
  assert.ok(
    created.state.assignments.every((j) => j.presetApproval && j.approved && !j.board && !authorized(j)),
  )
  assert.equal(currentCatalog().models.length, 0)
  assert.equal(currentRates().length, 0)

  const discovery = await initialDiscovery(db)(request(), new AbortController().signal)
  assert.equal(discovery.state.catalogIssue, undefined, discovery.state.catalogIssue)
  assert.ok(discovery.state.assignments.find((j) => j.presetId === 'catalog')?.presetBootstrapAt)
  assert.deepEqual(discovery.state.modelGrants, [])
  assert.ok(currentCatalog().models.some(isListedModel))
  console.log('候補収集', discovery.events[0].label)

  for (const target of [luna, sol]) {
    const candidate = modelPlugins((await read()).state.modelGrants!).find((m) => m.id === target)
    assert.ok(
      candidate &&
        candidate.status === 'candidate' &&
        !candidate.reason &&
        candidate.deployments.includes(target),
      target + ' の公式掲載と既存Foundry設定の配備を確認できません。',
    )
    // Use only the deployment already authorized in the local profile.
    for (const operation of ['register', 'enable'] as const) {
      const saved = await savePlugin(
        db,
        { action: 'modelPlugin', operation, target, deployment: target },
        request(),
        (await read()).seq,
      )
      await presets.bind()
      assert.equal(
        modelPlugins(saved.state.modelGrants!).find((m) => m.id === target)?.status,
        operation === 'register' ? 'registered' : 'enabled',
      )
    }
  }
  assert.equal(organizationAccess().model, aiTextId)
  assert.deepEqual(setupOptions().execution.toSorted(), [luna, sol].toSorted())
  assert.ok(setupOptions().board.includes(sol))
  assert.equal(decisionEndpoint(), undefined)
  const selected = await saveSetup(
    db,
    { action: 'setup', operation: 'select', execution: sol, board: sol },
    request(),
    (await read()).seq,
    false,
  )
  assert.equal(selected.state.setup?.execution, sol)
  assert.equal(selected.state.setup?.board, sol)
  const company = await apply(
    db,
    {
      action: 'narrative',
      version: 0,
      fields: {
        mission: '架空の青葉調査室として、現場に検証可能な情報を届ける',
        vision: '更新日と原典をたどって判断できる職場をつくる',
        values: '正確さ、透明性、個人情報の保護',
        priorities: '出典の確認と費用の把握を優先する',
        boundaries: '外部公開や新規契約は人が決める',
        story: '手作業の照合に時間を要するため定期点検を始めた',
      },
    },
    request(),
    selected.seq,
    true,
  )
  assert.ok(company.state.assignments.every((j) => !authorized(j) && !j.results.length))
  assert.equal((await db.usage.summary()).total.calls, 0)
  const started = await saveSetup(db, { action: 'setup', operation: 'start' }, request(), company.seq, true)
  assert.ok(started.state.setup?.completedAt)
  assert.ok(
    started.state.assignments.every((j) => authorized(j) && j.model === aiTextId && !j.executionPlan),
  )
  const choice = presetModel()!
  assert.equal(choice.model, sol)
  assert.equal(choice.effort, 'medium')
  assert.equal(boardRoute()?.name, choice.name)
  assert.equal(boardRoute()?.effort, 'high')
  console.log(
    '運用開始',
    JSON.stringify({
      実行: executionLabel(choice),
      審議設定: boardRoute(),
      Decision: !!decisionEndpoint(),
    }),
  )

  // Explicit runs avoid waiting for the next day after initial discovery.
  // Neither a quality hold nor a transport error causes an automatic retry.
  for (const kind of ['prices', 'catalog'] as const) {
    const { state, seq } = await read()
    const job = state.assignments.find((j) => j.presetId === kind)!
    const before = (await db.presets.read()).feeds.find((f) => f.id === kind)
    console.log('通常実行を開始', kind)
    try {
      const result = await apply(db, { action: 'run', target: job.id, text: '' }, request(), seq, true)
      const done = result.state.assignments.find((j) => j.id === job.id)!
      assert.equal(done.results.length, 1)
      const delivery = done.results[0]
      assert.equal(delivery.model, aiTextId)
      assert.ok(
        delivery.agents?.length &&
          delivery.agents.every((a) => a.model === executionLabel(choice) && a.outcome === 'completed'),
      )
      assert.deepEqual(
        delivery.quality?.map((q) => [q.role, q.status, q.agent.model]),
        [
          ['ファクトチェッカー', 'pass', executionLabel(choice)],
          ['独立レビュー担当', 'pass', executionLabel(choice)],
        ],
      )
      const { jobs, feeds } = await db.presets.read()
      const row = jobs.find((j) => j.id === kind)
      const feed = feeds.find((f) => f.id === kind)
      assert.equal(row?.status, 'done')
      assert.ok(feed && feed.id === kind)
      const count = feed.id === 'prices' ? feed.data.length : feed.data.models.filter(isListedModel).length
      assert.ok(count > 0)
      assert.equal(
        count,
        kind === 'prices' ? currentRates().length : currentCatalog().models.filter(isListedModel).length,
      )
      console.log(
        '納品と台帳反映',
        JSON.stringify({
          業務: kind,
          件数: count,
          集計: row?.summary,
          品質確認: delivery.quality?.map((q) => [q.role, q.status, q.reason]),
        }),
      )
    } catch (error) {
      process.exitCode = 1
      const saved = (await read()).state.assignments.find((j) => j.id === job.id)!
      console.error('検証失敗', kind, error instanceof Error ? error.message : '実行エラー')
      if (saved.lastQualityHold)
        console.log(
          '納品保留',
          JSON.stringify(saved.lastQualityHold.quality.map((q) => [q.role, q.status, q.reason])),
        )
      if (!saved.results.length)
        assert.deepEqual(
          (await db.presets.read()).feeds.find((f) => f.id === kind),
          before,
          '未納品の台帳が更新されました。',
        )
    }
  }
  const costs = await db.usage.summary()
  assert.deepEqual(
    costs.byModel.map((m) => m.key),
    [sol],
  )
  assert.equal(decisionEndpoint(), undefined)
} finally {
  try {
    await flushCharges()
    const usage = await db.usage.summary()
    console.log(
      'AI利用費概算（単価取得前は未算出）',
      JSON.stringify({ 合計: usage.total, モデル別: usage.byModel }),
    )
  } finally {
    recordCharges()
    await db.close()
  }
}

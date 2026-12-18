import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { fixtureNarrative } from '../scripts/fixtures/board.ts'
import {
  initAIConfig,
  applyGrants,
  initialVersionBindings,
  roleModel,
  setRoleBindings,
  setSetup,
  aiCredential,
  presetModel,
  decisionEndpoint,
  advisorName,
  modelPlugins,
} from './ai-config.ts'
import { initial } from './platform.ts'
import { openLedger } from './ledger.ts'
import { installDefaults } from './installation.ts'
import { ensurePresetAssignments, presetSeats } from './presetAssignments.ts'
import { routeHash } from './pluginBindings.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { lifecycleView, renewModel } from './modelLifecycle.ts'
import { authorized } from './boardPolicy.ts'
import type { ModelRole, Session } from './schema.ts'

const sources = {
  text: 'gpt-6-luna',
  board: 'gpt-6.1-sol',
  execution: 'gpt-6-terra',
  voice: 'gpt-live-1',
  decision: 'microsoft-decision-1.1',
  astra: 'gpt-6.2-astra',
}
const targets = {
  text: 'gpt-6.1-luna',
  board: 'gpt-6.2-sol',
  execution: 'gpt-6.1-terra',
  voice: 'gpt-live-9.9',
  decision: 'microsoft-decision-9.9',
  astra: 'gpt-6.3-astra',
}
function grant(id: string) {
  const connection = {
    endpoint: 'https://fake.openai.azure.com',
    deployment: 'alias-' + id,
    auth: 'key' as const,
    keyEnv: 'VIVANT_MODEL_KEY_T',
  }
  return {
    id,
    connection,
    enabled: true,
    binding: routeHash(id, connection),
    deployment: connection.deployment,
  }
}
const now = Date.now()
const date = (days: number) => new Date(now + days * 86400000).toISOString().slice(0, 10)
async function fixture(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '', VIVANT_MODEL_KEY_T: 'only-a-test-key' })
  initAIConfig()
  const prior = currentCatalog()
  t.after(() => {
    initAIConfig()
    publishCatalog(prior)
  })
  const original = Object.values(sources).map(grant)
  const grants = [...original, ...Object.values(targets).map(grant)]
  const publish = (ids: string[], remaining = 60) =>
    publishCatalog({
      region: 'global',
      asOf: date(0),
      source: 'test',
      models: grants.map((g) => ({
        id: g.id,
        provider: 'test',
        purpose: 'test',
        regions: [],
        globalStandard: true,
        ...(ids.includes(g.id) && { retirement: date(remaining) }),
      })),
    })
  publish([])
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const seats = await presetSeats(db.headquarters)
  const setup = {
    board: sources.board,
    execution: sources.execution,
    completedAt: date(-1),
    bindings: Object.fromEntries(original.map((g) => [g.id, g.binding])),
  }
  setSetup(setup)
  applyGrants(original)
  const roleBindings = initialVersionBindings(original)
  setRoleBindings(roleBindings)
  applyGrants(grants)
  const { state } = await db.change('init', 0, () => {
    const entry = initial()
    Object.assign(entry.state, { narrative: fixtureNarrative, modelGrants: grants, roleBindings, setup })
    ensurePresetAssignments(entry.state, seats)
    return entry
  })
  assert.ok(state.assignments.every(authorized))
  const requests: string[] = []
  const mode = { bad: false, veto: false, trialCount: 0, approvalCount: 0 }
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    requests.push(body.model ?? body.session?.model)
    if (body.session) {
      mode.trialCount++
      assert.equal(body.transport.type, 'webrtc')
      const sdp = body.transport.sdp.replaceAll('setup:actpass', 'setup:active')
      return Response.json({
        transport: { type: 'webrtc', sdp },
        session: { audio: { output: { voice: body.session.audio.output.voice } } },
      })
    }
    if (body.questions) {
      mode.trialCount++
      return Response.json({
        model: targets.decision,
        answers: { route: { choice: body.state.quantity === 3 ? 'three' : 'two' } },
      })
    }
    const vote = !!body.text?.format?.schema?.properties?.approve
    if (vote) mode.approvalCount++
    else mode.trialCount++
    const veto = vote && mode.veto && mode.approvalCount === 7
    const text = JSON.stringify(
      vote
        ? { approve: !veto, reason: veto ? '再検証が必要' : '許可と試行の範囲を確認' }
        : body.text?.format?.schema?.properties?.route
          ? { route: JSON.parse(body.input).quantity === 3 ? 'three' : 'two' }
          : { approved: false, remaining: mode.bad ? 7 : 4 },
    )
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  })
  const run = () => renewModel(db, crypto.randomUUID(), t.signal, now)
  return { db, state, run, mode, original, grants, requests, publish }
}

test('共通6用途の自律移行。候補だけを試行して現役5人が前後に投票し、旧版廃止・再起動後も全定例業務が認可される', async (t) => {
  const { db, state, publish, requests, run, grants } = await fixture(t)
  for (const role of ['text', 'execution', 'decision', 'voice', 'astra', 'board'] as ModelRole[]) {
    publish([sources[role]])
    const before = (await db.read())!.state
    assert.equal(roleModel(role), sources[role])
    const notice = lifecycleView(before, now).notices[0]
    assert.equal(notice.status, 'pending', role)
    assert.ok(notice.candidates.includes(targets[role]), role)
    requests.length = 0
    const result = await run()
    const report = result?.state.modelReviews?.[0]
    assert.equal(report?.status, 'applied', JSON.stringify({ role, report, requests }))
    assert.equal(report?.before?.length, 5)
    assert.equal(report?.after?.length, 5)
    assert.equal(roleModel(role), targets[role])
    assert.deepEqual(requests.slice(0, 5), Array(5).fill('alias-' + sources.board))
    assert.deepEqual(requests.slice(-5), Array(5).fill('alias-' + sources.board))
    assert.equal(requests[5], 'alias-' + targets[role])
    assert.deepEqual(result!.state.modelGrants, grants)
    assert.deepEqual(result!.state.setup, state.setup)
    assert.ok(result!.state.assignments.every(authorized))
    assert.deepEqual(lifecycleView(result!.state, now).notices, [])
    assert.equal(await run(), undefined)
  }
  const knowledge = await db.boardKnowledge()
  assert.equal(knowledge.total, 6)
  assert.equal(knowledge.minutes[0].rounds[1].votes.length, 5)
  publish(Object.values(sources), -1)
  initAIConfig()
  const reboot = await installDefaults(db)
  assert.ok(reboot.state.assignments.every(authorized))
  assert.equal((await aiCredential('text')).model, 'alias-' + targets.text)
  assert.equal((await aiCredential('voice')).model, 'alias-' + targets.voice)
  assert.equal(decisionEndpoint()?.name, 'Microsoft Decision-9.9')
  assert.equal(presetModel()?.model, targets.execution)
  assert.match(advisorName('sol'), /6\.2/)
  assert.equal(lifecycleView(reboot.state).notices.length, 0)
})

test('候補不足を90日前から報告。未許可・同時廃止の接続は試さず、停止中の日次会議の代理投票もしない', async (t) => {
  const { db, original, grants, requests, state, run, publish } = await fixture(t)
  publish([sources.voice], 91)
  assert.deepEqual(lifecycleView(state, now).notices, [])
  publish([sources.voice], 90)
  applyGrants(original)
  const view = lifecycleView({ ...state, modelGrants: original }, now)
  const notice = view.notices[0]
  assert.equal(notice.status, 'prepare')
  assert.match(notice.preparation, /WebRTC.*GPT-Live 9\.9.*配備先URL.*Entra ID/)
  assert.equal(await run(), undefined)
  applyGrants(grants)
  publish([sources.voice, targets.voice])
  assert.equal(await run(), undefined)
  publish([sources.voice], -1)
  const expired = modelPlugins(original).filter((m) => m.id === sources.voice)
  assert.ok(!expired.length || expired[0].reason)
  assert.equal(await run(), undefined)
  publish([sources.voice])
  await db.change(
    'pause',
    (s) => !s.active,
    (prev) => {
      const next = prev!
      const daily = next.assignments.find((j) => j.presetId === 'daily')!
      daily.approved = false
      return {
        state: next,
        event: { action: 'pause', target: daily.id, actor: 'test', label: '定例の停止' },
      }
    },
  )
  assert.equal(await run(), undefined)
  assert.deepEqual(requests, [])
})

test('選定用モデルの後継に許可済みテキストを試行できる。個別計画での旧版の使用は切替後も通知する', async (t) => {
  const { db, original, requests, run, publish } = await fixture(t)
  publish([sources.decision])
  applyGrants(original)
  await db.change(
    'restrict',
    (s) => !s.active,
    (prev) => ({
      state: { ...prev!, modelGrants: original },
      event: { action: 'restrict', target: 'platform', actor: 'test', label: '当初の配備のみ' },
    }),
  )
  const result = await run()
  assert.equal(result?.state.modelReviews?.[0].status, 'applied')
  assert.equal(roleModel('decision'), sources.text)
  assert.deepEqual(requests.slice(5, 7), ['alias-' + sources.text, 'alias-' + sources.text])
  const state = structuredClone(result!.state)
  const sample = state.assignments.find((j) => j.presetId === 'blog')!
  sample.executionPlan = {
    router: 'Microsoft Decision-1.1',
    steps: [
      {
        model: sources.text,
        name: 'テキスト',
        effort: 'low',
        reason: '判定用の根拠を抽出',
        decision: { question: '確認済みか', options: [] },
      },
    ],
    quality: {},
  }
  const notice = lifecycleView(state, now).notices[0]
  assert.equal(notice.model, sources.decision)
  assert.ok(notice.uses.some((s) => s.includes('選定・判定')))
  assert.ok(notice.candidates.includes(sources.text))
  assert.equal(notice.status, 'pending')
})

for (const failure of ['veto', 'bad'] as const)
  test('審議保留・不正な応答では現行を維持し当日再送しない ' + failure, async (t) => {
    const { db, mode, requests, run, publish } = await fixture(t)
    publish([sources.board])
    mode[failure] = true
    const result = await run()
    const review = result?.state.modelReviews?.[0]
    assert.equal(
      review?.status,
      failure === 'bad' ? 'failed' : 'rejected',
      JSON.stringify({ review, requests }),
    )
    assert.equal(review?.after?.length, failure === 'bad' ? undefined : 5)
    assert.equal(roleModel('board'), sources.board)
    assert.ok(!result?.state.active)
    assert.equal(lifecycleView((await db.read())!.state).notices[0].status, 'failed')
    assert.equal(await run(), undefined)
    assert.equal(mode.trialCount, 1)
  })

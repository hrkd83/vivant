import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { aiTextId } from './ai-config.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { preparePreset } from './presetWork.ts'
import type { Assignment, OfficialCatalog, ExecutionChoice, Setup } from './schema.ts'

const at = Date.UTC(2032, 0, 1)
const date = (offset: number) => new Date(Date.UTC(2032, 0, 1 + offset)).toISOString().slice(0, 10)
const choice = (model: string): ExecutionChoice => ({
  model,
  name: '非公開の接続名',
  effort: 'low',
  reason: '非公開の理由',
})
function assignment(id: number, model?: string): Assignment {
  return {
    id: 'internal-job-' + id,
    title: '集計',
    model: aiTextId,
    approved: true,
    brief: '非公開の依頼',
    outcome: '非公開の成果条件',
    rules: '非公開の手順',
    steps: [{ role: '照合', name: 'AIナツ', instruction: '非公開の指示' }],
    ...(model && { executionPlan: { router: model, steps: [choice(model)], quality: {} } }),
    sources: [],
    discussion: [],
    results: [],
  }
}

function catalog(
  t: TestContext,
  records: Pick<OfficialCatalog['models'][number], 'id' | 'retirement' | 'retirements'>[],
) {
  const initial = currentCatalog()
  t.after(() => publishCatalog(initial))
  t.mock.method(Date, 'now', () => at)
  t.mock.method(globalThis, 'fetch', () => assert.fail('日次資料の作成で外部取得を行わない'))
  publishCatalog({
    asOf: date(-1),
    source: 'https://internal.invalid/catalog',
    region: 'global',
    models: records.map((m) => ({ ...m, provider: 'test', purpose: 'test', regions: [] })),
  })
}

async function daily(t: TestContext, assignments: Assignment[], setup?: Setup) {
  const { text } = await preparePreset(
    { assignments, setup, chat: [] },
    { ...assignment(0), presetId: 'daily' },
    t.signal,
  )
  assert.doesNotMatch(text, /internal|非公開|AIナツ|https?:\/\//)
  return JSON.parse(text)
}

test('日次は点検時点・30日後の境界を含めて期限を区別し、移行候補の件数から断定しない', async (t) => {
  catalog(t, [
    { id: 'reached', retirement: date(0) },
    { id: 'soon', retirement: date(30) },
    { id: 'later', retirement: date(31) },
    { id: 'undated' },
  ])
  const report = await daily(t, [
    assignment(1, 'reached'),
    assignment(2, 'soon'),
    assignment(3, 'later'),
    assignment(4, 'undated'),
    { ...assignment(5, 'soon'), approved: false },
    { ...assignment(6, 'soon'), supersededBy: ['internal-job-7'] },
  ])
  const info = report.廃止予定の点検
  assert.equal(report.対象件数, 4)
  assert.equal(info.点検日UTC, date(0))
  assert.equal(info.期限日UTC, date(30))
  assert.equal(info.モデル台帳取得日UTC, date(-1))
  assert.equal(info['30日以内の廃止予定'], '対象あり')
  assert.deepEqual(info.期間内の業務番号, [2])
  assert.deepEqual(info.到来済みの業務番号, [1])
  assert.deepEqual(info.未確認を含む業務番号, [4])
  const [past, due, later, missing] = report.業務
  assert.equal(past.廃止日点検.到来済み, 1)
  assert.equal(past.モデル移行候補.length, 1)
  assert.equal(due.廃止日点検.期間内, 1)
  assert.deepEqual(due.モデル移行候補, [{ model: 'soon', retirement: date(30) }])
  assert.equal(later.廃止日点検.期間後, 1)
  assert.deepEqual(later.モデル移行候補, [])
  assert.deepEqual(missing.モデル移行候補, [])
  assert.equal(later.廃止日点検['30日以内の廃止予定'], '対象なし')
  assert.equal(missing.廃止日点検['30日以内の廃止予定'], '未確認')
})

test('日次は未特定、複数版の廃止日不一致、確認済みの対象なし、点検業務なしを区別する', async (t) => {
  catalog(t, [
    { id: 'normal', retirement: date(50) },
    {
      id: 'ambiguous',
      retirements: [
        { version: 'a', date: date(4) },
        { version: 'b', date: date(60) },
      ],
    },
  ])
  const check = async (jobs: Assignment[]) => (await daily(t, jobs)).廃止予定の点検['30日以内の廃止予定']
  assert.equal(await check([]), '点検業務なし')
  assert.equal(await check([assignment(1, 'normal')]), '対象なし')
  assert.equal(await check([assignment(1, 'normal'), assignment(2, 'ambiguous')]), '未確認')
  const anonymous = { ...assignment(3), model: 'internal-connection' }
  const report = await daily(t, [anonymous])
  assert.equal(report.廃止予定の点検['30日以内の廃止予定'], '未確認')
  assert.equal(report.業務[0].廃止日点検.利用モデル, '未特定')
})

test('日次は共通モデルより個別計画を優先し、選定・補助・品質検査の重複と一部未確認を識別する', async (t) => {
  catalog(t, [
    { id: 'normal', retirement: date(60) },
    { id: 'soon', retirement: date(4) },
    { id: 'planner', retirement: date(12) },
    { id: 'review', retirement: date(3) },
  ])
  const preset: Assignment = { ...assignment(1), presetId: 'daily' }
  const planned: Assignment = {
    ...assignment(2),
    presetId: 'weekly',
    executionPlan: {
      router: 'planner',
      steps: [{ ...choice('normal'), tools: [{ kind: 'tts', model: 'speech:tts', reason: '非公開' }] }],
      quality: { 独立レビュー担当: choice('review'), ファクトチェッカー: choice('normal') },
    },
  }
  const report = await daily(t, [preset, planned], {
    execution: 'soon',
    completedAt: new Date(at).toISOString(),
    bindings: { soon: 'internal-binding' },
  })
  const [shared, custom] = report.業務
  assert.equal(shared.廃止日点検.期間内, 1)
  assert.equal(custom.廃止日点検.特定数, 4)
  assert.equal(custom.廃止日点検.期間内, 2)
  assert.equal(custom.廃止日点検.廃止日未確認, 1)
  assert.deepEqual(report.廃止予定の点検.期間内の業務番号, [1, 2])
  assert.deepEqual(report.廃止予定の点検.未確認を含む業務番号, [2])
})

test('日次は名称がすべて伏字でも業務番号と工程順に対応する職務番号を照合できる', async (t) => {
  catalog(t, [])
  const a = assignment(1)
  a.steps.push({ ...a.steps[0], role: '集計' }, { ...a.steps[0] })
  const report = await daily(t, [a, assignment(2)])
  const masked = JSON.parse(JSON.stringify(report).replace(/照合|集計/gu, '＊＊'))
  assert.deepEqual(masked.業務[0].職務, ['＊＊', '＊＊', '＊＊'])
  assert.equal(masked.業務[0].番号, 1)
  assert.equal(masked.業務[1].番号, 2)
  assert.deepEqual(masked.業務[0].職務番号, [1, 2, 1])
  assert.deepEqual(masked.業務[1].職務番号, [1])
})

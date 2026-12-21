import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedView, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { advisoryEvidence } from './advisory.ts'
import { advisoryOutput, reportSchema, reportText } from './advisoryReport.ts'
import type { AgentView } from './agentTypes.ts'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import { designDigest, seats } from './boardPolicy.ts'
import { meetingFacts } from './meetingReport.ts'
import { preparePreset } from './presetWork.ts'
import type { Assignment, CostGroup, Session } from './schema.ts'

const at = new Date(0).toISOString()
function work(ms: number): AgentView {
  return {
    id: 'internal',
    role: '整理',
    model: 'test',
    state: 'released',
    outcome: 'completed',
    turns: 2,
    limit: 3,
    tools: [],
    startedAt: at,
    endedAt: new Date(ms).toISOString(),
  }
}
function job(id: string, ms?: number): Assignment {
  return {
    id,
    model: 'test',
    approved: true,
    brief: '非公開の依頼',
    outcome: '',
    rules: '',
    discussion: [],
    steps: [{ role: '整理', name: 'AIナツ', instruction: '非公開の指示' }],
    sources: [
      { name: '資料', scope: '', route: 'API', endpoint: 'internal', operation: '非公開の取得条件' },
    ],
    results:
      ms === undefined
        ? []
        : [
            {
              at,
              model: 'test',
              agents: [work(ms)],
              steps: [{ role: '整理', instruction: '', id: 'internal', output: '非公開の成果' }],
            },
          ],
  }
}
const cost = (key: string, yen: number, unpriced = 0): CostGroup => ({
  key,
  yen,
  calls: 2,
  unpriced,
  inputTokens: 0,
  outputTokens: 0,
  seconds: 0,
})

test('会議では初回と修正の生成応答を合算し、間の検査に要した時間は除外する', () => {
  const item = job('a', 10)
  item.results[0].qualityHistory = {
    stop: 'passed',
    revisions: [{ ...work(45), id: 'revision', startedAt: new Date(30).toISOString() }],
    rounds: [],
  }
  const [row] = meetingFacts([item], [])
  assert.equal(row.直近完了の業務担当計測.応答回数, 4)
  assert.equal(row.直近完了の業務担当計測.経過ミリ秒, 25)
})

test('会議の計測では算出不可と未計測を区別し、未算出を含む費用は比較しない', () => {
  const rows = meetingFacts(
    [job('a', 10), job('b', 10), job('c', 30), job('d'), job('e'), job('f'), job('g')],
    [cost('b', 2), cost('a', 1), cost('c', 20, 1), cost('d', 0, 2), cost('e', 3, 2), cost('g', 0, 3)],
  )
  assert.deepEqual(
    rows.map((r) => r.費用.区分),
    ['全件算出', '全件算出', '一部未算出', '算出不可', '一部未算出', '未計測', '記録要確認'],
  )
  assert.deepEqual(rows[0].費用.累計額比較, { 順位: 2, 比較対象数: 2 })
  assert.ok(rows.slice(2).every((r) => !r.費用.累計額比較))
  assert.equal(rows[3].費用.算出分の概算円, undefined)
  assert.equal(rows[4].費用.算出分の概算円, 3)
  assert.deepEqual(
    rows.slice(0, 3).map((r) => r.直近完了の業務担当計測.経過時間比較?.順位),
    [2, 2, 1],
  )
  assert.equal(rows[3].直近完了の業務担当計測.区分, '未計測')
})

test('日次の議題と接続提案は伏字でも業務番号、品質保留、資料とツールの関係を維持する', async (t) => {
  const a = job('internal-a')
  a.failedRuns = 1
  a.lastQualityHold = {
    at,
    quality: [
      { role: 'ファクトチェッカー', status: 'insufficient', reason: '非公開の指摘', agent: work(1) },
    ],
  }
  const b = { ...job('internal-b', 30), title: '確認 https://example.invalid/private' }
  const state: Session = { assignments: [a, b], chat: [] }
  const costs = [cost(a.id, 0, 2)]
  const daily = await preparePreset(
    state,
    { ...job('daily'), presetId: 'daily' },
    t.signal,
    undefined,
    async () => costs,
  )
  const advice = advisoryEvidence(state, costs, [
    { id: 'ignored', protocol: 'LLM', name: '非公開のモデル' },
    { id: 'another', protocol: 'API', name: '共有資料' },
    { id: 'internal', protocol: 'API', name: '確定資料' },
  ])
  for (const input of [daily.text, JSON.stringify(advice)]) {
    assert.doesNotMatch(input, /非公開|internal|example\.invalid|1970-/)
    const rows = JSON.parse(input).業務
    assert.equal(rows[0].業務名, '名称未設定')
    assert.equal(rows[0].実績区分, '完了なし・失敗あり')
    assert.equal(rows[0].品質保留, '根拠不足')
    assert.equal(rows[0].費用.区分, '算出不可')
    assert.equal(rows[1].番号, 2)
  }
  const masked = JSON.parse(JSON.stringify(advice).replace(/共有資料|確定資料/gu, '伏字'))
  assert.equal(masked.業務[0].資料[0].ツール番号, masked.登録ツール[1].ツール番号)
  assert.notEqual(masked.業務[0].資料[0].ツール番号, masked.登録ツール[0].ツール番号)
})

test('接続提案は名前が全て同じ伏字でも業務ごとの工程と資料を識別できる', () => {
  const hidden = '＊＊＊＊'
  const first = job('internal-a')
  first.steps.push({ ...first.steps[0] })
  first.sources.push({ ...first.sources[0], endpoint: 'internal-other' })
  const assignments = [first, job('internal-b')].map((j) => ({
    ...j,
    title: hidden,
    steps: j.steps.map((s) => ({ ...s, role: hidden })),
    sources: j.sources.map((s) => ({ ...s, name: hidden })),
  }))
  const advice = advisoryEvidence(
    { assignments, chat: [] },
    [],
    [
      { id: 'internal-other', protocol: 'API', name: hidden },
      { id: 'internal', protocol: 'API', name: hidden },
    ],
  )
  assert.doesNotMatch(JSON.stringify(advice), /非公開|internal|AIナツ/)
  assert.deepEqual(
    advice.業務.flatMap((j) => j.工程.map((s) => [j.番号, s.工程番号])),
    [
      [1, 1],
      [1, 2],
      [2, 1],
    ],
  )
  assert.deepEqual(
    advice.業務.flatMap((j) => j.資料.map((s) => [j.番号, s.資料番号, s.ツール番号])),
    [
      [1, 1, 2],
      [1, 2, 1],
      [2, 1, 2],
    ],
  )
})

test('接続案の対象番号が台帳にない場合と候補なしで賛成した記録を拒否する', () => {
  const record = {
    台帳: { 業務: [{ 番号: 1 }], 対象件数: 1 },
    分析: '手順を確認',
    接続案: { candidate: true, target: 1, plan: '対象を確認' },
    意見: seats.map((role) => ({ role, support: true, reason: '確認済み' })),
    結論: '検討を提案',
  }
  const report = reportText(Object.fromEntries(reportSchema.required.map((k) => [k, '検討事項'])))
  const check = () => advisoryOutput(report, JSON.stringify(record))
  assert.ok(check())
  record.接続案.target = 2
  assert.equal(check(), undefined)
  record.接続案 = { candidate: false, target: 0, plan: '追加調査' }
  record.結論 = '追加を見送り'
  assert.equal(check(), undefined)
})

test('週次は比較可能な通常業務だけを対象に同名の職務を照合する', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const route = { resource: 'test-only', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: {
        text: 'test-only/gpt-6-luna',
        voice: 'test-only/gpt-live-1',
        sol: 'test-only/gpt-6.1-sol',
      },
    }),
    'fake-account-key-for-tests-only',
  )
  t.after(() => initAIConfig())
  const jobs = ['a', 'b'].map((id) => approvedView({ ...job(id, 5), sources: [], model: aiTextId }))
  const state: Session = {
    assignments: [...jobs, job('missing')],
    narrative: fixtureNarrative,
    chat: [],
    portfolioInputs: Object.fromEntries(
      jobs.map((j) => [j.id, { at, digest: designDigest(j), text: '非公開の入力', references: [] }]),
    ),
  }
  const input = await preparePreset(state, { ...job('weekly'), presetId: 'weekly' }, t.signal)
  assert.doesNotMatch(input.text, /非公開|internal|1970-/)
  const rows = JSON.parse(input.text).業務
  assert.equal(rows.length, 2)
  assert.deepEqual(
    rows.map((r: { 職務番号: number[] }) => r.職務番号),
    [[1], [1]],
  )
})

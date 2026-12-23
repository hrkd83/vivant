import assert from 'node:assert/strict'
import test from 'node:test'
import { limits } from './limits.ts'
import type { Assignment, ExecutionChoice, Result, Session } from './schema.ts'
import type { AgentView } from './agentTypes.ts'
import {
  canReviseStep,
  decisionStats,
  measuredTrial,
  measuredWork,
  preflightMeter,
  qualityResponses,
  responseBudget,
  trialExecution,
  trialOutputs,
  workResponses,
  workSessions,
} from './trialMeasurement.ts'
import { replayInputs } from './portfolioTrial.ts'
import { reviewedVersion } from './portfolioPlan.ts'

const job = { steps: [{ role: '作成' }, { role: '照合' }, { role: '作成' }] } as Assignment
const worker = {
  id: 'a',
  role: '作成',
  state: 'released',
  outcome: 'completed',
  turns: 4,
  limit: limits.turnsPerStep * 2,
  startedAt: '2026-12-18T01:00:00Z',
  endedAt: '2026-12-18T01:00:08Z',
} as AgentView
const reviewer = {
  ...worker,
  id: 'b',
  role: '照合',
  turns: 2,
  limit: limits.turnsPerStep,
  startedAt: '2026-12-18T01:00:02Z',
  endedAt: '2026-12-18T01:00:04Z',
}
test('兼務と時間の重なりを含め、回収した業務担当だけを集計する', () => {
  assert.deepEqual(measuredTrial(job, [worker, reviewer]), { turns: 6, elapsedMs: 8000 })
  assert.throws(() => measuredTrial(job, [worker]))
  assert.throws(() => measuredTrial(job, [worker, { ...reviewer, role: worker.role }]))
  assert.throws(() => measuredTrial(job, [worker, { ...reviewer, limit: 1 }]))
  assert.throws(() => measuredTrial(job, [worker, { ...reviewer, endedAt: undefined }]))
  assert.throws(() => measuredTrial(job, [worker, { ...reviewer, turns: 0 }]))
  assert.equal(measuredWork([worker, worker]), undefined)
  assert.equal(measuredWork([{ ...worker, outcome: 'interrupted' }]), undefined)
})
test('点検は終了した接続担当の実記録のみを使用し、セッションIDを外に渡さない', () => {
  assert.throws(() => preflightMeter(job, worker))
  const agent = { ...reviewer, role: '接続設計担当', runtime: { sessionId: 'opaque-session' } } as AgentView
  const result = preflightMeter(job, agent)
  assert.match(result, /2担当・3工程/)
  assert.match(result, /応答2回、起動から回収まで2000ミリ秒/)
  assert.doesNotMatch(result, /opaque-session/)
  assert.throws(() => preflightMeter(job, { ...agent, endedAt: undefined }))
})

test('生成の下書き・自己確認と、各1回の品質確認を別に集計して合算する', () => {
  const assignment = { ...job, model: 'vivant-text', steps: job.steps.slice(0, 1) }
  const agent = { ...reviewer, role: '接続設計担当', runtime: { sessionId: 'opaque' } } as AgentView
  assert.match(preflightMeter(assignment, agent), /生成工程は計2〜4応答。.*計2応答。合計4〜6応答/)
  assert.match(preflightMeter(assignment, agent), /最大3回修正.*試行は最大24応答/)
  const blog = responseBudget({ ...assignment, presetId: 'blog' })
  assert.match(
    preflightMeter({ ...assignment, presetId: 'advisory' }, agent),
    /接続改善会議.*入力準備として別掲.*初回生成・修正・初回検査・再検査の実測と差分/,
  )
  assert.deepEqual(blog.initial, { 最小: 4, 上限: 6 })
  assert.equal(blog.trialMaximum, 24)
  assert.deepEqual(blog.total, { 最小: 4, 上限: 27 })
  assert.match(
    preflightMeter({ ...assignment, factCheck: { required: false, reason: '架空の話' } }, agent),
    /合計3〜5応答.*再検査は計1応答.*試行は最大20応答/,
  )
  assert.throws(() => measuredTrial(assignment, [{ ...worker, limit: limits.turnsPerStep, turns: 1 }]))
})

test('同じ実行の修正分と各版の検査は初回・最終分と重複させない', () => {
  const check = {
    role: '独立レビュー担当' as const,
    status: 'pass' as const,
    reason: '指摘なし',
    agent: { ...worker, id: 'check', turns: 1 },
  }
  const result: Result = {
    at: '',
    model: 'vivant-text',
    steps: [],
    agents: [worker],
    quality: [check],
  }
  assert.equal(workResponses(result), 4)
  assert.equal(qualityResponses(result), 1)
  result.qualityHistory = {
    stop: 'passed',
    revisions: [{ ...worker, id: 'rewrite', turns: 2 }],
    rounds: [
      {
        digest: 'before',
        checks: [{ ...check, agent: { ...check.agent, id: 'first' }, status: 'revise', reason: '要修正' }],
      },
      { digest: 'after', checks: [check] },
    ],
  }
  assert.equal(measuredWork(workSessions(result)!)?.turns, 6)
  assert.equal(workResponses(result), 6)
  assert.equal(qualityResponses(result), 2)
})

test('分岐と再訪は通過順・応答数を検査し、未訪問の担当を実績に数えない', () => {
  const text: ExecutionChoice = { name: 'GPT-6 Luna', model: 'gpt-6-luna', effort: 'low', reason: '分類' }
  const decide: ExecutionChoice = {
    ...text,
    decision: {
      question: '差戻しが必要か',
      options: [
        { label: '不足', criterion: '不足項目あり' },
        { label: '完了', criterion: '不足なし' },
      ],
    },
    branches: [
      { label: '不足', next: 1, maxRepeats: 1 },
      { label: '完了', next: 3 },
      { label: '要確認', next: 2 },
    ],
  }
  const assignment: Assignment = {
    ...job,
    model: 'vivant-text',
    steps: ['作成', '未訪問', '照合'].map((role) => ({ role, instruction: role })),
    executionPlan: {
      router: 'Microsoft Decision-1.1',
      steps: [decide, { ...text, branches: [{ label: '*', next: 'end' }] }, text],
      quality: {},
    },
  }
  assert.equal(canReviseStep(assignment, 0), false)
  assert.equal(canReviseStep(assignment, 1), true)
  assert.equal(canReviseStep(assignment, 2), true)
  assert.equal(canReviseStep(job, 1), false)
  const decisionOnly = {
    ...assignment,
    steps: assignment.steps.slice(0, 1),
    executionPlan: { ...assignment.executionPlan!, steps: [{ ...decide, branches: undefined }] },
  }
  assert.equal(responseBudget(decisionOnly).revisions, 0)
  assert.equal(responseBudget(decisionOnly).total.上限, 4)
  const actors = [worker, { ...reviewer, limit: worker.limit }]
  const first = { ...assignment.steps[0], id: worker.id, stepNumber: 1, output: '不足' }
  const results: Result['steps'] = [
    first,
    { ...first, output: '完了' },
    { ...assignment.steps[2], id: reviewer.id, stepNumber: 3, output: '下書き' },
  ]
  const run = trialExecution(assignment, actors, results)
  assert.deepEqual(run.route, { 実行経路: [1, 1, 3], 未試行工程: [2] })
  assert.deepEqual(
    run.inspection.判定工程?.map((d) => d.選択結果),
    ['不足', '完了'],
  )
  assert.equal(run.reading.turns, 6)
  assert.deepEqual(
    decisionStats({
      at: '',
      model: assignment.model,
      executionPlan: assignment.executionPlan,
      steps: results,
    }),
    {
      実行経路: [1, 1, 3],
      判定回数: 2,
      要確認の工程番号: [],
    },
  )
  assert.throws(() => trialExecution(assignment, actors, [first, ...results]))
  assert.throws(() => trialExecution(assignment, actors, [first, results[2]]))
  assert.throws(() => trialExecution(assignment, actors, [first, results[1]]))
  assert.throws(() => trialExecution(assignment, [{ ...worker, turns: 5 }, actors[1]], results))
  assert.throws(() =>
    trialExecution(assignment, actors, [...results.slice(0, 2), { ...results[2], id: worker.id }]),
  )
})

test('音声だけの入力を同一資料で再生し、異なる録音の統合は保留。審議資料と検査記録からバイナリを除外', () => {
  const assignment: Assignment = {
    ...job,
    id: 'j',
    brief: '音声原稿',
    model: 'vivant-text',
    sources: [{ name: '録音', scope: '依頼内容', operation: '', route: 'manual', endpoint: '' }],
    steps: [{ role: '照合', instruction: '原稿を校正する' }],
    executionPlan: {
      router: 'Microsoft Decision-1.1',
      steps: [
        {
          name: 'GPT-6 Luna',
          model: 'gpt-6-luna',
          effort: 'low',
          reason: '校正',
          tools: [
            { kind: 'stt', model: 'speech:stt', reason: '録音取得' },
            { kind: 'tts', model: 'speech:tts', reason: '原稿の読み上げ' },
          ],
        },
      ],
      quality: {},
    },
    results: [],
  }
  assert.equal(responseBudget(assignment).revisions, 0)
  assert.equal(responseBudget(assignment).total.上限, 6)
  const clip = { at: '', digest: '', text: '', references: [], audio: 'OGG-ONE' }
  const state = {
    assignments: [assignment],
    portfolioInputs: { j: clip, k: { ...clip, audio: 'OGG-TWO' } },
  } as unknown as Session
  const saved = reviewedVersion(state, assignment)
  assert.match(
    replayInputs(state, [assignment], { ...assignment, executionPlan: undefined }).issue ?? '',
    /文字起こし/,
  )
  assert.equal(replayInputs(state, [assignment], assignment).audio, clip.audio)
  assert.match(
    replayInputs(state, [assignment, { ...assignment, id: 'k' }], assignment).issue ?? '',
    /異なる音声/,
  )
  clip.audio = 'OGG-TWO'
  assert.notEqual(saved, reviewedVersion(state, assignment))
  assert.equal(replayInputs(state, [assignment, { ...assignment, id: 'k' }], assignment).audio, clip.audio)
  const results: Result['steps'] = [
    {
      id: reviewer.id,
      ...assignment.steps[0],
      output: '原稿',
      transcript: '文字資料',
      assets: [{ kind: 'tts', model: '合成', mime: 'audio/ogg', base64: 'AUDIO-PRIVATE' }],
    },
  ]
  const record = trialExecution(assignment, [reviewer], results)
  assert.equal(record.inspection.音声資料?.[0].文字起こし, '文字資料')
  assert.equal(record.inspection.生成ファイル?.[0].mime, 'audio/ogg')
  assert.doesNotMatch(JSON.stringify(record), /AUDIO-PRIVATE/)
  assert.doesNotMatch(record.summary, /文字資料/)
  const changed = structuredClone(results)
  changed[0].assets![0].base64 = 'NEW-AUDIO'
  assert.notDeepEqual(trialOutputs(results), trialOutputs(changed))
})

import { createHash } from 'node:crypto'
import type { AgentView } from './agentTypes.ts'
import type { Assignment, Result } from './schema.ts'
import { aiTextId } from './ai-config.ts'
import { qualityReviewersFor } from './boardPolicy.ts'
import { limits } from './limits.ts'
import { checkPath, hasFlow, visitLimit } from './flow.ts'

// Only completed work sessions have a 1:1 correspondence between the
// supervisor's counted turns and responses received. Never count an aborted call.
export function measuredWork(agents: AgentView[]) {
  if (!agents.length || new Set(agents.map((a) => a.id)).size !== agents.length) return
  let first = Infinity,
    last = -Infinity,
    turns = 0
  for (const a of agents) {
    const start = Date.parse(a.startedAt)
    const end = Date.parse(a.endedAt ?? '')
    if (
      a.state !== 'released' ||
      a.outcome !== 'completed' ||
      !Number.isSafeInteger(a.turns) ||
      a.turns < 1 ||
      !Number.isSafeInteger(a.limit) ||
      a.turns > a.limit ||
      !(end >= start)
    )
      return
    turns += a.turns
    first = Math.min(start, first)
    last = Math.max(end, last)
  }
  return { turns, elapsedMs: last - first }
}

// Initial roles can overlap. Revisions run in sequence with independent
// checks in between. Count only time spent in generation sessions.
export function measuredGeneration(
  initial: ReturnType<typeof measuredWork>,
  history?: Result['qualityHistory'],
) {
  if (!initial) return
  let { turns, elapsedMs } = initial
  for (const view of history?.revisions ?? []) {
    const reading = measuredWork([view])
    if (!reading) return
    turns += reading.turns
    elapsedMs += reading.elapsedMs
  }
  return { turns, elapsedMs }
}

export function trialPlan(job: Pick<Assignment, 'steps'>) {
  const roles = new Map<string, number>()
  for (const step of job.steps) roles.set(step.role, (roles.get(step.role) ?? 0) + 1)
  return roles
}

// Reuse the approved path. Never replay a classification or a tool call
// to change a deliverable that has already been reviewed.
export function canReviseStep(job: Pick<Assignment, 'steps' | 'executionPlan'>, index: number) {
  const step = job.executionPlan?.steps[index]
  if (!job.steps[index] || (job.executionPlan && !step) || step?.decision || step?.tools?.length)
    return false
  return step?.branches ? step.branches.some((b) => b.next === 'end') : index === job.steps.length - 1
}

// A saved result's main agents and quality hold only the initial work and
// final verdict. Additional generation sessions and prior checks count once.
export function workSessions(result?: Result) {
  return result?.agents?.concat(result.qualityHistory?.revisions ?? [])
}

export function workResponses(result: Result) {
  return workSessions(result)?.reduce((n, a) => n + a.turns, 0)
}

export function qualityResponses(result: Pick<Result, 'quality' | 'qualityHistory'>) {
  const checks = result.qualityHistory?.rounds.flatMap((round) => round.checks) ?? result.quality
  return checks?.reduce((n, q) => n + q.agent.turns, 0)
}

// A classification replaces the draft/revision cycle with one evidence
// extraction and one label selection, both counted by the same supervisor.
export function responseBudget(job: Assignment) {
  const steps = job.steps.map(({ role }, i) => {
    const decision = !!job.executionPlan?.steps[i]?.decision
    return {
      role,
      decision,
      minimum: decision || job.model === aiTextId ? 2 : 1,
      maximum: decision ? 2 : limits.turnsPerStep,
    }
  })
  const branched = hasFlow(job.executionPlan)
  const visits = job.executionPlan ? visitLimit(job.executionPlan) : 1
  // The actual path is only known after the run. Use a conservative envelope
  // for approval, then reconcile turns with the visited steps below.
  const minimum = branched ? steps[0].minimum : steps.reduce((n, s) => n + s.minimum, 0)
  const maximum = steps.reduce((n, s) => n + s.maximum, 0) * visits
  const checks = qualityReviewersFor(job).length
  // Only work after the fixed input has been accepted belongs to this
  // measurement. Fetching or drafting that input is charged separately.
  const initial = { 最小: minimum + checks, 上限: maximum + checks }
  const revisions = steps.some((_, i) => canReviseStep(job, i)) ? limits.qualityRevisions : 0
  const trialMaximum = initial.上限 + revisions * (limits.turnsPerStep + checks)
  // The same input must be used for every trial. Only production can send
  // an article back to its original author, at most once per revision.
  const extraDrafts = job.presetId === 'blog' && canReviseStep(job, 0) ? revisions : 0
  const total = { 最小: initial.最小, 上限: trialMaximum + extraDrafts }
  return { steps, minimum, maximum, checks, visits, branched, initial, revisions, trialMaximum, total }
}

// For digest computation only. Preserve historical digests for text-only runs.
export function trialOutputs(results: Result['steps']) {
  return results.map(({ stepNumber, output, assets, transcript }) =>
    stepNumber || assets || transcript !== undefined
      ? [
          stepNumber,
          output,
          transcript,
          assets?.map((a) => [
            a.kind,
            a.model,
            a.mime,
            createHash('sha256').update(a.base64).digest('hex'),
          ]),
        ]
      : output,
  )
}

// A hold label is an observed outcome, not proof that the model was wrong.
// Keep counts and indices only in the daily/weekly reports and route hints.
export function decisionStats(result: Result) {
  const path = result.steps.map((s, i) => s.stepNumber ?? i + 1)
  const decisions = result.steps.flatMap((s, i) =>
    result.executionPlan?.steps[path[i] - 1]?.decision ? [{ step: path[i], output: s.output }] : [],
  )
  const routed = result.steps.some((s) => s.stepNumber !== undefined)
  if (!decisions.length && !routed) return
  return {
    実行経路: routed ? path : undefined,
    判定回数: decisions.length,
    要確認の工程番号: decisions.filter((d) => d.output === '要確認').map((d) => d.step),
  }
}

// Shared by launch, daily and weekly trials. Only the independent inspector
// sees the transcript. Neither raw audio nor generated files enter the minutes.
export function trialExecution(job: Assignment, actors: AgentView[], results: Result['steps']) {
  const plan = job.executionPlan
  const path = plan ? checkPath(plan, results) : job.steps.map((_, i) => i)
  if (
    !path.length ||
    path.length !== results.length ||
    path.some((index, i) => {
      const step = results[i]
      return (
        step.role !== job.steps[index].role ||
        !actors.some((actor) => actor.role === step.role && actor.id === step.id)
      )
    })
  )
    throw Error('試行した経路と工程ごとの担当を照合できません。')
  const reading = measuredTrial(job, actors, path)
  const skipped = job.steps.flatMap((_, i) => (path.includes(i) ? [] : [i + 1]))
  const route = hasFlow(plan) ? { 実行経路: path.map((i) => i + 1), 未試行工程: skipped } : undefined
  const decisions = path.flatMap((index, i) => {
    const decision = plan?.steps[index].decision
    return decision
      ? [{ 実行順: i + 1, 工程: index + 1, 判定条件: decision, 選択結果: results[i].output }]
      : []
  })
  const transcripts = results.flatMap((s, i) =>
    s.transcript ? [{ 実行順: i + 1, 工程: path[i] + 1, 文字起こし: s.transcript }] : [],
  )
  const assets = results.flatMap((s, i) =>
    (s.assets ?? []).map(({ kind, model, mime }) => ({
      実行順: i + 1,
      工程: path[i] + 1,
      kind,
      model,
      mime,
    })),
  )
  const tools = path.flatMap((index) => plan?.steps[index].tools?.map((t) => t.model) ?? [])
  const summary = [
    route &&
      '実行経路 ' + route.実行経路.join(' → ') + '。未試行工程 ' + (skipped.join('、') || 'なし') + '。',
    decisions.length > 0 && `判定${decisions.length}回の材料抽出とラベル選択（各1応答）を含む。`,
    tools.length > 0 &&
      '追加モデルは応答回数の集計外。経路上の指定は' +
        tools.join('、') +
        '。生成ファイル' +
        assets.length +
        '件。文字起こし' +
        transcripts.length +
        '件。',
  ]
    .filter(Boolean)
    .join('')
  const inspection = {
    ...route,
    判定工程: decisions.length ? decisions : undefined,
    音声資料: transcripts.length ? transcripts : undefined,
    生成ファイル: assets.length ? assets : undefined,
    実行条件: route || tools.length ? plan?.steps : undefined,
  }
  return { reading, path, route, decisions, summary, inspection }
}

// Use the same meter and role map before and after the trial. The control
// reading is actual connection-design overhead, never a trial or a cost estimate.
export function preflightMeter(job: Assignment, connection: AgentView) {
  const measured = measuredWork([connection])
  const { steps, minimum, maximum, checks, branched, initial, revisions, trialMaximum } =
    responseBudget(job)
  const decisions = steps.filter((s) => s.decision).length
  const range = maximum === minimum ? '' : '〜' + maximum
  const initialRange = initial.上限 === initial.最小 ? '' : '〜' + initial.上限
  if (!measured || connection.role !== '接続設計担当' || !connection.runtime?.sessionId)
    throw new Error('接続設計の実行記録から計測機能を確認できません。')
  return (
    (job.presetId === 'advisory'
      ? '接続改善会議の分析・接続設計・意見収集は入力準備として別掲。試行では同一資料を受領した後の報告作成と検査を測る。'
      : '') +
    (job.presetId === 'blog'
      ? '当番役員による原稿準備は試行外。以下は原稿と根拠の受領後だけの計測。'
      : '') +
    '基盤による試行計測の事前点検済み。今回の設計は' +
    trialPlan(job).size +
    '担当・' +
    job.steps.length +
    '工程。' +
    '試行と共通の計測処理で、直前に完了した接続設計担当の実行記録から応答' +
    measured.turns +
    '回、起動から回収まで' +
    measured.elapsedMs +
    'ミリ秒を取得。これは計測経路の動作確認で、業務の試行実績には含めない。' +
    (branched
      ? '分岐あり。下限は最初の工程、上限は全工程の訪問上限で見積もる。実績は再訪を含め実際に通った工程のみ。'
      : '') +
    (job.executionPlan?.steps.some((s) => s.tools?.length)
      ? '追加モデルの利用は応答回数に含めない。'
      : '') +
    (decisions
      ? `判定${decisions}工程は訪問ごとに2応答（材料の抽出1回、指定モデルの判定1回）を生成工程に含む。`
      : '') +
    `初回の生成工程は計${minimum}${range}応答。本部の品質確認は各1応答で計${checks}応答。合計${initial.最小}${initialRange}応答。` +
    (revisions
      ? `同じ試行内で最終の文章工程を最大${revisions}回修正し、各回の生成は最大${limits.turnsPerStep}応答、再検査は計${checks}応答。修正込みで試行は最大${trialMaximum}応答。`
      : '判定や追加モデルを伴う最終工程の自動修正は行わない。') +
    '試行分析と審議は別集計。現行の保存入力と最新成果を照合できる場合、初回生成・修正・初回検査・再検査の実測と差分を記録する。実行記録が欠けた場合は差分を算出しない。' +
    '試行では当該設計の各生成担当の応答数の合計と、初回生成と各修正の起動から回収までの経過時間を自動取得。担当・応答上限・時刻の欠測や矛盾があれば試行を停止する。検査と審議を除き、結果は独立検査に渡し、決議と一緒に保存する。'
  )
}

export function measuredTrial(job: Assignment, actors: AgentView[], path = job.steps.map((_, i) => i)) {
  const plan = trialPlan(job)
  const { steps, visits } = responseBudget(job)
  const executed = path.map((i) => steps[i])
  const roles = new Set(executed.map((step) => step.role))
  const reading = measuredWork(actors)
  if (
    !reading ||
    actors.length !== roles.size ||
    actors.some((a) => {
      const count = plan.get(a.role)
      const assigned = executed.filter((s) => s.role === a.role)
      return (
        !count ||
        !roles.delete(a.role) ||
        a.turns < assigned.reduce((n, s) => n + s.minimum, 0) ||
        a.turns > assigned.reduce((n, s) => n + s.maximum, 0) ||
        a.limit !== count * visits * limits.turnsPerStep
      )
    })
  )
    throw new Error('試行担当の計測記録に不足または矛盾があります。')
  return reading
}

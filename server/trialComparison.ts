import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { AgentView } from './agentTypes.ts'
import { designDigest, qualityReviewersFor, seats } from './boardPolicy.ts'
import { limits } from './limits.ts'
import { hashFields } from './recurring.ts'
import type { Assignment, PortfolioInput, Result, Session } from './schema.ts'
import { measuredGeneration, measuredWork, trialExecution } from './trialMeasurement.ts'

type Baseline = { proof: string; result?: Result; current?: Assignment }

// input.digest identifies the *current design*. It is not a digest of the
// material and need not match the proposed design approved for this trial.
export function verifiedBaseline(
  job: Assignment,
  state: Session,
  input: PortfolioInput,
  result?: Result,
): Baseline {
  const current = state.assignments.find((j) => j.id === job.id)
  if (!result)
    return { proof: current?.approved ? '現行版の同一入力の成果がない。' : '新規試行。現行版なし。' }
  if (
    !current?.approved ||
    current.supersededBy?.length ||
    current.presetId !== job.presetId ||
    current.model !== result.model ||
    !isDeepStrictEqual(current.sources, job.sources) ||
    !isDeepStrictEqual(current.results[0], result) ||
    !result.steps.length ||
    result.at !== input.at ||
    !Number.isFinite(Date.parse(input.at)) ||
    designDigest(current) !== input.digest ||
    !isDeepStrictEqual(state.portfolioInputs?.[job.id], input)
  )
    return { proof: '現行設計・最新成果と保存した入力の対応を確認できない。' }
  if (result.knowledgeSources?.length)
    return { proof: '現行版で併用したFoundry IQの資料が試行入力に含まれない。' }
  const { text, audio, references } = input
  const proof = ['現行設計、最新成果の保存時刻、保存した本文、音声の有無と内容、参照資料の順序と内容']
  const fingerprint = hashFields(
    text,
    audio,
    references.map((r) => [r.source, r.text]),
  )
  if (result.inputDigest !== undefined || result.scheduledFor) {
    if (result.inputDigest !== fingerprint) return { proof: '定期実行の入力照合番号と一致しない。' }
    proof.push('定期実行の入力照合番号')
  }
  // Catalog and price digests additionally bind an official source outside
  // the trial snapshot. Do not reconstruct them from the visible text alone.
  if (current.presetId && current.presetId !== 'catalog' && current.presetId !== 'prices') {
    const refs = references.map(({ source, text }) => ({ source, text }))
    if (result.reviewDigest !== hashFields(text, refs, result.steps.at(-1)!.output))
      return { proof: '現行版で検査した資料と確定本文の照合番号を確認できない。' }
    proof.push('現行版の資料と確定本文の検査番号')
  }
  return {
    current,
    result,
    proof: '同一入力を確認。' + proof.join('、') + 'を照合済み。共通の入力照合番号 ' + fingerprint + '。',
  }
}

type Run = Pick<Result, 'steps' | 'agents' | 'quality' | 'qualityHistory'>

function completeSessions(views: AgentView[]) {
  const sessions = new Set(views.map((v) => v.runtime?.sessionId))
  return (
    sessions.size === views.length &&
    views.every((v) => v.id && v.employeeId && v.runtime?.sessionId) &&
    measuredWork(views)
  )
}

// Results retain the corrected last step, but the original team's sessions.
// Check the original route with the original assignee, then bind the saved
// final step to the last correction and the checks for that exact edition.
export function measuredRun(job: Assignment, run: Run) {
  const { agents: team, qualityHistory: history, steps, quality } = run
  const last = steps.at(-1)
  if (!team?.length || !last || !history?.rounds.length || history.initialAuthor) return
  const { revisions, rounds, stop } = history
  const original = team.find((v) => v.role === last.role)
  const unchecked = stop === 'unchanged'
  const checked = unchecked ? rounds.slice(0, -1) : rounds
  const final = checked.at(-1)
  const checks = checked.flatMap((r) => r.checks)
  const expected = qualityReviewersFor(job)
  if (
    !original ||
    !final ||
    revisions.length > limits.qualityRevisions ||
    revisions.length + 1 !== rounds.length ||
    revisions.some(
      (v) =>
        v.role !== last.role ||
        v.employeeId !== original.employeeId ||
        v.turns > limits.turnsPerStep ||
        v.limit !== original.limit,
    ) ||
    last.id !== (revisions[checked.length - 2] ?? original).id ||
    (unchecked && rounds.at(-1)!.checks.length) ||
    final.digest !== createHash('sha256').update(last.output).digest('hex') ||
    !isDeepStrictEqual(final.checks, quality) ||
    (stop === 'passed' && final.checks.some((c) => c.status !== 'pass')) ||
    checked.slice(0, -1).some((r) => r.checks.every((c) => c.status === 'pass')) ||
    checked.some(
      (r) =>
        r.checks.length !== expected.length ||
        r.checks.some(
          (c, i) => c.role !== expected[i].職務 || c.agent.role !== c.role || c.agent.turns !== 1,
        ),
    ) ||
    !completeSessions([...team, ...revisions, ...checks.map((c) => c.agent)])
  )
    return
  const path = [...steps.slice(0, -1), { ...last, id: original.id }]
  const initial = trialExecution(job, team, path).reading
  const generation = measuredGeneration(initial, history)
  if (!generation) return
  const counts = {
    初回生成: initial.turns,
    修正: generation.turns - initial.turns,
    業務計: generation.turns,
    初回検査: checked[0].checks.length,
    再検査: checks.length - checked[0].checks.length,
    検査計: checks.length,
    合計: generation.turns + checks.length,
  }
  return { counts, generation, revisions: revisions.length }
}

type Measurement = NonNullable<ReturnType<typeof measuredRun>>
function previousRun({ current, result }: Baseline) {
  if (!current || !result || result.qualityHistory?.stop !== 'passed') return
  try {
    return measuredRun(current, result)
  } catch {
    // A partial historical log cannot supply a zero or a trial measurement.
    return
  }
}

function preparation(job: Assignment, result?: Result) {
  if (job.presetId !== 'advisory' && job.presetId !== 'blog') return ''
  const meeting = job.presetId === 'advisory'
  const label = meeting ? '接続改善会議（分析・接続設計・各席の意見）' : '原稿執筆'
  if (!result) return label + 'は資料準備で、今回の比較では未測定。'
  const views = meeting
    ? result.advisory?.agents
    : result.blogAuthor && [result.qualityHistory?.initialAuthor ?? result.blogAuthor.agent]
  const roles = meeting ? ['分析担当', '接続設計担当', ...seats] : [result.blogAuthor?.role]
  const reading =
    views &&
    isDeepStrictEqual(
      views.map((v) => v.role),
      roles,
    ) &&
    completeSessions(views)
  return (
    '現行の資料準備の' +
    label +
    'は' +
    (reading ? reading.turns + '応答' : '未測定') +
    '。試行は保存資料を再利用。準備分を削減とは数えない。'
  )
}

function describe(label: string, counts: Measurement['counts']) {
  return (
    label +
    '　' +
    Object.entries(counts)
      .map(([key, value]) => key + value)
      .join('、') +
    '応答。'
  )
}

export function responseComparison(job: Assignment, baseline: Baseline, trial: Measurement) {
  const previous = previousRun(baseline)
  const difference = previous && { ...trial.counts }
  if (difference && previous)
    for (const key of Object.keys(difference) as (keyof typeof difference)[])
      difference[key] -= previous.counts[key]
  const scope =
    '固定した入力1件の受領後を対象とする。完了したセッションの応答を工程・修正履歴・各版の検査記録と照合。' +
    '業務計は初回生成と修正、検査計は初回検査と再検査、合計は両者の和。' +
    '入力準備、追加モデル、試行前の審議、試行分析、再審議は比較対象外。'
  const prep = preparation(job, baseline.result)
  const summary =
    [
      baseline.proof,
      scope,
      prep,
      previous && describe('現行', previous.counts),
      describe('試行', trial.counts),
      difference
        ? describe('差分（試行−現行）', difference)
        : baseline.result
          ? '現行版の実行・修正・検査記録に不足または矛盾があり、応答回数差は未測定。'
          : '同一入力での比較不可。比較必須なら未確認とする。',
    ]
      .filter(Boolean)
      .join('\n') + '\n'
  return {
    previous,
    summary,
    record: {
      照合: baseline.proof,
      範囲: scope,
      準備: prep || undefined,
      現行: previous?.counts,
      試行: trial.counts,
      試行と現行の差: difference,
    },
  }
}

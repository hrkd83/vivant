import { authorized, designDigest, qualityPassed } from './boardPolicy.ts'
import { businessDay } from './businessDay.ts'
import { assignmentDefaultModel } from './executionRouting.ts'
import { currentCatalog, planModels, retirement } from './modelRegistry.ts'
import type { Assignment, CostGroup, Session } from './schema.ts'
import { measuredGeneration, measuredWork } from './trialMeasurement.ts'

// Names help the reader, but the local row number is the reference even when
// a gateway removes a name. Never substitute the original request for a title.
export const meetingLabel = (name: string) => name.replace(/https?:\/\/[^\s]*/giu, '（URL省略）')

export const meetingScope = {
  実績: '完了と失敗は累計。品質保留は失敗に含み、失敗の原因や実行の成否を件数だけから推定しない。',
  費用: '計測開始からの業務別概算。算出分は未算出分を含まない。全件算出した業務の間だけ累計額を比較。',
  時間: '直近の完了回の業務担当のみ。初回と各修正の起動から回収までを合計し、検査の時間は除外。経過時間は実測できた業務の間で比較。人の工数や削減効果は未測定。',
  照合: '番号は今回の資料内のみ。名称や数値が伏字でも区分と順位で裏付けられる範囲を使い、未測定や未算出をゼロにしない。順位は大きい順で同値は同順位。',
}

function catalogDay(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return
  const time = Date.parse(value)
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value) return time
}

// A migration notice also covers expired models and unavailable services.
// Check the full model set separately, without exporting plans, bindings or IDs.
export function dailyRetirements(jobs: Assignment[], setup: Session['setup'], at: number) {
  const deadline = at + 30 * 24 * 60 * 60 * 1000
  const day = (time: number) => new Date(time).toISOString().slice(0, 10)
  const catalog = catalogDay(currentCatalog().asOf)
  const upcoming: number[] = []
  const expired: number[] = []
  const unknown: number[] = []
  const status = (due: number, missing: boolean) => (due ? '対象あり' : missing ? '未確認' : '対象なし')
  const rows = jobs.map((job, index) => {
    const models = planModels(job.executionPlan, assignmentDefaultModel(job, setup))
    let due = 0,
      past = 0,
      later = 0,
      missing = 0
    for (const id of models) {
      const time = catalogDay(retirement(id))
      if (time === undefined) missing++
      else if (time <= at) past++
      else if (time <= deadline) due++
      else later++
    }
    const incomplete = missing > 0 || !models.length
    if (due) upcoming.push(index + 1)
    if (past) expired.push(index + 1)
    if (incomplete) unknown.push(index + 1)
    return {
      '30日以内の廃止予定': status(due, incomplete),
      利用モデル: models.length ? '特定済み' : '未特定',
      特定数: models.length,
      期間内: due,
      到来済み: past,
      期間後: later,
      廃止日未確認: missing,
    }
  })
  return {
    rows,
    summary: {
      点検日UTC: day(at),
      期限日UTC: day(deadline),
      モデル台帳取得日UTC: catalog === undefined ? '未確認' : day(catalog),
      対象: '各業務の現行計画にある選定・実行・判定・補助・品質検査のモデルを業務内で重複なく集計。個別計画のない業務は共通の実行モデルを確認。審議用モデルは範囲外。',
      判定基準:
        'モデル台帳で利用モデルに適用できる廃止日をUTCの午前0時として照合。点検時点より後から30日後の同時刻までを期間内とし、到来済みは別に集計。',
      注意: '移行候補は新規選定を避ける対象で、到来済みやサービス提供状況によるものも含む。候補が空でも利用モデルや廃止日が不明なら未確認。対象ありと未確認は併存する。',
      '30日以内の廃止予定': rows.length ? status(upcoming.length, unknown.length > 0) : '点検業務なし',
      期間内の業務番号: upcoming,
      到来済みの業務番号: expired,
      未確認を含む業務番号: unknown,
    },
  }
}

function measuredCost(total?: CostGroup) {
  if (!total || (total.calls === 0 && total.unpriced === 0 && total.yen === 0)) return { 区分: '未計測' }
  const { calls, unpriced, yen } = total
  if (
    !Number.isSafeInteger(calls) ||
    calls < 1 ||
    !Number.isSafeInteger(unpriced) ||
    unpriced < 0 ||
    unpriced > calls ||
    !Number.isFinite(yen) ||
    yen < 0
  )
    return { 区分: '記録要確認' }
  // A call can have a known token charge but an unknown web search bill.
  const unavailable = unpriced === calls && yen === 0
  return {
    区分: unavailable ? '算出不可' : unpriced ? '一部未算出' : '全件算出',
    計測件数: calls,
    未算出件数: unpriced,
    算出分の概算円: unavailable ? undefined : yen,
  }
}

function comparison(values: (number | undefined)[]) {
  const sorted = values.filter((value) => value !== undefined).sort((a, b) => b - a)
  const ranks = new Map<number, number>()
  sorted.forEach((value, index) => {
    if (!ranks.has(value)) ranks.set(value, index + 1)
  })
  return (index: number) => {
    const value = values[index]
    if (value === undefined || sorted.length < 2) return
    return { 順位: ranks.get(value), 比較対象数: sorted.length }
  }
}

export function meetingFacts(jobs: Assignment[], costs: CostGroup[]) {
  const amounts = new Map(costs.map((c) => [c.key, c]))
  const totals = jobs.map((j) => measuredCost(amounts.get(j.id)))
  const times = jobs.map(({ results: [latest] }) =>
    measuredGeneration(measuredWork(latest?.agents ?? []), latest?.qualityHistory),
  )
  const costRank = comparison(totals.map((c) => (c.区分 === '全件算出' ? c.算出分の概算円 : undefined)))
  const timeRank = comparison(times.map((t) => t?.elapsedMs))
  return jobs.map((job, i) => {
    const time = times[i]
    const held = job.lastQualityHold
    return {
      番号: i + 1,
      業務名: meetingLabel(job.title || '名称未設定'),
      完了: job.results.length,
      失敗: job.failedRuns ?? 0,
      実績区分: job.results.length
        ? '完了あり'
        : job.failedRuns || held
          ? '完了なし・失敗あり'
          : '実績なし',
      品質保留: !held
        ? '記録なし'
        : held.quality.some((c) => c.status === 'insufficient')
          ? '根拠不足'
          : held.quality.some((c) => c.status === 'revise')
            ? '要修正'
            : '保留理由未確認',
      費用: { ...totals[i], 累計額比較: costRank(i) },
      直近完了の業務担当計測: time
        ? { 区分: '計測済み', 応答回数: time.turns, 経過ミリ秒: time.elapsedMs, 経過時間比較: timeRank(i) }
        : { 区分: '未計測' },
    }
  })
}

export function attemptedToday(job: Assignment, now: number) {
  return [job.presetAttemptAt, job.results[0]?.at, job.lastQualityHold?.at].some(
    (at) => at && businessDay(Date.parse(at)) >= businessDay(now),
  )
}

export function meetingReport(
  state: Session,
  kind: 'daily' | 'weekly',
  now = Date.now(),
): string | undefined {
  const job = state.assignments.find((item) => item.presetId === kind)
  const result = job?.results[0]
  if (
    !job ||
    !result ||
    !job.factCheck?.required ||
    !state.narrative ||
    !authorized(job) ||
    (job.board ?? job.presetApproval)?.charter !== state.narrative.version
  )
    return
  const at = Date.parse(result.at)
  const input = state.portfolioInputs?.[job.id]
  if (
    businessDay(at) !== businessDay(now) ||
    (input && (input.at !== result.at || input.digest !== designDigest(job))) ||
    (job.board?.stage === 'post' && Date.parse(job.board.at) > at) ||
    (job.presetAttemptAt && !(Date.parse(job.presetAttemptAt) <= at)) ||
    (job.lastQualityHold && !(Date.parse(job.lastQualityHold.at) < at)) ||
    result.model !== job.model ||
    !result.quality?.length ||
    !result.quality.every((c) => c?.agent)
  )
    return
  // A normal run stores the reviewing agents on their checks, independently
  // of the production workers. Recheck them with the same policy as a trial.
  if (
    !qualityPassed(
      {
        quality: result.quality,
        agents: result.quality.map((c) => c.agent),
        executionPlan: result.executionPlan,
        factCheck: result.factCheck,
      },
      [job],
    )
  )
    return
  return result.steps.at(-1)?.output.trim() || undefined
}

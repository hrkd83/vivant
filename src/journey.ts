import type { Assignment, Dashboard, BoardDecision, BoardMinute } from '../server/schema.ts'
import { boardApproved, needsHuman, reviewing } from './overview.ts'
import { pendingInterruption, scheduleLabel, scheduleStates } from './scheduleInfo.ts'

export const tabs = {
  chat: '会話',
  design: '業務設計',
  sandbox: 'サンドボックス',
  board: '経営ボード',
  human: '人間承認',
  run: '実行・成果物',
} as const
export type Tab = keyof typeof tabs
export type WorkTab = Exclude<Tab, 'chat'>

export const phaseNames = {
  connection: '接続先を確認中',
  redesign: '指摘をもとに再設計中',
  analysis: '分析担当が審議資料を整理中',
  voting: '役員が並列で審議中',
  trial: 'サンドボックスで試行中',
  inspection: '分析担当が試行結果を評価中',
} as const
export const stageNames = { pre: '試行前審議', post: '試行後審議', monitor: '日次点検' } as const
export function nextStep(
  job: Assignment,
  data: Dashboard,
): { tab: WorkTab; label: string; live?: boolean } {
  const active = data.state.active
  if (pendingInterruption(job)) return { tab: 'run', label: '中断した外部処理の結果を照合してください' }
  if (active?.action === 'modelRenewal' && active.target === job.id)
    return { tab: 'board', label: 'モデルの切替を審議中', live: true }
  if (reviewing(job, active) && active) {
    const current = active.review
    return {
      tab: 'board',
      live: true,
      label: current
        ? stageNames[current.stage] +
          '　' +
          phaseNames[current.phase] +
          (current.phase === 'voting' ? '　' + current.votes.length + '/5' : '')
        : active.action === 'trial'
          ? '試行の準備中'
          : '審議の準備中',
    }
  }
  if (job.boardQueue && data.state.narrative)
    return job.boardQueue === 'start'
      ? { tab: 'run', label: '初回実行の準備中' }
      : { tab: 'board', label: '審議を受け付けました', live: true }
  if (needsHuman(job)) {
    const stage = job.lastReview?.stage
    return {
      tab: 'human',
      label: stage
        ? stageNames[stage] + 'で保留になりました。指摘を確認し、次の対応を選んでください'
        : '保留の指摘を確認し、次の対応を選んでください',
    }
  }
  if (job.candidate)
    return {
      tab: 'sandbox',
      label: job.presetId
        ? '試行前に全員が承認しました。自動で用意した資料で試行できます'
        : '試行前に全員が承認しました。試行用の資料を渡してください',
    }
  if (job.reviewError || job.boardError)
    return { tab: 'board', label: '審議が中断しました。内容を確認してください' }
  if (boardApproved(job))
    return {
      tab: 'run',
      label:
        active?.target === job.id && active.action === 'run'
          ? '業務を実行中'
          : job.schedule
            ? scheduleStates[job.schedule.status] + '　' + scheduleLabel(job.schedule)
            : job.results.length
              ? '運用中　成果物 ' + job.results.length + '件'
              : job.presetId
                ? '承認済みです。定例の実行予定を確認できます'
                : '運用を承認しました。通常実行の資料を渡してください',
    }
  if (!data.state.narrative) return { tab: 'board', label: '作戦室で企業の原則を登録してください' }
  if (job.presetId)
    return {
      tab: 'board',
      label:
        job.lastReview?.human || job.boardHistory?.length
          ? '定例業務は停止中です。経営ボードで再審議を依頼できます'
          : job.interruptedReview
            ? '前回の審議は中断しました。経営ボードで記録を確認してください'
            : '初期登録済みです。開始審議を依頼し、隔離試行の前後で役員5人が承認すると自動実行が始まります',
    }
  if (job.lastReview?.human)
    return {
      tab: 'design',
      label: job.lastReview.human.accept
        ? '設計を修正してから再申請できます'
        : '見送り済み。設計から見直せます',
    }
  return { tab: 'design', label: '業務設計を確認して、試行前審議を依頼してください' }
}

// Link evidence by job and decision ID. Later redesigns or a human record
// must never hide or duplicate a trial from an earlier round.
export function jobRounds(job: Assignment, minutes: BoardMinute[]) {
  const found = new Map<string, BoardDecision>()
  for (const m of minutes) {
    if (m.target !== job.id || m.portfolio) continue
    for (const round of m.rounds) if (!found.has(round.id) || round.human) found.set(round.id, round)
  }
  for (const r of [...(job.boardHistory ?? []), job.board, job.lastReview, job.candidate?.decision])
    if (r && (!found.has(r.id) || r.human)) found.set(r.id, r)
  return [...found.values()].sort((a, b) => b.at.localeCompare(a.at))
}

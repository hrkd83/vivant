import { headquartersName } from '../server/headquarters'
import { limits } from '../server/limits.ts'
import type { QualityHistory, TrialReport } from '../server/schema'
import './QualityHistory.css'

export const revisionNotice =
  '品質確認で指摘を受けた場合、手元の資料で修正できる範囲で最大' +
  limits.qualityRevisions +
  '回、修正と再検査を行います。その分のモデル利用料が追加でかかります。'

export const qualityLabels = { pass: '合格', revise: '要修正', insufficient: '根拠不足' }

const outcome: Record<QualityHistory['stop'], string> = {
  passed: '品質確認に合格',
  limit: '修正回数の上限に到達',
  unchanged: '以前の版と同じ内容のため停止',
  repeated: '同じ指摘を再び受けたため停止',
  input: '追加資料や人の判断が必要',
  unavailable: '自動で修正できないため停止',
  budget: '予算の上限に達したか料金を確認できず停止',
  interrupted: '処理を中断',
}

export function QualityTrace({ history, title }: { history?: QualityHistory; title?: string }) {
  if (!history?.rounds.length || (history.stop === 'passed' && history.rounds.length === 1)) return null
  const { rounds, stop } = history
  return (
    <details className="quality-trace">
      <summary>
        {title && <b>{title}　</b>}
        品質確認の履歴　修正{rounds.length - 1}回　<span data-ok={stop === 'passed'}>{outcome[stop]}</span>
      </summary>
      <ol>
        {rounds.map(({ change, checks }, index) => (
          <li key={index}>
            <div className="row wrap">
              <b>{index ? '修正' + index + '回目' : '初回の品質確認'}</b>
              {change && (
                <small>
                  {change.role}　変更範囲 {change.removed}行 → {change.added}行
                </small>
              )}
            </div>
            {change && <p>{change.summary}</p>}
            {checks.map(({ role, status, reason, agent }) => (
              <p key={role}>
                <b>{agent.name ?? headquartersName(role)}</b>{' '}
                <span data-ok={status === 'pass'}>{qualityLabels[status]}</span>
                <br />
                {reason}
              </p>
            ))}
            {!checks.length && (
              <p>
                {stop === 'unchanged' ? '再検査は行っていません。' : '再検査の結果は確定していません。'}
              </p>
            )}
          </li>
        ))}
      </ol>
    </details>
  )
}

export function TrialQuality({
  trial,
  plans,
}: {
  trial: TrialReport
  plans?: { id: string; title: string }[]
}) {
  return (
    <>
      <QualityTrace history={trial.qualityHistory} />
      {trial.portfolioChecks?.map(({ id, qualityHistory }, i) => (
        <QualityTrace
          key={id}
          history={qualityHistory}
          title={plans?.find((p) => p.id === id)?.title ?? '対象業務 ' + (i + 1)}
        />
      ))}
    </>
  )
}

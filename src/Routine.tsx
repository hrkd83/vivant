import { CalendarClock, ChevronRight } from 'lucide-react'
import type { Assignment, Dashboard, PresetId, PresetJob } from '../server/schema'
import { boardApproved } from './overview'
import { nextStep, tabs } from './journey'
import { ScheduleSummary } from './WorkSchedule'
import './Routine.css'

const date = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Tokyo',
})
const states = {
  scheduled: '実施予定',
  waiting: '待機中',
  running: '実行中',
  done: '完了',
  error: '失敗',
}

function Time({ at, fallback }: { at?: string; fallback: string }) {
  if (!at || !Number.isFinite(Date.parse(at))) return <>{fallback}</>
  return <time dateTime={at}>{date.format(new Date(at))}</time>
}

function Reports({ id, data }: { id: PresetId; data: Dashboard }) {
  if (id === 'advisory') {
    const report = data.state.assignments.find((j) => j.presetId === id && j.results.length)
    return report ? (
      <a href={'#job/' + report.id}>
        提案資料を読む <ChevronRight />
      </a>
    ) : null
  }
  if (id === 'blog')
    return (
      <a href="#blog">
        経営ブログを読む <ChevronRight />
      </a>
    )
  if (id === 'prices')
    return (
      <a href="#connections">
        モデル別の単価 <ChevronRight />
      </a>
    )
  if (id === 'catalog')
    return (
      <a href="#connections/catalog">
        モデルカタログ <ChevronRight />
      </a>
    )
  const minute = data.boardKnowledge?.minutes.find((m) =>
    id === 'weekly' ? !!m.portfolio : m.kind === 'regular' && !m.portfolio,
  )
  return minute ? (
    <a href={'#home/board/' + minute.seq}>
      {id === 'weekly' ? '週次' : '日次'}の議事録 #{minute.seq}
      <ChevronRight />
    </a>
  ) : (
    <a href="#home/board">
      経営ボード <ChevronRight />
    </a>
  )
}

function Schedule({ task, approved }: { task?: PresetJob; approved: boolean }) {
  return (
    <div className="routine-schedule">
      <span>
        前回完了 <Time at={task?.lastAt} fallback={task ? 'なし' : '未確認'} />
      </span>
      <span>
        次回 {approved ? <Time at={task?.nextAt} fallback={task ? '未定' : '未確認'} /> : '承認後に決定'}
      </span>
    </div>
  )
}

export function Routine({
  job,
  data,
  href,
  compact,
}: {
  job: Assignment
  data: Dashboard
  href?: string
  compact?: boolean
}) {
  if (!job.presetId) return href ? <ScheduleSummary job={job} href={href} compact={compact} /> : null
  const task = data.presets?.find((item) => item.id === job.presetId)
  const approved = boardApproved(job)
  const step = nextStep(job, data)
  const action =
    href &&
    (!data.state.narrative
      ? { url: '#principles', label: '企業の原則を登録' }
      : approved && (!data.organization?.model || !data.boardRoute)
        ? { url: '#connections', label: 'AIモデルを選ぶ' }
        : { url: href + '/manage', label: tabs[step.tab] + 'を開く' })
  const status = approved && task ? task.status : undefined
  return (
    <section className={compact ? 'routine-summary' : 'surface routine-card'} data-status={status}>
      <div className="routine-line">
        <span className="routine-badge">
          <CalendarClock />
          {job.presetApproval && approved && !job.board ? '標準承認済み · ' : ''}定例
          {task && ' · ' + task.frequency}
        </span>
        {status && <span className="routine-status">{states[status]}</span>}
        <Schedule task={task} approved={approved} />
        {compact && action && (
          <a href={action.url}>
            {action.label}
            <ChevronRight />
          </a>
        )}
      </div>
      {(!compact || status === 'error') && (
        <>
          {!compact && <p>{task?.description || job.brief}</p>}
          {!approved && <strong>{step.label}</strong>}
          {approved && job.improvementFollowUp && (
            <small>現行版を継続。改善案は次の品質確認済み実績で再点検します。</small>
          )}
          {(approved || task?.lastAt) && <small>{task?.summary || '実施結果は未確認です。'}</small>}
          {!compact && (
            <footer>
              {action && (
                <a href={action.url}>
                  {action.label}
                  <ChevronRight />
                </a>
              )}
              <Reports id={job.presetId} data={data} />
              <small>日本時間</small>
            </footer>
          )}
        </>
      )}
    </section>
  )
}

// Old servers publish schedules separately and have no associated job or thread.
export function LegacySchedules({ data }: { data: Dashboard }) {
  if (!data.presets?.length || data.state.assignments.some((j) => j.presetId)) return null
  return (
    <section className="surface stack">
      <h2>
        <CalendarClock />
        VIVANTの定例業務
      </h2>
      {data.presets.map((task) => (
        <article className="routine-card" key={task.id} data-status={task.status}>
          <div className="routine-line">
            <b>
              {task.title} · {task.frequency}
            </b>
            <span className="routine-status">{states[task.status]}</span>
            <Schedule task={task} approved />
          </div>
          <p>{task.description}</p>
          <small>{task.summary}</small>
          <footer>
            <Reports id={task.id} data={data} />
            <small>日本時間</small>
          </footer>
        </article>
      ))}
    </section>
  )
}

const material = {
  advisory: '現行業務の実績、接続候補と5人の役員の意見',
  prices: 'Azureの公開単価の検証結果と前回との差分',
  catalog: 'Microsoftの公式モデル情報・廃止予定と前回との差分',
  daily: '日次点検用の稼働実績と品質の記録',
  weekly: '週次の比較対象となる業務の工程・担当・実績',
  blog: '経営ボードの当番が書いた原稿と、組織の活動や審議の匿名集計',
}
export function RoutineInput({ id }: { id: PresetId }) {
  return (
    <p>
      VIVANTが{material[id]}を自動で用意します。
      {id === 'prices' &&
        '金額・適用日・課金IDはVIVANTが照合します。AIは検証結果を基に所見をまとめ、明細は反映後にここで確認できます。'}
      {id === 'catalog' && 'モデルの版と廃止日はVIVANTが照合し、AIが変更点と注意事項をまとめます。'}
      {id === 'advisory'
        ? '経営向けの要約と実装担当者向けの準備手順を一つのHTMLにまとめます。接続先や権限は変更しません。'
        : id === 'blog'
          ? '隔離試行では掲載しません。通常実行で編集後にAIシオリとAIリツの確認を通過した記事だけ、VIVANT内の経営ブログに1日1本まで掲載します。'
          : id === 'daily' || id === 'weekly'
            ? '通常実行で議題が品質確認に合格すると、開催条件を満たした業務の審議に進みます。'
            : '通常実行で品質確認に合格した場合だけ、公式情報を台帳に反映します。'}
    </p>
  )
}

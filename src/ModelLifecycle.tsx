import { ArrowDown, ArrowRight, CalendarClock, ChevronRight, CircleAlert, History } from 'lucide-react'
import type { Dashboard, ModelNotice, ModelReview, ModelRole, ModelVote } from '../server/schema'
import { headquartersName } from '../server/headquarters'
import { StaffLabel } from './StaffLabel'
import './ModelLifecycle.css'

const roles: Record<ModelRole, string> = {
  text: 'ハヤトのテキスト会話',
  voice: 'ハヤトの音声会話',
  board: '経営ボードの審議',
  astra: '専門検討',
  decision: 'モデル選定・分類',
  execution: '定例業務の実行',
}
const reviewStatus = { applied: '切替済み', rejected: '見送り', failed: '切替未完了' }
const noticeStatus = { pending: '日次点検の対象', prepare: '準備が必要', failed: '切替未完了' }

function remaining(n: ModelNotice) {
  if (n.remaining < 0) return '廃止済み'
  return n.remaining === 0 ? '本日廃止' : '廃止まであと' + n.remaining + '日'
}
function byDeadline(a: ModelNotice, b: ModelNotice) {
  return Number(a.status === 'pending') - Number(b.status === 'pending') || a.remaining - b.remaining
}
function modelName(data: Dashboard, id: string) {
  return data.modelPlugins?.find((p) => p.id === id)?.name ?? id
}

export function ModelAlert({ data }: { data: Dashboard }) {
  const issues = data.modelLifecycle?.notices.filter((n) => n.status !== 'pending').sort(byDeadline)
  if (!issues?.length) return null
  const first = issues[0]
  return (
    <a className="model-alert" href="#connections">
      <CircleAlert aria-hidden />
      <strong>モデルの廃止対応　{issues.length}件</strong>
      <span>
        {modelName(data, first.model)}　{remaining(first)}
      </span>
      <span className="model-alert-link">
        準備するものを確認
        <ChevronRight aria-hidden />
      </span>
    </a>
  )
}

function Votes({ title, votes }: { title: string; votes?: ModelVote[] }) {
  if (!votes?.length) return null
  return (
    <details>
      <summary>
        {title}　{votes.filter((v) => v.approve).length} / {votes.length} 名が承認
      </summary>
      <dl>
        {votes.map((v) => (
          <div key={v.employeeId}>
            <dt>
              <StaffLabel role={v.seat} name={headquartersName(v.seat)} />　{v.approve ? '承認' : '保留'}
            </dt>
            <dd>{v.reason}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function Review({ data, item }: { data: Dashboard; item: ModelReview }) {
  return (
    <details className="model-review">
      <summary>
        <span data-stage={item.status}>{reviewStatus[item.status]}</span>
        {roles[item.role]}
        <time dateTime={item.at}>
          {new Date(item.at).toLocaleString('ja-JP', {
            timeZone: 'Asia/Tokyo',
            dateStyle: 'medium',
            timeStyle: 'short',
          })}{' '}
          JST
        </time>
        <span className="model-pair">
          {modelName(data, item.from)}
          <ArrowRight aria-label="切替候補" />
          {modelName(data, item.to)}
        </span>
      </summary>
      <p>{item.detail}</p>
      <Votes title="試行前の審議" votes={item.before} />
      {item.trial && !item.detail.includes(item.trial) && <p>試行結果　{item.trial}</p>}
      <Votes title="試行後の審議" votes={item.after} />
    </details>
  )
}

export function ModelLifecycle({ data, showCandidates }: { data: Dashboard; showCandidates: () => void }) {
  const { notices = [], reviews = [] } = data.modelLifecycle ?? {}
  if (!notices.length && !reviews.length) return null
  const prepare = notices.some((n) => n.status !== 'pending')
  return (
    <section className="surface model-lifecycle" aria-label="モデルの廃止対応">
      {!!notices.length && (
        <>
          <div className="row wrap">
            <h2>
              <CalendarClock aria-hidden />
              モデルの廃止対応 <span className="number">{notices.length}</span>
            </h2>
            {prepare && (
              <button
                type="button"
                className="link"
                aria-controls="foundry-candidates"
                onClick={showCandidates}
              >
                追加候補を見る <ArrowDown aria-hidden />
              </button>
            )}
          </div>
          {notices.toSorted(byDeadline).map((n) => (
            <article className="model-notice" key={n.model + n.uses.join('/')}>
              <div>
                <h3>{modelName(data, n.model)}</h3>
                <time dateTime={n.retirement}>
                  {n.retirement}　{remaining(n)}
                </time>
              </div>
              <div>
                <span data-stage={n.status}>
                  {n.status === 'prepare' && !n.candidates.length
                    ? '代替モデルが必要'
                    : noticeStatus[n.status]}
                </span>
                <span>利用先　{n.uses.join('、')}</span>
                {!!n.candidates.length && (
                  <small>許可済みの候補　{n.candidates.map((id) => modelName(data, id)).join('、')}</small>
                )}
                {n.preparation && <p>{n.preparation}</p>}
              </div>
            </article>
          ))}
        </>
      )}
      {!!reviews.length && (
        <details className="model-review-log">
          <summary>
            <History aria-hidden /> 共通モデルの切替履歴　{reviews.length}件
          </summary>
          {reviews
            .toSorted((a, b) => b.at.localeCompare(a.at))
            .map((item) => (
              <Review key={[item.at, item.role, item.from, item.to].join('/')} data={data} item={item} />
            ))}
        </details>
      )}
    </section>
  )
}

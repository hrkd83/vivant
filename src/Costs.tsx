import { useRef, useState } from 'react'
import { ChevronRight, Coins, X } from 'lucide-react'
import {
  jobTitle,
  type Assignment,
  type CostGroup,
  type CostSummary,
  type CostTotal,
  type Dashboard,
  type Result,
} from '../server/schema'
import { toolName } from './ExecutionModels'
import './Costs.css'

const time = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  dateStyle: 'medium',
  timeStyle: 'short',
})
const count = (value: number) => value.toLocaleString('ja-JP', { maximumFractionDigits: 2 })
function yen(value: number) {
  if (value > 0 && value < 0.000001) return '0.000001円未満'
  return value.toLocaleString('ja-JP', { maximumFractionDigits: value < 1 ? 6 : 2 }) + '円'
}
const tabs = ['業務別', '用途別', 'モデル別', '直近の履歴'] as const
type Tab = (typeof tabs)[number]
type Recent = CostSummary['recent'][number]

// Costs are partial when no price is known for some requests. Never represent
// an old or unpriced operation as a free one.
function money(total?: CostTotal) {
  if (!total || (!total.calls && !total.unpriced)) return '記録なし'
  if (total.yen === 0 && total.unpriced) return '算出不可'
  return yen(total.yen)
}

function CostStatus({ total, detailed = false }: { total?: CostTotal; detailed?: boolean }) {
  if (!total) return null
  const {
    initialEstimate,
    unsupported = 0,
    awaitingRates = 0,
    missingDocumentPages = 0,
    missingLanguageRecords = 0,
    unpriced,
  } = total
  if (!unpriced && !initialEstimate?.calls) return null
  // Initial estimates are already in the displayed amount. The other
  // statuses partition the unpriced count.
  const remaining = unpriced - unsupported - awaitingRates - missingDocumentPages - missingLanguageRecords
  return (
    <span className="cost-status">
      {!!initialEstimate?.calls && (
        <span className="cost-estimate">
          {detailed && 'うち'}初回単価で推定 {count(initialEstimate.calls)}件
          {detailed && '（' + yen(initialEstimate.yen) + '）'}
        </span>
      )}
      {awaitingRates > 0 && <span>初回単価待ち {count(awaitingRates)}件</span>}
      {missingDocumentPages > 0 && <span>ページ数不明 {count(missingDocumentPages)}件</span>}
      {missingLanguageRecords > 0 && <span>レコード数不明 {count(missingLanguageRecords)}件</span>}
      {unsupported > 0 && <span>単価未対応 {count(unsupported)}件</span>}
      {remaining > 0 && <span>未算出 {count(remaining)}件</span>}
    </span>
  )
}
function Usage({ total }: { total: CostTotal }) {
  return (
    <small className="cost-usage">
      <span>呼び出し {count(total.calls)}回</span>
      {!!total.webSearchRequests && (
        <span>
          Web検索 {count(total.webSearchRequests)}件
          {total.webSearchYen != null && total.webSearchYen > 0
            ? ' ・ ' + total.webSearchYen.toLocaleString('ja-JP', { maximumFractionDigits: 4 }) + '円'
            : ''}
        </span>
      )}
      {!!total.webSearchUnpriced && <span>検索料金未算出の応答 {count(total.webSearchUnpriced)}件</span>}
      {!!(total.inputTokens || total.outputTokens) && (
        <span>
          入力 {count(total.inputTokens)} ／ 出力 {count(total.outputTokens)} トークン
        </span>
      )}
      {!!total.seconds && <span>音声 {count(total.seconds)}秒</span>}
      {!!total.documentReadPages && <span>Read {count(total.documentReadPages)}ページ</span>}
      {!!total.documentLayoutPages && <span>Layout {count(total.documentLayoutPages)}ページ</span>}
      {!!total.languageRecords && <span>Azure Language {count(total.languageRecords)}レコード</span>}
      <CostStatus total={total} detailed />
    </small>
  )
}

function jobName(data: Dashboard, key: string) {
  if (key === 'platform') return '組織共通'
  const job = data.state.assignments.find((j) => j.id === key)
  return job ? jobTitle(job) : '過去の業務 #' + key.slice(0, 8)
}

function Breakdown({ data, rows, tab }: { data: Dashboard; rows: CostGroup[]; tab: Tab }) {
  const ordered = [...rows].sort((a, b) => b.yen - a.yen || b.calls - a.calls)
  const max = ordered[0]?.yen
  return (
    <ul className="cost-list">
      {ordered.map((row) => {
        const name =
          tab === '業務別' ? jobName(data, row.key) : tab === 'モデル別' ? toolName(row.key) : row.key
        return (
          <li key={row.key}>
            <div className="cost-heading">
              <strong>{name}</strong>
              <b>{money(row)}</b>
            </div>
            {max > 0 && row.yen > 0 && (
              <div className="cost-track" aria-hidden>
                <i style={{ width: (row.yen / max) * 100 + '%' }} />
              </div>
            )}
            <Usage total={row} />
          </li>
        )
      })}
    </ul>
  )
}

function History({ data, rows, job }: { data: Dashboard; rows: Recent[]; job?: Assignment }) {
  return (
    <ul className="cost-list">
      {rows.map((row, i) => (
        <li key={row.reference + ':' + row.phase + ':' + i}>
          <div className="cost-heading">
            <strong>
              {row.phase}
              {!job && '　' + jobName(data, row.target)}
            </strong>
            <b>{money(row)}</b>
          </div>
          <small>
            <time dateTime={row.at}>{time.format(new Date(row.at))}</time>　操作ID{' '}
            <code title={row.reference}>{row.reference.slice(0, 8)}</code>
          </small>
          <Usage total={row} />
        </li>
      ))}
    </ul>
  )
}

function CostDetails({
  data,
  costs,
  job,
  total,
  initial,
  close,
}: {
  data: Dashboard
  costs: CostSummary
  job?: Assignment
  total?: CostTotal
  initial: Tab
  close: () => void
}) {
  const [tab, setTab] = useState<Tab>(initial)
  const estimate = total?.initialEstimate
  const history = costs.recent.filter((r) => !job || r.target === job.id)
  const groups = tab === '業務別' ? costs.byJob : tab === '用途別' ? costs.byPhase : costs.byModel
  return (
    <>
      <header className="row">
        <h2>
          <Coins />
          AI利用料の内訳
        </h2>
        <button className="square" aria-label="閉じる" onClick={close}>
          <X />
        </button>
      </header>
      {job && <p>{jobTitle(job)}</p>}
      <div className="cost-totals">
        {!job && (
          <div>
            <small>今月の推定額</small>
            <strong>{money(costs.month)}</strong>
            <CostStatus total={costs.month} detailed />
          </div>
        )}
        <div>
          <small>計測開始からの推定額</small>
          <strong>{money(total)}</strong>
          {total && <Usage total={total} />}
        </div>
      </div>
      <p className="cost-note">
        計測開始　{time.format(new Date(costs.since))}（日本時間）
        {!!estimate?.calls && (
          <span>
            対象の単価が初めて台帳に載る前の利用分は、初期設定か初回掲載時の単価が利用時点で有効な場合に限り、
            推定額に含めています。画面上の参考額で、予算判定には使いません。
            {estimate.assumedUncached > 0 &&
              'このうち' +
                count(estimate.assumedUncached) +
                '件はキャッシュの記録がなく、入力全体に通常単価を適用しています。'}
          </span>
        )}
        {!!total?.awaitingRates && <span>初回単価待ちの分は、単価を確認できるまで金額に含めません。</span>}
        {!!(total?.documentReadPages || total?.documentLayoutPages) && (
          <span>
            Azure Document Intelligence は、Read と Layout それぞれの解析ページ数から概算します。 Read
            には月100万ページまでの基本単価を使います。接続確認は集計対象外です。
          </span>
        )}
        {!!total?.missingDocumentPages && (
          <span>
            Document Intelligence の旧履歴や解析失敗でページ数を確認できない分は、金額に含めません。
          </span>
        )}
        {!!total?.languageRecords && (
          <span>
            Azure Language の重要語抽出は、解析できた文書ごとに1,000文字までを1レコードとして切り上げ、
            月50万レコードまでの単価で概算します。
          </span>
        )}
        {!!total?.missingLanguageRecords && (
          <span>Azure Language の旧履歴や応答不明でレコード数を確認できない分は、金額に含めません。</span>
        )}
        <span>
          テキストは短文単価、通話は記録できた接続時間で計算した概算です。
          長文の割増、単価や利用量が不明な分、計測前の利用、基盤費用は含みません。
        </span>
      </p>
      {job ? (
        <h3>直近の実行・審議など</h3>
      ) : (
        <div role="group" aria-label="費用内訳の表示" className="cost-tabs">
          {tabs.map((t) => (
            <button key={t} type="button" aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
      )}
      {job || tab === '直近の履歴' ? (
        <>
          <small>
            組織全体の直近 {costs.recent.length} 件{job && 'から、この業務を抽出'}
            　·　同じ操作IDは処理別に表示
          </small>
          {history.length ? (
            <History data={data} rows={history} job={job} />
          ) : (
            <p>該当する利用記録はありません。</p>
          )}
        </>
      ) : (
        <>
          <small>計測開始からの累計　·　金額の大きい順</small>
          {groups.length ? (
            <Breakdown data={data} tab={tab} rows={groups} />
          ) : (
            <p>まだ利用記録はありません。</p>
          )}
        </>
      )}
    </>
  )
}

export function CostOverview({
  data,
  job,
  compact = false,
}: {
  data: Dashboard
  job?: Assignment
  compact?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const costs = data.costs
  if (!costs) return null
  const total = job ? costs.byJob.find((row) => row.key === job.id) : costs.total
  const phase = costs.byPhase.reduce<CostGroup | undefined>(
    (top, r) => (!top || r.yen > top.yen ? r : top),
    undefined,
  )
  return (
    <>
      <button
        className={compact ? 'cost-compact' : 'cost-band panel'}
        type="button"
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true)
          dialog.current?.showModal()
        }}
      >
        <span className="cost-caption">
          <Coins />
          {job ? 'この業務の累計概算' : compact ? '組織の今月の推定額' : 'AI利用料の概算'}
        </span>
        {!job && (
          <span>
            {!compact && '今月 '}
            <strong>{money(costs.month)}</strong>
          </span>
        )}
        {(!compact || job) && (
          <span>
            {!job && '累計 '}
            <strong>{money(total)}</strong>
          </span>
        )}
        {!compact && job && total && <span>呼び出し {count(total.calls)}回</span>}
        {!compact && !job && phase && phase.yen > 0 && (
          <span>
            累計で最多　{phase.key} {money(phase)}
          </span>
        )}
        <CostStatus total={compact && !job ? costs.month : total} />
        <span className="cost-more">
          {!compact && '内訳'}
          <ChevronRight />
        </span>
      </button>
      <dialog
        className="cost-dialog"
        ref={dialog}
        aria-label="AI利用料の内訳"
        onClose={() => setOpen(false)}
      >
        {open && (
          <CostDetails
            data={data}
            costs={costs}
            job={job}
            total={total}
            initial={job ? '直近の履歴' : compact ? '用途別' : '業務別'}
            close={() => dialog.current?.close()}
          />
        )}
      </dialog>
    </>
  )
}

export function JobCostLabel({ data, job }: { data: Dashboard; job: Assignment }) {
  if (!data.costs) return null
  const row = data.costs.byJob.find((r) => r.key === job.id)
  return (
    <span className="job-cost-label">
      累計概算 {money(row)} <CostStatus total={row} />
    </span>
  )
}

export function ResultCost({ data, job, result }: { data: Dashboard; job: Assignment; result: Result }) {
  if (!data.costs) return null
  const row =
    result.reference &&
    (data.costs.byReference?.find((r) => r.key === result.reference) ??
      data.costs.recent.find(
        (r) => r.target === job.id && r.phase === '業務実行' && r.reference === result.reference,
      ))
  return (
    <small className="result-cost">
      <Coins />
      この実行の概算　{row ? money(row) : '記録なし'}
      {row && <CostStatus total={row} />}
      {row && <span>呼び出し {count(row.calls)}回</span>}
      {!row && (result.reference ? '（該当する明細がありません）' : '（費用の紐付けなし）')}
    </small>
  )
}

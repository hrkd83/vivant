import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CirclePause,
  ClipboardCheck,
  Clock3,
  FlaskConical,
  GitMerge,
  History,
  Layers3,
  ScrollText,
} from 'lucide-react'
import { missing, type Dashboard, type BoardDecision, type BoardMinute } from '../server/schema'
import { listApprovals, type Approval } from './approvals'
import { BoardRecord, HumanDecision, Minute, minutesBefore } from './Board'
import { PortfolioDecision, PortfolioResult } from './Portfolio'
import { TrialQuality } from './QualityHistory'
import { TrialEvidence } from './TrialEvidence'
import type { Props } from './Studio'
import './ApprovalCenter.css'

const typeLabel = { weekly: '週次再編', daily: '日次改善', launch: '新規委託' }
const statusLabel = { pending: '判断待ち', approved: '承認', rejected: '見送り', reconsider: '再検討依頼' }
const when = (s: string) =>
  new Date(s).toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
const tally = (r?: BoardDecision) =>
  r ? r.votes.filter((v) => v.approve).length + ' / ' + r.votes.length : '—'
const name = (item: Approval) =>
  item.pending?.portfolio.after.length === 1
    ? item.pending.portfolio.after[0].title
    : item.minute?.portfolio?.after.length === 1
      ? item.minute.portfolio.after[0].title
      : item.title
type Input = Props & { id?: string }

function Progress({ item }: { item: Approval }) {
  const post = item.rounds.at(-1)
  const trial = post?.trial
  const pre =
    post?.stage === 'pre'
      ? post
      : (item.rounds.find((r) => r.id === trial?.preId) ??
        item.history.flatMap((h) => h.rounds).find((r) => r.id === trial?.preId))
  function vote(v?: BoardDecision) {
    return { value: tally(v), ok: v ? v.status === 'approved' : undefined }
  }
  const values = [
    { label: '試行前審議', ...vote(pre) },
    {
      label: '隔離試行',
      value: trial ? (trial.passed ? '合格' : '未達・未確認') : pre ? '記録なし' : '—',
      ok: trial?.passed,
    },
    { label: '試行後審議', ...vote(post?.stage === 'post' ? post : undefined) },
    {
      label: '人の判断',
      value: statusLabel[item.status],
      ok: item.status === 'pending' ? undefined : item.status === 'approved',
    },
  ]
  return (
    <ol className="ap-progress" aria-label="最終案の審議状況">
      {values.map(({ label, value, ok }) => (
        <li key={label} data-ok={ok}>
          {ok === undefined ? <CircleDashed /> : ok ? <CircleCheck /> : <CirclePause />}
          <span>{label}</span>
          <b>{value}</b>
        </li>
      ))}
    </ol>
  )
}

function Timeline({ item, data }: { item: Approval; data: Dashboard }) {
  const before = item.history.filter((m) => m.seq !== item.source?.seq)
  const latest = item.source
  return (
    <div className="ap-timeline">
      {before.map((m) => (
        <div className="ap-point" key={m.id}>
          <time>{when(m.at)}</time>
          <strong>記録 #{m.seq}</strong>
          <p>{m.summary}</p>
          <div className="board-library">
            <Minute minute={m} data={data} />
          </div>
        </div>
      ))}
      <div className="ap-point is-current">
        <time>{when(latest?.at ?? item.at)}</time>
        <strong>{latest ? '記録 #' + latest.seq : '今回の審議'}</strong>
        {latest && (
          <p>
            {item.minute && latest.portfolio?.status === 'pending'
              ? '最終案を人の決裁に付議しました。'
              : latest.summary}
          </p>
        )}
        {item.rounds.map((r) => (
          <details key={r.id} className="ap-round">
            <summary>
              {r.stage === 'pre'
                ? '試行前審議'
                : r.stage === 'post'
                  ? '試行後審議'
                  : r.stage === 'monitor'
                    ? '現行点検'
                    : '審議'}
              　{r.round ? '第' + r.round + '回　' : ''}賛成 {tally(r)}　
              {r.status === 'approved' ? '全員承認' : '保留'}
            </summary>
            <BoardRecord record={r} data={data} />
          </details>
        ))}
        {latest && (
          <a className="ap-more" href={'#home/board/' + latest.seq}>
            元の議事録を開く <ArrowRight />
          </a>
        )}
      </div>
      {item.minute && (
        <div className="ap-point is-current">
          <time>{when(item.at)}</time>
          <strong>
            記録 #{item.minute.seq}　{statusLabel[item.status]}
          </strong>
          <p>{item.minute.summary}</p>
          <a className="ap-more" href={'#home/board/' + item.minute.seq}>
            決裁記録を開く <ArrowRight />
          </a>
        </div>
      )}
    </div>
  )
}

function Detail({ item, data, send, busy }: { item: Approval } & Input) {
  const [view, setView] = useState(0)
  const form = useRef<HTMLDivElement>(null)
  const last = item.rounds.at(-1)!
  const trial = last.trial
  const human = item.minute?.rounds.at(-1)?.human
  const report = item.minute?.portfolio ?? item.pending?.portfolio
  const job = item.job
  const proposal = last.proposal
  const votes = last.votes.filter((v) => !v.approve)
  const latest = trial?.evidence.split('\n')[0]
  const isPending = item.status === 'pending'
  const tabs = ['試行結果', '審議の経緯', report ? '再編内容' : '業務の内容']
  return (
    <article className="ap-detail" aria-label="案件の詳細">
      <header className="ap-header">
        <div className="row wrap">
          <small>
            <span className="ap-kind">{typeLabel[item.kind]}</span>{' '}
            {item.source && '審議 #' + item.source.seq} {item.minute && '　決裁 #' + item.minute.seq}
          </small>
          <time>{when(item.at)} JST</time>
        </div>
        <h2>{name(item)}</h2>
        {report && (
          <div className="ap-change">
            <GitMerge /> {report.before.length}業務 <ArrowRight /> {report.after.length}業務
            <span>{report.moves.map((m) => m.name + ' ' + m.status).join('　')}</span>
          </div>
        )}
        <Progress item={item} />
        {human ? (
          <div className="ap-rationale" data-status={item.status}>
            <div className="row wrap">
              <b>{statusLabel[item.status]}理由</b>
              <small>{item.minute?.summary}</small>
            </div>
            <p>{human.reason}</p>
          </div>
        ) : (
          isPending && (
            <div className="row wrap ap-review">
              <span>
                {item.kind === 'weekly'
                  ? '現在の体制は変わっていません。試行結果と再編内容を確認してください。'
                  : '保留の理由を確認し、再検討か見送りを判断してください。'}
              </span>
              <button
                className="link"
                onClick={() => {
                  form.current?.scrollIntoView({ block: 'center' })
                  form.current?.querySelector('textarea')?.focus({ preventScroll: true })
                }}
              >
                判断を記入 <ArrowRight />
              </button>
            </div>
          )
        )}
      </header>
      <div className="ap-tabs" role="group" aria-label="確認する内容">
        {tabs.map((label, i) => (
          <button key={label} aria-pressed={view === i} onClick={() => setView(i)}>
            {i === 0 ? <FlaskConical /> : i === 1 ? <History /> : <Layers3 />}
            {label}
          </button>
        ))}
      </div>
      <div className="ap-body">
        {view === 0 ? (
          <div className="ap-evidence">
            <h3>
              {trial ? (
                <>
                  <FlaskConical />
                  独立検査　<span data-ok={trial.passed}>{trial.passed ? '合格' : '未達・未確認'}</span>
                </>
              ) : (
                <>隔離試行の結果</>
              )}
            </h3>
            {trial ? (
              <>
                {report && (
                  <small>サンドボックスで、現体制の成果と再編案の出力を同じ入力で比較した記録です。</small>
                )}
                <p>{latest}</p>
                <TrialQuality trial={trial} plans={last.portfolio?.plans ?? report?.after} />
                <div className="ap-checks">
                  {trial.evidence
                    .split('\n')
                    .filter((line) => /^(CEO|CTO|CAIO|CFO|CRO)（/.test(line))
                    .map((line, i) => {
                      const [title, ...rest] = line.split('）')
                      return (
                        <details key={i}>
                          <summary>{title}）</summary>
                          <p>{rest.join('）')}</p>
                        </details>
                      )
                    })}
                </div>
                <details>
                  <summary>実測・検査記録の全文</summary>
                  <TrialEvidence text={trial.evidence} />
                </details>
              </>
            ) : (
              <p>
                {last.stage === 'pre'
                  ? '試行前の審議で保留となったため、この案の試行結果はありません。'
                  : 'この決議に対応する試行記録はありません。'}
              </p>
            )}
            {votes.length > 0 && (
              <div className="ap-risks">
                <h3>保留の理由と修正条件</h3>
                {votes.map((v) => (
                  <div key={v.role}>
                    <b>
                      {v.name}　{v.role}
                    </b>
                    <p>{v.reason}</p>
                    {v.risk && <p>リスク　{v.risk}</p>}
                    {v.directive && <p>改善指示　{v.directive}</p>}
                  </div>
                ))}
              </div>
            )}
            <button className="link" onClick={() => setView(1)}>
              各役員の投票と指摘を確認 <ArrowRight />
            </button>
          </div>
        ) : view === 1 ? (
          <Timeline item={item} data={data} />
        ) : report ? (
          <PortfolioResult report={report} data={data} compact />
        ) : (
          <div className="ap-evidence">
            {job && (
              <>
                <h3>完了条件</h3>
                <p>{job.outcome}</p>
                <a href={'#job/' + job.id} className="ap-more">
                  業務詳細 <ArrowRight />
                </a>
              </>
            )}
            <BoardRecord record={last} data={data} />
          </div>
        )}
      </div>
      {isPending && (
        <div className="ap-form" ref={form}>
          {item.pending ? (
            <PortfolioDecision data={data} send={send} busy={busy} pending={item.pending} />
          ) : (
            job && (
              <HumanDecision
                decision={last}
                job={job}
                busy={busy}
                send={send}
                ready={!!proposal && !missing({ ...job, ...proposal }, data.endpoints).length}
              />
            )
          )}
        </div>
      )}
    </article>
  )
}

export function Approvals(input: Input) {
  const { data, id } = input
  const [filter, change] = useState('すべて')
  const [archive, setArchive] = useState<{ version: string; more: BoardMinute[] }>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const current = data.boardKnowledge?.minutes ?? []
  const total = data.boardKnowledge?.total ?? 0
  const version = JSON.stringify([total, current.map((m) => m.seq), data.state.trash?.map((x) => x.job.id)])
  const minutes = archive?.version === version ? [...current, ...archive.more] : current
  const cursor = minutes.at(-1)?.seq
  const available = !!cursor && minutes.length < total
  const items = listApprovals(data, minutes)
  const count = items.filter((i) => i.status === 'pending').length
  const query = items.filter(
    (i) => filter === 'すべて' || (filter === '判断待ち') === (i.status === 'pending'),
  )
  const base = '#approvals'
  const selected = id ? items.find((i) => i.id === id) : query[0]
  // Keep the current filter when opening a matching case. A deep link or
  // a completed decision can move the selected case out of that filter.
  const outOfFilter = !!id && !!selected && !query.includes(selected)
  useEffect(() => {
    if (outOfFilter) change('すべて')
  }, [outOfFilter])
  async function older() {
    if (!available || !cursor || loading) return
    setLoading(true)
    setFailed(false)
    try {
      const more = await minutesBefore(cursor)
      if (!more.length) throw Error()
      setArchive({ version, more: [...minutes.slice(current.length), ...more] })
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <div className="row wrap ap-title">
        <h1>承認一覧</h1>
        <a href={'#home/board'}>
          <ScrollText />
          経営ボードの議事録
          <ChevronRight />
        </a>
      </div>
      <section className="ap-layout">
        <aside className="ap-index" aria-label="承認案件">
          <div className="row ap-counter">
            <h2>
              <ClipboardCheck />
              人の判断待ち
            </h2>
            <b>
              {count}
              <small>件</small>
            </b>
          </div>
          <div className="ap-filter" role="group" aria-label="案件の絞り込み">
            {['すべて', '判断待ち', '判断済み'].map((label) => (
              <button
                key={label}
                aria-pressed={label === filter}
                onClick={() => {
                  change(label)
                  if (id) location.hash = base
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="ap-items">
            {query.map((i) => (
              <a key={i.id} href={base + '/' + i.id} aria-current={i === selected ? 'true' : undefined}>
                <div className="row">
                  <small>{typeLabel[i.kind]}</small>
                  <span className="ap-status" data-status={i.status}>
                    {statusLabel[i.status]}
                  </span>
                </div>
                <b>{name(i)}</b>
                <small>
                  <Clock3 />
                  {when(i.at)}　{i.minute ? '#' + i.minute.seq : '申請'}
                </small>
              </a>
            ))}
            {!query.length && (
              <small className="ap-zero">
                {available
                  ? '表示中の記録に該当案件はありません。'
                  : filter === 'すべて'
                    ? '承認案件はありません。'
                    : 'この条件に該当する案件はありません。'}
              </small>
            )}
          </div>
          {available && (
            <button className="link ap-older" disabled={loading} onClick={older}>
              {loading ? '読み込み中…' : '以前の議事録からさらに表示'}
            </button>
          )}
          {failed && <p role="alert">取得できませんでした。再度お試しください。</p>}
        </aside>
        {selected ? (
          <Detail key={selected.id} item={selected} {...input} />
        ) : (
          <div className="ap-empty">
            <div>
              <ClipboardCheck />
            </div>
            <h2>
              {id
                ? 'この案件を表示できません'
                : filter === '判断済み'
                  ? '判断済みの記録はありません'
                  : count
                    ? '該当する案件はありません'
                    : '現在、判断待ちの案件はありません'}
            </h2>
            <p>
              {id
                ? '決裁の完了・取り下げ・対象の変更があったか、過去の記録に含まれます。'
                : '週次の再編案は、現体制を変えずにサンドボックスで試します。結果を確認して承認すると、再編が反映されます。新規委託・日次改善の保留案件もここに届きます。'}
            </p>
            {id && (
              <a href={base}>
                一覧に戻る <ArrowRight />
              </a>
            )}
          </div>
        )}
      </section>
    </>
  )
}

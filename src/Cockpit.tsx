import { useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowUpRight,
  Box,
  BriefcaseBusiness,
  CalendarDays,
  ChevronRight,
  CircleCheck,
  Clock3,
  History,
  Layers3,
  MessageSquareText,
  X,
} from 'lucide-react'
import { jobTitle, type Dashboard } from '../server/schema'
import type { Props } from './Studio'
import { needsHuman, overview, type Work } from './overview'
import { Workspace } from './Workspace'
import { StaffLabel } from './StaffLabel'
import { LatestReorganization } from './LatestReorganization'
import { CostOverview } from './Costs'
import { ModelAlert } from './ModelLifecycle'
import { HayatoAvatar } from './Hayato'

type EntryProps = Props & {
  boardOpen: boolean
  rosterOpen: boolean
  headquartersOpen: boolean
  recordSeq?: number
}
type Summary = ReturnType<typeof overview>
const locale = { timeZone: 'Asia/Tokyo' }
const timeFormat = new Intl.DateTimeFormat('ja-JP', {
  ...locale,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const dateFormat = new Intl.DateTimeFormat('ja-JP', { ...locale, month: '2-digit', day: '2-digit' })
const calendar = new Intl.DateTimeFormat('ja-JP', {
  ...locale,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const metrics = [
  ['委託業務', BriefcaseBusiness, '件', 'blue'],
  ['稼働中のAI社員', Box, '体', 'mint'],
  ['審議・保留', Clock3, '件', 'gold'],
  ['本日の成果物', Layers3, '件', 'violet'],
] as const

const outlines: ReactNode[] = [
  [12, 4, -4, -12].map((y, i) => (
    <path
      key={y}
      transform={'translate(0 ' + y + ')'}
      fill="currentColor"
      fillOpacity={i === 3 ? 0.22 : 0.09}
      d="M0 -13 32 0 0 13 -32 0Z"
    />
  )),
  [-1, 0, 1].flatMap((row) =>
    Array.from({ length: 3 - Math.abs(row) }, (_, k) => (
      <path
        key={row + '-' + k}
        transform={'translate(' + ((k - 1) * 20 + Math.abs(row) * 10) + ' ' + row * 17.5 + ')'}
        fill="currentColor"
        fillOpacity={row === 0 && k === 1 ? 0.48 : 0.08}
        d="M0 -10 8.5 -5V5L0 10 -8.5 5V-5Z"
      />
    )),
  ),
  <g key="clock">
    <circle r="25" strokeDasharray="1.1 2.17" strokeWidth="5" />
    <circle r="19" fill="currentColor" fillOpacity=".06" />
    <path strokeWidth="2" strokeLinecap="round" d="M0 -12V0L8 5" />
    <circle r="2" fill="currentColor" />
  </g>,
  <g key="pages" transform="rotate(18) skewY(-15)">
    {[
      [-11, 8],
      [-5, 3],
      [1, -2],
    ].map(([x, y]) => (
      <rect
        key={x}
        x={x - 14}
        y={y - 20}
        width="36"
        height="40"
        rx="3"
        fill="currentColor"
        fillOpacity=".09"
      />
    ))}
    <path d="M-5 -12h18 M-5 -6h18 M-5 0h11" strokeWidth="2" />
  </g>,
]
function Emblem({ type }: { type: number }) {
  return (
    <svg className="emblem" viewBox="-40 -32 80 64" aria-hidden="true" stroke="currentColor" fill="none">
      {outlines[type]}
    </svg>
  )
}

function WorkLink({ work }: { work: Work }) {
  return (
    <a className="work-link" href={'#job/' + work.job.id}>
      <span className={'phase ' + work.status}>{work.label}</span>
      <b>{jobTitle(work.job)}</b>
      <ChevronRight />
    </a>
  )
}

function Indicators({ summary, now, data }: { summary: Summary; now: Date; data: Dashboard }) {
  const { jobs, agents, today, results } = summary
  const review = jobs.filter((w) => w.status === 'review')
  const running = jobs.filter((w) => w.activeStep >= 0)
  const pending = data.state.pendingPortfolio
  const values = [jobs.length, agents, review.length + Number(!!pending), today]
  const [selected, select] = useState(0)
  const detail = useRef<HTMLDialogElement>(null)
  const list = [jobs, running, review][selected]
  const empty = [
    '委託した業務はありません。',
    '現在、委託業務を実行中のAI社員はいません。実行用エージェントの回収後も、社員IDは作戦室の「AI社員名簿」に残ります。',
    '経営ボードが審議する案件と、人間の判断を待っている案件がここに並びます。',
    '本日完了した業務の成果物はありません。',
  ]
  return (
    <>
      <section className="metrics" aria-label="組織の指標">
        {metrics.map(([title, Icon, unit, tone], index) => (
          <button
            className={'panel metric ' + tone}
            key={title}
            onClick={() => {
              select(index)
              detail.current?.showModal()
            }}
          >
            <span>
              <Icon />
              {title}
            </span>
            <strong>
              {values[index].toLocaleString()}
              <small>{unit}</small>
            </strong>
            <Emblem type={index} />
            <ArrowUpRight className="detail-arrow" />
          </button>
        ))}
      </section>
      <dialog ref={detail} aria-labelledby="metric-title">
        <div className="row">
          <h2 id="metric-title">
            {metrics[selected][0]}{' '}
            <span className="chip">
              {values[selected]}
              {metrics[selected][2]}
            </span>
          </h2>
          <button className="square" aria-label="閉じる" onClick={() => detail.current?.close()}>
            <X />
          </button>
        </div>
        {values[selected] === 0 ? (
          <p>{empty[selected]}</p>
        ) : selected === 3 ? (
          results.slice(0, today).map(({ result, job }) => (
            <a href={'#job/' + job.id} className="work-link" key={job.id + result.at}>
              <time>{timeFormat.format(new Date(result.at))}</time>
              <b>{jobTitle(job)}</b>
              <ChevronRight />
            </a>
          ))
        ) : (
          <>
            {selected === 2 && pending && <PortfolioLink onOpen={() => detail.current?.close()} />}
            {list.map((w) => (
              <div key={w.job.id}>
                {selected === 1 && (
                  <p>
                    <StaffLabel {...w.job.steps[w.activeStep]} />
                  </p>
                )}
                <WorkLink work={w} />
              </div>
            ))}
          </>
        )}
        {selected === 1 && (
          <a href="#home/employees" className="work-link" onClick={() => detail.current?.close()}>
            <b>業務を担当するAI社員の名簿を開く</b>
            <ChevronRight />
          </a>
        )}
        {selected === 3 && <small>{dateFormat.format(now)} · 日本時間</small>}
      </dialog>
    </>
  )
}

function PortfolioLink({ onOpen }: { onOpen?: () => void }) {
  return (
    <a className="work-link" href="#approvals" onClick={onOpen}>
      <span className="phase review">人間の判断待ち</span>
      <b>週次会議の再編案を確認</b>
      <ChevronRight />
    </a>
  )
}

function Assistant({ data, jobs }: { data: Dashboard; jobs: Work[] }) {
  const llm = data.endpoints.some((e) => e.protocol === 'LLM')
  const voiceAvailable = data.voice?.configured && data.organization?.voice
  const first =
    jobs.find((w) => needsHuman(w.job)) ??
    jobs.find((w) => w.status === 'review') ??
    jobs.find((w) => w.status === 'blocked')
  return (
    <section className="panel assistant">
      <div className="portrait">
        <HayatoAvatar />
        <h2>
          <span>連絡官</span>AIハヤト
        </h2>
      </div>
      <div className="briefing">
        <a className="model-status" href="#connections" data-set={llm}>
          <i />
          {llm && voiceAvailable
            ? data.advisors?.length
              ? 'テキスト・音声・専門検討 設定済み'
              : 'テキスト・音声 設定済み'
            : llm
              ? 'テキスト設定済み · 音声オフ'
              : '会話モデル未設定'}
          <ArrowUpRight />
        </a>
        {data.state.pendingPortfolio ? (
          <a className="priority" href={'#approvals/' + data.state.pendingPortfolio.id}>
            <span>人間の判断待ち</span>
            週次会議の再編案を確認
          </a>
        ) : first ? (
          <a
            className="priority"
            href={needsHuman(first.job) ? '#approvals/' + first.job.lastReview!.id : '#job/' + first.job.id}
          >
            <span>{first.label}</span>
            {jobTitle(first.job)}
          </a>
        ) : (
          <p>
            {llm ? (
              <>
                AI組織全体を把握し、<span>あなたの意思を</span>
                <span>組織の行動につなげます。</span>
              </>
            ) : (
              'モデルを接続すると、連絡官に業務を相談できます。'
            )}
          </p>
        )}
        <a className="talk secondary" href="#liaison">
          <MessageSquareText />
          連絡官と話す
        </a>
      </div>
    </section>
  )
}

function Hourly({ summary, now }: { summary: Summary; now: Date }) {
  const [slot, setSlot] = useState<number>()
  const { hourly, hour } = summary
  const top = Math.max(2, Math.ceil(Math.max(...hourly) / 2) * 2)
  const elapsed = ((hour + now.getUTCMinutes() / 60) / 24) * 100
  return (
    <section className="panel timeline">
      <div className="row">
        <h2>
          <Activity />
          本日の稼働実績
        </h2>
        <small>
          <i />
          完了した業務<span>（件）</span>
        </small>
      </div>
      <div
        className="plot"
        role="img"
        aria-label={
          '本日の完了件数 ' +
          hourly
            .slice(0, hour + 1)
            .map((n, i) => i + '時台' + n + '件')
            .join('、')
        }
        onPointerLeave={() => setSlot(undefined)}
      >
        {[top, top / 2, 0].map((n) => (
          <div className="guide" key={n} style={{ bottom: (100 * n) / top + '%' }}>
            <span>{n}</span>
          </div>
        ))}
        <div className="elapsed" style={{ width: elapsed + '%' }} />
        {hourly.map((n, i) => (
          <div
            className="interval"
            key={i}
            onPointerEnter={() => setSlot(i)}
            onPointerDown={() => setSlot(i)}
          >
            {i <= hour && n > 0 && <div style={{ height: (n / top) * 100 + '%' }} />}
            {i % 3 === 0 && <time>{String(i).padStart(2, '0')}</time>}
          </div>
        ))}
        <time className="end">24</time>
        <div className="now" style={{ left: elapsed + '%' }} />
        {slot !== undefined && (
          <span
            className="reading"
            style={{ left: 'clamp(56px,' + ((slot + 0.5) * 100) / 24 + '%, 100% - 56px)' }}
          >
            {slot}時台　{slot > hour ? '集計前' : hourly[slot] + '件'}
          </span>
        )}
      </div>
    </section>
  )
}

function Inbox({ data, summary, now }: { data: Dashboard; summary: Summary; now: Date }) {
  const waiting = summary.jobs
    .filter((w) => w.status === 'review' || w.status === 'blocked')
    .sort((a, b) => Number(needsHuman(b.job)) - Number(needsHuman(a.job)))
  const drafts = summary.jobs.filter((w) => w.status === 'draft')
  const [choice, choose] = useState<number>()
  const pending = data.state.pendingPortfolio
  const total = waiting.length + Number(!!pending)
  const tab = choice ?? (total ? 0 : drafts.length ? 1 : 2)
  const list = tab === 0 ? waiting : drafts
  return (
    <section className="panel inbox">
      <div className="mail-tabs">
        {['要対応', '設計中', '履歴'].map((title, i) => (
          <button key={title} aria-pressed={tab === i} onClick={() => choose(i)}>
            {i === 2 && <History />}
            {title}
            {i !== 2 && <span>{i === 0 ? total : drafts.length}</span>}
          </button>
        ))}
        <a
          aria-label={tab === 2 ? '操作履歴を開く' : '委託業務を開く'}
          href={tab === 2 ? '#history' : '#jobs'}
        >
          <ArrowUpRight />
        </a>
      </div>
      <div className="inbox-body" key={tab}>
        {tab === 2 ? (
          data.events.slice(0, 12).map((e) => {
            const date = new Date(e.at)
            const job = data.state.assignments.find((j) => j.id === e.target)
            return (
              <a key={e.seq} className="event" href={job ? '#job/' + job.id : '#history'}>
                <time title={date.toLocaleString('ja-JP', locale)}>
                  {calendar.format(date) === calendar.format(now)
                    ? timeFormat.format(date)
                    : dateFormat.format(date)}
                </time>
                <i className={e.action} />
                <span>{e.label}</span>
              </a>
            )
          })
        ) : list.length || (pending && tab === 0) ? (
          <>
            {pending && tab === 0 && <PortfolioLink />}
            {list.map((w) => (
              <WorkLink key={w.job.id} work={w} />
            ))}
          </>
        ) : (
          <small className="clear">
            <CircleCheck />
            {tab === 0 ? '対応が必要な業務はありません' : '設計中の業務はありません'}
          </small>
        )}
      </div>
    </section>
  )
}

export function Cockpit(props: EntryProps) {
  // The parent refreshes the ledger every four seconds, including when idle.
  const now = new Date()
  const summary = overview(props.data, now)
  return (
    <>
      <div className="cockpit-head row">
        <h1>作戦室</h1>
        <div className="two-sides">
          <span>
            <em>表</em>人間組織<small>方針・委託</small>
          </span>
          <a href="#liaison" aria-label="人間組織とAI組織をつなぐ連絡官">
            <i />
            連絡官
            <i />
          </a>
          <span>
            <em>裏</em>AI組織<small>判断・実行</small>
          </span>
        </div>
        <time>
          <CalendarDays />
          {calendar.format(now).replaceAll('/', '.')}
          <b>{timeFormat.format(now)}</b> JST
        </time>
        <a className="primary commission" href="#liaison">
          <MessageSquareText />
          ハヤトに相談
        </a>
      </div>
      <ModelAlert data={props.data} />
      <Indicators summary={summary} now={now} data={props.data} />
      <CostOverview data={props.data} />
      <div className="board">
        <Workspace
          {...props}
          jobs={summary.jobs}
          directory={props.data.directory}
          hayato={props.data.hayato}
          runtime={props.data.runtime}
          agents={props.data.state.active?.agents}
          start={() => {
            location.hash = 'liaison'
          }}
        />
        <Assistant data={props.data} jobs={summary.jobs} />
        <Hourly summary={summary} now={now} />
        <Inbox data={props.data} summary={summary} now={now} />
      </div>
      <LatestReorganization data={props.data} />
    </>
  )
}

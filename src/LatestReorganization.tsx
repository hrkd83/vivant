import {
  ArrowRight,
  ChevronRight,
  Landmark,
  Network,
  ShieldCheck,
  FileText,
  ArrowUpRight,
} from 'lucide-react'
import type { BoardMinute, Dashboard, PortfolioJob } from '../server/schema'
import { threadIdFor } from '../server/threads'
import { jobTitle, threadHref, selectedThread } from './threadList'
import './LatestReorganization.css'

const minuteLink = (m: BoardMinute) => '#home/board/' + m.seq
const jobLink = (id: string) => '#job/' + encodeURIComponent(id)
const clock = new Intl.DateTimeFormat('ja-JP', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Tokyo',
})
function when(at: string) {
  return <time dateTime={at}>{clock.format(new Date(at))}</time>
}

function JobNode({ job, change }: { job: PortfolioJob; change?: BoardMinute['portfolio'] }) {
  return (
    <a className="reorg-node" href={jobLink(job.id)}>
      <b>{job.title}</b>
      {Array.from(new Map(job.steps.map((s) => [s.role, s])).values()).map((s) => {
        const move = change?.moves.find((m) => m.name === s.name)
        return (
          <span key={s.role}>
            {s.name && <strong>{s.name}</strong>}
            {s.role}
            {move && <em className={move.status === '休止' ? 'reorg-warn' : ''}>{move.status}</em>}
          </span>
        )
      })}
    </a>
  )
}

// Spread the branch endpoints along the centre of each equally sized row.
function Junction({ before, after }: { before: number; after: number }) {
  return (
    <div className="reorg-junction" aria-hidden>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        {[before, after].map((count, side) => (
          <g key={side} transform={side ? 'translate(100,0) scale(-1,1)' : undefined}>
            {Array.from({ length: count }, (_, i) => {
              const y = ((i + 0.5) * 100) / count
              return (
                <path
                  key={i}
                  d={'M0 ' + y + ' H9 C36 ' + y + ' 22 50 50 50'}
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </g>
        ))}
      </svg>
      <ArrowRight />
    </div>
  )
}

function Change({ meeting, proposal }: { meeting: BoardMinute; proposal?: BoardMinute }) {
  const p = meeting.portfolio!
  const rounds = proposal?.rounds ?? meeting.rounds
  const post = rounds.findLast((r) => r.stage === 'post')
  const pre = rounds.find((r) => r.id === post?.trial?.preId)
  return (
    <section className="reorg-panel reorg-map">
      <header>
        <h2>
          <Network />
          直近の業務再編
        </h2>
        <a href="#home/employees">
          AI社員名簿
          <ChevronRight />
        </a>
      </header>
      <div className="reorg-chart">
        <div className="reorg-heading">
          再編前 <b>{p.before.length}</b>業務
        </div>
        <div className="reorg-heading reorg-now">
          再編後 <b>{p.after.length}</b>業務
        </div>
        <div className="reorg-branch">
          {p.before.map((job) => (
            <JobNode key={job.id} job={job} change={p} />
          ))}
        </div>
        <Junction before={p.before.length} after={p.after.length} />
        <div className="reorg-branch reorg-now">
          {p.after.map((job) => (
            <JobNode key={job.id} job={job} />
          ))}
        </div>
      </div>
      <a className="reorg-votes" href={minuteLink(proposal ?? meeting)}>
        <span>
          <Landmark />
          {proposal ? '週次審議' : '決裁記録'} #{(proposal ?? meeting).seq}
        </span>
        {pre && (
          <span>
            試行前{' '}
            <b>
              {pre.votes.filter((v) => v.approve).length}/{pre.votes.length}
            </b>
          </span>
        )}
        {post?.trial && (
          <span>
            独立検査 <b>{post.trial.passed ? '合格' : '未達'}</b>
          </span>
        )}
        {post && (
          <span>
            試行後{' '}
            <b>
              {post.votes.filter((v) => v.approve).length}/{post.votes.length}
            </b>
          </span>
        )}
        <ChevronRight />
      </a>
    </section>
  )
}

export function LatestReorganization({ data }: { data: Dashboard }) {
  const minutes = data.boardKnowledge?.minutes ?? []
  const decision = minutes.find((m) => m.kind === 'human' && m.portfolio?.status === 'applied')
  const report = decision?.portfolio
  if (!decision || !report?.before.length || !report.after.length) return null
  const proposal = minutes.find((m) => m.id === report.meetingId)
  const human = decision.rounds.at(-1)?.human
  const successors = data.state.assignments.filter((j) => report.after.some((after) => after.id === j.id))
  const activeJob = successors.length === 1 && !successors[0].supersededBy ? successors[0] : undefined
  const thread = activeJob && selectedThread(data, threadIdFor(data.state, activeJob))
  const results = successors
    .flatMap((j) => j.results.map((result) => ({ job: j, result })))
    .sort((a, b) => b.result.at.localeCompare(a.result.at))
  const last = results.at(0)
  return (
    <div className="reorg-view">
      <Change meeting={decision} proposal={proposal} />
      <div className="reorg-stack">
        {human && (
          <a
            className="reorg-panel reorg-decision"
            href={'#approvals/' + (report.meetingId ?? decision.id)}
          >
            <ShieldCheck />
            <div>
              <h2>
                決裁 #{decision.seq}　<span>承認</span>
              </h2>
              <p>{human.reason}</p>
            </div>
            {when(human.at)}
            <ChevronRight />
          </a>
        )}
        <section className="reorg-panel reorg-recent">
          <header>
            <h2>
              <FileText />
              再編後の実行　{results.length}回
            </h2>
            {thread && !thread.meta?.archived ? (
              <a href={threadHref(thread.id) + '/manage'}>
                連絡官で確認する <ChevronRight />
              </a>
            ) : (
              <a href="#jobs">
                委託業務 <ChevronRight />
              </a>
            )}
          </header>
          {last ? (
            <a className="reorg-latest" href={jobLink(last.job.id)}>
              <small>
                直近の出力　{when(last.result.at)} <ArrowUpRight />
              </small>
              <strong>{jobTitle(last.job)}</strong>
              <p>{last.result.steps.at(-1)?.output || '出力なし'}</p>
            </a>
          ) : (
            <p>再編後の実行記録はありません。</p>
          )}
        </section>
      </div>
    </div>
  )
}

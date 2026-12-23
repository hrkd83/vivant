import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  ChartNetwork,
  ChevronRight,
  ContactRound,
  Building2,
  Hexagon,
  Landmark,
  Maximize2,
  MessageCircle,
  Minimize2,
  Network,
  Workflow,
  UserRound,
  Plus,
  X,
} from 'lucide-react'
import { Field } from './Field'
import { BoardRoom, LinkedMinute } from './Board'
import { StaffLabel } from './StaffLabel'
import { EmployeeDirectory, employeeStatus, type DirectoryProps } from './EmployeeDirectory'
import type { Employee } from '../server/agentTypes'
import { productLabel } from '../server/productName.ts'
import { jobTitle, type Dashboard } from '../server/schema'
import { boardApproved, type Work } from './overview'
import { groupByValue } from './valueGroups'
import { ValueTeamPanel } from './ValueTeams'
import type { Props as StudioProps } from './Studio'

const views = [
  ['ワークフロア', Hexagon],
  ['組織図', Network],
  ['業務フロー', Workflow],
  ['AI社員名簿', ContactRound],
  ['本部メンバー', Building2],
  ['経営ボード', Landmark],
] as const
const legend = [
  ['draft', '設計中'],
  ['review', '審議・保留'],
  ['ready', '実行可能'],
  ['running', '実行中'],
]
type Props = DirectoryProps &
  Pick<StudioProps, 'send' | 'busy'> & {
    start: () => void
    data: Dashboard
    boardOpen: boolean
    rosterOpen: boolean
    headquartersOpen: boolean
    recordSeq?: number
  }
type Cursor = { id: string; step: number }
const href = (work: Work) => '#job/' + work.job.id
function Empty({ view, start, board }: { view: number; start: () => void; board: () => void }) {
  return (
    <div className={'origin view-' + view}>
      <Field hub={view === 0} />
      {view === 1 && (
        <div className="roots">
          <span>
            <UserRound />
            あなた
          </span>
          <a href="#liaison">
            連絡官 AIハヤト <ArrowUpRight />
          </a>
          <button onClick={board} aria-label="経営ボードを開く">
            <Landmark />
            経営ボード
          </button>
        </div>
      )}
      {view === 2 && (
        <div className="path">
          {['要件整理', '組織設計', '審議', '実行'].map((stage) => (
            <span key={stage}>{stage}</span>
          ))}
        </div>
      )}
      <button className="enter" onClick={start}>
        <MessageCircle />
        ハヤトに相談
      </button>
    </div>
  )
}

function Cells({ work, selected, select }: { work: Work; selected?: number; select: (n: number) => void }) {
  const { job, label, status, activeStep } = work
  return (
    <div className={'pod ' + status}>
      <a href={href(work)} title={job.presetId ? productLabel(job.brief) : job.brief}>
        {jobTitle(job)}
      </a>
      <div className="cells">
        {job.steps.length ? (
          job.steps.map((step, i) => (
            <button
              key={i}
              title={[step.name, step.role].filter(Boolean).join('　')}
              aria-label={['工程' + (i + 1), step.role, step.name].filter(Boolean).join(' ')}
              aria-pressed={selected === i}
              className={i === activeStep ? 'executing' : status === 'running' ? 'idle' : ''}
              onClick={() => select(i)}
            >
              <span>{String(i + 1).padStart(2, '0')}</span>
            </button>
          ))
        ) : (
          <button
            aria-label="要件を確認"
            aria-pressed={selected === -1}
            className="pending"
            onClick={() => select(-1)}
          >
            <Plus />
          </button>
        )}
      </div>
      <small className="phase">{label}</small>
    </div>
  )
}

function Inspector({
  work,
  step,
  organization,
  directory,
  dismiss,
}: {
  work: Work
  step: number
  organization: boolean
  directory?: Employee[]
  dismiss?: () => void
}) {
  const { job, status, label, pending } = work
  const member = job.steps[step]
  const assignment = organization && work.roles.find((role) => role.indices.includes(step))
  const employee = directory?.find(
    (e) => e.scope === job.id && e.role === member?.role && e.status !== 'retired',
  )
  return (
    <div className={'inspection ' + status}>
      {dismiss && (
        <button className="value-dismiss" aria-label="担当の詳細を閉じる" onClick={dismiss}>
          <X />
        </button>
      )}
      <span className="phase">{label}</span>
      <b>{jobTitle(job)}</b>
      <div className="work-counts">
        <span>
          情報源<b>{job.sources.length}</b>
        </span>
        <span>
          工程<b>{job.steps.length}</b>
        </span>
        <span>
          成果物<b>{job.results.length}</b>
        </span>
      </div>
      {assignment ? (
        <>
          <small>
            {!boardApproved(job) && '設計案 · '}担当工程　{assignment.indices.length}件 / 全
            {job.steps.length}件
          </small>
          <StaffLabel name={assignment.name ?? employee?.name} role={assignment.role} />
          {employee && (
            <small>
              社員ID · {employeeStatus[employee.status]}
              <br />
              <code>{employee.id}</code>
            </small>
          )}
          {assignment.indices.map((i) => (
            <div key={i}>
              <small>
                工程 {i + 1}
                {i === work.activeStep && ' · 稼働中'}
              </small>
              <p>{job.presetId ? productLabel(job.steps[i].instruction) : job.steps[i].instruction}</p>
            </div>
          ))}
        </>
      ) : (
        member && (
          <>
            <small>
              工程 {step + 1} / {job.steps.length}　
              {step === work.activeStep ? '稼働中' : boardApproved(job) ? '担当職務' : '担当の設計案'}
            </small>
            <StaffLabel name={member.name ?? employee?.name} role={member.role} />
            <p>{job.presetId ? productLabel(member.instruction) : member.instruction}</p>
          </>
        )
      )}
      {!!pending.length && <p>未確定　{pending.join('、')}</p>}
      <a href={href(work)}>
        {status === 'review' ? '審議内容を確認' : status === 'draft' ? '要件を確認' : '業務を開く'}{' '}
        <ArrowRight />
      </a>
    </div>
  )
}

function JobsMap({
  jobs,
  directory,
  view,
  focus,
  change,
  board,
}: {
  jobs: Work[]
  directory?: Employee[]
  view: number
  focus?: Cursor
  change: (value: Cursor) => void
  board: () => void
}) {
  const work =
    jobs.find((w) => w.job.id === focus?.id) ??
    jobs.find((w) => w.status === 'running') ??
    jobs.find((w) => w.status === 'review') ??
    jobs[0]
  const step =
    focus?.id === work.job.id
      ? focus.step
      : work.activeStep >= 0
        ? work.activeStep
        : work.job.steps.length
          ? 0
          : -1
  const teams = groupByValue(jobs)
  const firstTeam = teams.find((team) => team.group)
  const [inspectedView, setInspectedView] = useState<number>()
  const inspect = (cursor: Cursor) => {
    change(cursor)
    setInspectedView(view)
  }
  return (
    <div className={firstTeam ? 'work-map value-map' : 'work-map'} data-inspecting={inspectedView === view}>
      <Field hub={false} />
      <div className={'groups view-' + view} key={view}>
        {view === 1 && (
          <button className="root-node" onClick={board} aria-label="経営ボードを開く">
            <Landmark />
            AI経営ボード
            <ChevronRight />
          </button>
        )}
        <div className="branches">
          {teams.map((team) => {
            if (team.group)
              return (
                <ValueTeamPanel
                  key={team.key}
                  team={team}
                  view={view}
                  cursor={{ id: work.job.id, step }}
                  select={inspect}
                  initial={team === firstTeam && !work.job.valueGroup}
                />
              )
            const w = team.items[0]
            const select = (i: number) => inspect({ id: w.job.id, step: i })
            const selected = work.job.id === w.job.id ? step : undefined
            return view === 0 ? (
              <Cells key={w.job.id} work={w} selected={selected} select={select} />
            ) : (
              <section key={w.job.id} className={'lane ' + w.status}>
                <a href={href(w)} title={w.job.presetId ? productLabel(w.job.brief) : w.job.brief}>
                  <span>{jobTitle(w.job)}</span>
                  <ChevronRight />
                </a>
                <div className="steps">
                  {!w.job.steps.length ? (
                    <button aria-pressed={selected === -1} onClick={() => select(-1)}>
                      {w.label}
                    </button>
                  ) : view === 1 ? (
                    w.roles.map(({ role, name, indices, state }) => {
                      const running = indices.includes(w.activeStep)
                      return (
                        <button
                          key={role}
                          className={running ? 'executing' : ''}
                          aria-pressed={selected !== undefined && indices.includes(selected)}
                          onClick={() => select(running ? w.activeStep : indices[0])}
                        >
                          <StaffLabel role={role} name={name} />
                          <small>工程 {indices.map((i) => i + 1).join('・')}</small>
                          {running
                            ? '工程' + (w.activeStep + 1) + ' 稼働中'
                            : state === 'waiting'
                              ? '待機中'
                              : state === 'released'
                                ? '実行用エージェント回収済み'
                                : ''}
                        </button>
                      )
                    })
                  ) : (
                    w.job.steps.map((s, i) => (
                      <button
                        key={i}
                        className={i === w.activeStep ? 'executing' : ''}
                        aria-pressed={selected === i}
                        onClick={() => select(i)}
                      >
                        <small>{String(i + 1).padStart(2, '0')}</small>
                        <StaffLabel role={s.role} name={s.name} />
                      </button>
                    ))
                  )}
                </div>
              </section>
            )
          })}
        </div>
      </div>
      <Inspector
        key={work.job.id + step}
        work={work}
        step={step}
        organization={view === 1}
        directory={directory}
        dismiss={firstTeam ? () => setInspectedView(undefined) : undefined}
      />
    </div>
  )
}

export function Workspace({
  jobs,
  directory,
  agents,
  hayato,
  start,
  runtime,
  data,
  send,
  busy,
  boardOpen,
  rosterOpen,
  headquartersOpen,
  recordSeq,
}: Props) {
  const [tab, setTab] = useState(0)
  const view = boardOpen ? 5 : headquartersOpen ? 4 : rosterOpen ? 3 : tab
  function setView(index: number) {
    if (index === 5) location.hash = 'home/board'
    else if (index === 4) location.hash = 'home/headquarters'
    else if (index === 3) location.hash = 'home/employees'
    else {
      setTab(index)
      if (boardOpen || rosterOpen || headquartersOpen) location.hash = 'home'
    }
  }
  const [focus, change] = useState<Cursor>()
  const full = useRef<HTMLDialogElement>(null)
  const [expanded, expand] = useState(false)
  const contents = (large: boolean) => (
    <>
      <div className="floor-head row">
        <h2 aria-label="AI組織の稼働状況">
          <ChartNetwork />
          AI組織<span>の稼働状況</span>
        </h2>
        <div className="switches" role="group" aria-label="表示切り替え">
          {views.map(([title, Icon], i) => (
            <button key={title} onClick={() => setView(i)} aria-pressed={view === i}>
              <Icon />
              {title}
            </button>
          ))}
        </div>
        <button
          className="square"
          aria-label={large ? '全体表示に戻す' : '組織を拡大'}
          onClick={() => {
            if (large) full.current?.close()
            else {
              expand(true)
              full.current?.showModal()
            }
          }}
        >
          {large ? <Minimize2 /> : <Maximize2 />}
        </button>
      </div>
      {view === 5 && recordSeq ? (
        <LinkedMinute key={recordSeq} seq={recordSeq} data={data} />
      ) : view === 5 ? (
        <BoardRoom jobs={jobs} directory={directory} agents={agents} data={data} send={send} busy={busy} />
      ) : view === 3 || view === 4 ? (
        <EmployeeDirectory
          key={view}
          group={view === 4 ? 'headquarters' : 'employees'}
          jobs={jobs}
          previous={data.state.assignments.filter((j) => j.supersededBy)}
          directory={directory}
          agents={agents}
          hayato={hayato}
          runtime={runtime}
        />
      ) : jobs.length ? (
        <JobsMap
          jobs={jobs}
          view={view}
          focus={focus}
          change={change}
          directory={directory}
          board={() => setView(5)}
        />
      ) : (
        <Empty
          view={view}
          board={() => setView(5)}
          start={() => {
            full.current?.close()
            start()
          }}
        />
      )}
      {view < 3 && (
        <div className="legend">
          {legend.map(([key, title]) => (
            <span key={key} className={'phase ' + key}>
              {title}
            </span>
          ))}
          {jobs.some((w) => w.status === 'blocked') && <span className="phase blocked">接続要確認</span>}
          {jobs.length > 0 && view === 0 && (
            <small>
              {jobs.some((work) => work.job.valueGroup) ? '担当を選ぶと詳細を表示' : '番号は工程順'}
            </small>
          )}
        </div>
      )}
    </>
  )
  return (
    <>
      <section className="panel floor">{!expanded && contents(false)}</section>
      <dialog
        className="floor expanded"
        ref={full}
        aria-label="AI組織の稼働状況"
        onClose={() => expand(false)}
      >
        {expanded && contents(true)}
      </dialog>
    </>
  )
}

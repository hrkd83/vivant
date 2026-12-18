import { useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  CircleCheck,
  ClipboardList,
  Clock3,
  History,
  MessageCircle,
  Network,
  Trash2,
  Undo2,
  Workflow,
} from 'lucide-react'
import { jobTitle, phase, type Assignment, type Dashboard } from '../server/schema'
import { conversations } from '../server/threads'
import type { Props } from './Studio'
import { assignmentView } from './overview'
import { JobCostLabel } from './Costs'
import { threadHref, threadTitle } from './threadList'
import { LegacySchedules, Routine } from './Routine'
import { groupByValue } from './valueGroups'
import { ValueGroupDialog } from './ValueGroupDialog'
import './Jobs.css'

const date = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Tokyo',
})

function JobSummary({ job, duplicate, data }: { job: Assignment; duplicate: boolean; data?: Dashboard }) {
  return (
    <>
      <Workflow />
      <div id={'job-summary-' + job.id}>
        <b title={job.brief}>{jobTitle(job)}</b>
        <small>
          情報源 {job.sources.length}件　·　{job.steps.length}工程　·　成果物 {job.results.length}件
          {duplicate && <span title={job.id}>　#{job.id.slice(0, 8)}</span>}
          {data && <JobCostLabel data={data} job={job} />}
        </small>
      </div>
    </>
  )
}

type Selection = { job: Assignment; thread: string; seq: number }

function MoveDialog({
  selection,
  busy,
  changed,
  pending,
  close,
  move,
}: {
  selection: Selection
  busy: boolean
  changed: boolean
  pending: boolean
  close: () => void
  move: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const { job, thread } = selection
  return (
    <dialog
      className="job-trash-dialog"
      ref={dialog}
      onClose={close}
      aria-labelledby="job-trash-title"
      aria-describedby="job-trash-summary job-trash-effects"
    >
      <h2 id="job-trash-title">
        <Trash2 />
        ごみ箱へ移動しますか？
      </h2>
      <div id="job-trash-summary" className="job-trash-summary">
        <b>{jobTitle(job)}</b>
        <small>
          {phase(job)}　·　{job.steps.length}工程　·　成果物 {job.results.length}件
        </small>
        {thread !== jobTitle(job) && <small>関連スレッド　{thread}</small>}
        <small>業務ID　{job.id}</small>
      </div>
      <p id="job-trash-effects">
        作戦室と業務一覧からこの業務が消え、連絡官の関連スレッドも非表示になります。
        {job.approved && '担当のAI社員は休止します。'}
        {pending && '判断待ちの業務再編案は無効になります。'}
        会話と成果物は残り、ごみ箱からいつでも復元できます。
      </p>
      {changed && <p role="alert">台帳が更新されました。一覧に戻って業務を選び直してください。</p>}
      <div className="actions">
        <button className="link" autoFocus onClick={() => dialog.current?.close()}>
          キャンセル
        </button>
        <button
          className="secondary"
          disabled={busy || changed}
          onClick={() => {
            dialog.current?.close()
            move()
          }}
        >
          <Trash2 />
          ごみ箱へ移動
        </button>
      </div>
    </dialog>
  )
}

export function Jobs({ data, busy, send, trash, previous }: Props & { trash: boolean; previous: boolean }) {
  const [grouping, setGrouping] = useState<string>()
  const groupingJob =
    grouping && data.state.assignments.find((a) => a.id === grouping && !a.presetId && !a.supersededBy)
  const [selection, setSelection] = useState<Selection>()
  const [notice, setNotice] = useState<{ id: string; moved: boolean }>()
  const { assignments, trash: bin = [] } = data.state
  const old = assignments.filter((job) => job.supersededBy)
  const jobs = trash
    ? bin.map(({ job }) => job)
    : previous
      ? old
      : assignments.filter((job) => !job.supersededBy)
  const routines = jobs.filter((job) => !!job.presetId).length
  const threads = new Map(conversations(data.state).map((t) => [t.job?.id, t]))
  const threadNames = new Map(data.state.threads?.map((t) => [t.jobId, t.title]))
  const counts = new Map<string, number>()
  for (const job of jobs) counts.set(jobTitle(job), (counts.get(jobTitle(job)) ?? 0) + 1)
  async function change(action: 'trashJob' | 'restoreJob', id: string) {
    if (await send({ action, target: id })) {
      setNotice({ id, moved: action === 'trashJob' })
    }
  }
  return (
    <div className="job-directory">
      <div className="row title wrap">
        <div>
          <h1>委託業務</h1>
          <small>
            {routines
              ? '人からの委託 ' + (jobs.length - routines) + '件　·　定例業務 ' + routines + '件'
              : (trash ? 'ごみ箱の' : previous ? '再編前の' : '') + jobs.length + '件の業務'}
            　·　成果物 {jobs.reduce((n, a) => n + a.results.length, 0)}件
          </small>
        </div>
        <nav className="job-switch" aria-label="委託業務の表示">
          <a href="#jobs" aria-current={trash || previous ? undefined : 'page'}>
            <ClipboardList />
            業務一覧
          </a>
          {(old.length > 0 || previous) && (
            <a href="#jobs/previous" aria-current={previous ? 'page' : undefined}>
              <History /> 再編前 <span>{old.length}</span>
            </a>
          )}
          <a href="#jobs/trash" aria-current={trash ? 'page' : undefined}>
            <Trash2 />
            ごみ箱 <span>{bin.length}</span>
          </a>
        </nav>
      </div>
      {notice && notice.moved === bin.some(({ job }) => job.id === notice.id) && (
        <div className="job-change" role="status">
          <CircleCheck />
          <span>{notice.moved ? '業務をごみ箱へ移動しました。' : '業務を復元しました。'}</span>
          {notice.moved ? (
            <button className="link" disabled={busy} onClick={() => change('restoreJob', notice.id)}>
              元に戻す
            </button>
          ) : (
            <a href={'#job/' + notice.id}>業務詳細を開く</a>
          )}
        </div>
      )}
      {!jobs.length ? (
        <section className="surface blank">
          {previous ? (
            <>
              <History />
              <h2>再編前の記録はありません</h2>
            </>
          ) : trash ? (
            <>
              <Trash2 />
              <h2>ごみ箱は空です</h2>
            </>
          ) : (
            <>
              <Network />
              <h2>委託した業務はありません</h2>
              <p>連絡官との会話で登録した業務と、その成果物がここに並びます。</p>
              <a href="#liaison">ハヤトに相談</a>
            </>
          )}
        </section>
      ) : trash ? (
        <section className="surface list" aria-label="ごみ箱">
          <header>関連スレッドと成果物、承認状態も一緒に復元できます。業務は自動で実行されません。</header>
          {bin.map(({ job, deletedAt }) => (
            <div className="job-directory-row" key={job.id}>
              <div className="item">
                <JobSummary job={job} duplicate={counts.get(jobTitle(job))! > 1} />
                <span className="chip">{phase(job)}</span>
              </div>
              <div className="job-row-actions">
                <div>
                  {threadNames.get(job.id) && <small>関連スレッド　{threadNames.get(job.id)}</small>}
                  <small>
                    <Clock3 />
                    <time dateTime={deletedAt}>{date.format(new Date(deletedAt))} に移動</time>
                  </small>
                </div>
                <button
                  className="secondary"
                  aria-describedby={'job-summary-' + job.id}
                  disabled={busy}
                  onClick={() => change('restoreJob', job.id)}
                >
                  <Undo2 />
                  復元
                </button>
              </div>
            </div>
          ))}
        </section>
      ) : (
        <section className="surface list" aria-label={previous ? '再編前の業務' : '業務一覧'}>
          {previous && (
            <header>再編前の業務と成果物を参照できます。業務詳細から引き継ぎ先を確認できます。</header>
          )}
          {groupByValue(jobs).map((team) => {
            const rows = team.items.map((job) => {
              const related = threads.get(job.id)!
              const thread = threadTitle(related)
              return (
                <div className="job-directory-row" key={job.id}>
                  <a className="item" href={'#job/' + job.id}>
                    <JobSummary job={job} duplicate={counts.get(jobTitle(job))! > 1} data={data} />
                    <span className="chip">{assignmentView(job, data).label}</span>
                    <ChevronRight />
                  </a>
                  <Routine job={job} data={data} href={threadHref(related.id)} compact />
                  <div className="job-row-actions">
                    <a className="related-conversation" title={thread} href={threadHref(related.id)}>
                      <MessageCircle />
                      <span>関連スレッド</span>
                      <strong>{thread}</strong>
                    </a>
                    {!previous && !job.presetId && (
                      <div className="job-buttons">
                        <button
                          className="job-team"
                          aria-describedby={'job-summary-' + job.id}
                          disabled={busy}
                          onClick={() => setGrouping(job.id)}
                        >
                          <Network />
                          {job.valueGroup ? 'チームを変更' : '提供価値でまとめる'}
                        </button>
                        <button
                          className="job-move"
                          title="ごみ箱へ移動"
                          aria-describedby={'job-summary-' + job.id}
                          disabled={busy}
                          onClick={() => setSelection({ job, thread, seq: data.seq })}
                        >
                          <Trash2 />
                          ごみ箱へ移動
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })
            return team.group ? (
              <details key={team.key} className="jobs-team" open>
                <summary>
                  <Network />
                  <div>
                    <strong>{team.group.title}</strong>
                    <small>{team.group.outcome}</small>
                  </div>
                  <span>{rows.length}業務</span>
                  <ChevronRight />
                </summary>
                {rows}
              </details>
            ) : (
              rows
            )
          })}
        </section>
      )}
      {groupingJob && (
        <ValueGroupDialog
          data={data}
          busy={busy}
          send={send}
          job={groupingJob}
          close={() => setGrouping(undefined)}
        />
      )}
      {!trash && !previous && <LegacySchedules data={data} />}
      {selection && !trash && (
        <MoveDialog
          selection={selection}
          busy={busy}
          changed={selection.seq !== data.seq}
          pending={!!data.state.pendingPortfolio?.portfolio.before.some((j) => j.id === selection.job.id)}
          close={() => setSelection(undefined)}
          move={() => change('trashJob', selection.job.id)}
        />
      )}
    </div>
  )
}

import { useState } from 'react'
import { ChevronRight, FlaskConical, Landmark, UserCheck } from 'lucide-react'
import { boardNames, requiresFactCheck, type BoardRole } from '../server/headquarters'
import type { ReviewProgress } from '../server/board'
import {
  missing,
  type Assignment,
  type BoardDecision,
  type BoardMinute,
  type Step,
  type TrialReport,
} from '../server/schema'
import type { Props } from './Studio'
import { BoardControls, BoardRecord, HumanDecision, TrialInput, mandates, minutesBefore } from './Board'
import { boardApproved, pendingDecision, reviewing, reviewNeeds } from './overview'
import { jobRounds, phaseNames, stageNames, type Tab } from './journey'
import { TrialQuality } from './QualityHistory'
import { TrialEvidence } from './TrialEvidence'
import { AgentRoster } from './AgentRoster'
import { factCheckNote, QualityPlan, workflowCounts } from './WorkflowDiagram'
import { ExecutionModels, hasBranches, ModelChanges } from './ExecutionModels'
import { MediaReview } from './WorkMedia'

const format = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Tokyo',
})
const timestamp = (value: string) => format.format(new Date(value))
const stage = (r: BoardDecision) => (r.stage ? stageNames[r.stage] : '旧審議')
const count = (votes: BoardDecision['votes']) =>
  votes.filter((v) => v.approve).length + ' / ' + Object.keys(boardNames).length
const remedies = {
  none: '',
  redesign: '設計の変更',
  input: '資料の補足',
  measurement: '測定の補足',
  human: '人の判断',
}

function LiveRound({
  review,
  previous = false,
  interrupted = false,
}: {
  review: ReviewProgress
  previous?: boolean
  interrupted?: boolean
}) {
  const voting = review.phase === 'voting'
  return (
    <div className="live-round">
      <div className="row wrap">
        <h3>
          {stageNames[review.stage]}　{review.revision ? '再設計 ' + review.revision + ' 回目' : '初回案'}
        </h3>
        <span className="chip">{previous ? '承認 ' + count(review.votes) : phaseNames[review.phase]}</span>
      </div>
      {!!review.directives.length && (
        <details open={!previous && review.phase === 'redesign'}>
          <summary>前の審議からの改善指示</summary>
          {review.directives.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
        </details>
      )}
      {!!review.steps.length && (
        <details>
          <summary>
            今回の工程　{workflowCounts(review)}　
            {review.steps.map((s) => s.role).join(hasBranches(review.executionPlan) ? '・' : ' → ')}
          </summary>
          {review.steps.map((s, i) => (
            <p key={i}>
              <b>
                {i + 1}　{s.role}　{s.name}
              </b>
              <br />
              {s.instruction}
            </p>
          ))}
        </details>
      )}
      {!!review.steps.length && <QualityPlan factCheck={review.factCheck} />}
      <ExecutionModels executionPlan={review.executionPlan} steps={review.steps} />
      {review.meter && (
        <details>
          <summary>基盤の計測機能を確認済み</summary>
          <p>{review.meter}</p>
        </details>
      )}
      {review.trial && <TrialResult trial={review.trial} showPlan={!review.steps.length} />}
      {review.connection && (
        <p>
          <b>接続設計</b>　{review.connection}
        </p>
      )}
      {review.analysis && (
        <details open={!previous && review.stage === 'pre'}>
          <summary>
            {review.stage === 'post' ? '試行前に確認した条件' : '分析担当がまとめた審議資料'}
          </summary>
          <TrialEvidence text={review.analysis} />
        </details>
      )}
      <div className="seat-grid" aria-label="役員ごとの投票状況">
        {(Object.keys(boardNames) as BoardRole[]).map((role) => {
          const vote = review.votes.find((v) => v.role === role)
          const status = vote
            ? vote.approve
              ? '承認'
              : '保留'
            : interrupted
              ? '票なし'
              : voting
                ? '審議中'
                : '待機'
          return (
            <div key={role} data-status={status}>
              <strong>
                {role} <small>{boardNames[role]}</small>
              </strong>
              <small>{mandates[role]}</small>
              <b>{status}</b>
            </div>
          )
        })}
      </div>
      {review.votes.map((v) => (
        <div key={v.role} className="live-vote">
          <b>
            {v.role}　{v.approve ? '承認' : '保留'}
          </b>
          <p>{v.reason}</p>
          {v.directive && <p className="board-directive">{v.directive}</p>}
        </div>
      ))}
    </div>
  )
}

function TrialResult({
  trial,
  steps,
  showPlan = true,
}: {
  trial: TrialReport
  steps?: Step[]
  showPlan?: boolean
}) {
  return (
    <article className="board-evidence" data-passed={trial.passed}>
      <div className="row wrap">
        <strong>{trial.passed ? '独立検査を通過' : '未達・未確認の条件あり'}</strong>
        <small>{timestamp(trial.at)} JST</small>
      </div>
      {showPlan && trial.factCheck && <small>{factCheckNote(trial.factCheck)}</small>}
      {showPlan && <ExecutionModels executionPlan={trial.executionPlan} steps={steps} />}
      <MediaReview plan={trial.executionPlan} />
      <TrialQuality trial={trial} />
      <TrialEvidence text={trial.evidence} />
      <details>
        <summary>試行の担当と識別情報</summary>
        <small>試行ID　{trial.id}</small>
        <AgentRoster kind="trial" agents={trial.agents} />
      </details>
    </article>
  )
}

function Concerns({ decision }: { decision: BoardDecision }) {
  return (
    <div className="review-concerns">
      {decision.redesignStopped === 'unchanged' && (
        <p>再設計案が保留済みの案と同じだったため、再投票を止めました。</p>
      )}
      {decision.votes
        .filter((v) => !v.approve)
        .map((v) => (
          <div key={v.role}>
            <b>
              {v.role}　{v.name}　{v.remedy && remedies[v.remedy]}
            </b>
            <p>{v.reason}</p>
            {v.directive && <p className="board-directive">改善案　{v.directive}</p>}
            {v.risk && <small>リスク　{v.risk}</small>}
          </div>
        ))}
    </div>
  )
}

type PanelProps = Props & { job: Assignment; tab: Tab; href: string; dirty: boolean }
export function ReviewPanels({ job, tab, href, dirty, ...props }: PanelProps) {
  const { data, busy, send } = props
  const [older, setOlder] = useState<BoardMinute[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const knowledge = data.boardKnowledge
  const minutes = [
    ...new Map([...(knowledge?.minutes ?? []), ...older].map((m) => [m.seq, m])).values(),
  ].sort((a, b) => b.seq - a.seq)
  const active = reviewing(job, data.state.active) ? data.state.active : undefined
  const current = active?.review
  const pending = pendingDecision(job)
  const rounds = jobRounds(job, minutes)
  const prior = [...(active?.previousReviews ?? [])].reverse()
  const trials = [
    ...new Map(
      [current, ...prior, ...rounds].flatMap((r) => (r?.trial ? [[r.trial.id, r.trial] as const] : [])),
    ).values(),
  ]
  function trialSteps(trial: TrialReport) {
    return (
      rounds.find((r) => r.trial?.id === trial.id)?.proposal?.steps ??
      [current, ...prior].find((r) => r?.trial?.id === trial.id)?.steps
    )
  }
  const decisions = rounds.filter((r) => r.human).sort((a, b) => b.human!.at.localeCompare(a.human!.at))
  const ready = !!pending?.proposal && !missing({ ...job, ...pending.proposal }, data.endpoints).length
  const changeBlocked = busy || dirty
  const more =
    minutes.length && minutes.length < (knowledge?.total ?? 0) ? (
      <button
        className="link"
        disabled={loading}
        onClick={async () => {
          setLoading(true)
          try {
            const page = await minutesBefore(minutes.at(-1)!.seq)
            setOlder((prev) => [...prev, ...page])
            setFailed(!page.length)
          } catch {
            setFailed(true)
          } finally {
            setLoading(false)
          }
        }}
      >
        {loading ? '取得中…' : failed ? '過去の記録を再取得' : 'さらに過去の記録を確認'}
      </button>
    ) : null
  const rows = rounds.map((r, index) => {
    const before = rounds[index + 1]
    const changes =
      before?.proposal &&
      r.proposal &&
      JSON.stringify(before.proposal.steps) !== JSON.stringify(r.proposal.steps)
    const checkChanged =
      before?.proposal &&
      r.proposal &&
      requiresFactCheck(before.proposal.factCheck) !== requiresFactCheck(r.proposal.factCheck)
    const roles = (entry: BoardDecision) =>
      entry
        .proposal!.steps.map((s) => s.role)
        .join(hasBranches(entry.proposal?.executionPlan) ? '・' : ' → ')
    return (
      <details className="review-row" key={r.id} open={index === 0 && !active && tab === 'board'}>
        <summary>
          <span>
            {timestamp(r.at)}　{stage(r)}　{r.round && '第' + r.round + '回'}
          </span>
          <b data-held={r.status === 'held'}>
            {r.status === 'held' ? '保留' : '承認'}　{count(r.votes)}
          </b>
        </summary>
        {changes && (
          <p className="review-diff">
            {roles(before) === roles(r)
              ? '同じ職務で担当者または工程の指示を変更しました。'
              : '工程の変更　' + roles(before) + '　から　' + roles(r) + '　へ'}
          </p>
        )}
        {checkChanged && r.proposal && (
          <p className="review-diff">品質確認の変更　{factCheckNote(r.proposal.factCheck)}</p>
        )}
        <ModelChanges before={before?.proposal} after={r.proposal} />
        {r.status === 'held' && <Concerns decision={r} />}
        <details open={index === 0 && r.status === 'approved'}>
          <summary>分析・各役員の判断と根拠</summary>
          <BoardRecord record={r} data={data} />
        </details>
      </details>
    )
  })
  const notice = dirty && (
    <p className="note">業務設計に未保存の変更があります。先に設計案を保存してください。</p>
  )
  return (
    <>
      <section className="surface stack journey-panel" hidden={tab !== 'sandbox'}>
        <h2>
          <FlaskConical />
          サンドボックス
        </h2>
        {notice}
        {job.candidate ? (
          <TrialInput key={job.candidate.decision.id} {...props} job={job} busy={changeBlocked} />
        ) : active ? (
          <a href={href + '/board'}>
            進行中の審議を確認 <ChevronRight />
          </a>
        ) : (
          <p>
            {boardApproved(job)
              ? '試行の結果と通常実行の成果物は別に記録されます。'
              : job.presetId
                ? '経営ボードで開始審議を依頼すると、全員の承認後にVivantが試行資料を用意し、自動で隔離試行へ進みます。'
                : '試行前審議で全員が承認すると、ここで資料を渡して試せます。'}
          </p>
        )}
        {!!trials.length && (
          <>
            <h3>試行の記録　{trials.length}件</h3>
            {trials.map((trial, i) =>
              i === 0 ? (
                <TrialResult key={trial.id} trial={trial} steps={trialSteps(trial)} />
              ) : (
                <details key={trial.id}>
                  <summary>
                    {timestamp(trial.at)}　{trial.passed ? '検査通過' : '要確認'}
                  </summary>
                  <TrialResult trial={trial} steps={trialSteps(trial)} />
                </details>
              ),
            )}
          </>
        )}
        {more}
      </section>
      <section className="surface stack journey-panel" hidden={tab !== 'board'}>
        <h2>
          <Landmark />
          経営ボード
        </h2>
        <ol className="journey-path" aria-label="運用開始までの流れ">
          {['試行前審議', '隔離試行', '試行後審議', '運用開始'].map((label, i) => {
            const pos =
              current?.phase === 'trial' || current?.phase === 'inspection'
                ? 1
                : current?.stage === 'post'
                  ? 2
                  : current?.stage === 'pre'
                    ? 0
                    : job.candidate
                      ? 1
                      : pending?.stage === 'post'
                        ? 2
                        : boardApproved(job)
                          ? 3
                          : 0
            return (
              <li
                key={label}
                aria-current={pos === i ? 'step' : undefined}
                data-done={pos > i || pos === 3}
              >
                {label}
              </li>
            )
          })}
        </ol>
        {notice}
        {active && (
          <div className="live-review">
            {current && (
              <ModelChanges before={prior[0] ?? (job.approved ? job : undefined)} after={current} />
            )}
            {current ? (
              <LiveRound review={current} />
            ) : active.action === 'modelRenewal' ? (
              <p>
                廃止予定の共通モデルの切替を審議しています。
                <a href="#connections">対象モデルと切替履歴を確認</a>
              </p>
            ) : (
              <p>{active.role} が準備しています。</p>
            )}
            {prior.map((r, i) => (
              <details key={i}>
                <summary>
                  第{r.round}回　{stageNames[r.stage]}　承認 {count(r.votes)}
                </summary>
                <LiveRound review={r} previous />
              </details>
            ))}
            {!!active.agents?.length && (
              <details>
                <summary>参加しているAI社員</summary>
                <AgentRoster agents={active.agents} kind="board" />
              </details>
            )}
          </div>
        )}
        {!active && (job.boardError || job.reviewError) && (
          <p role="alert">{job.boardError || job.reviewError}</p>
        )}
        {job.interruptedReview && (
          <details className="live-review">
            <summary>直近の中断記録　{timestamp(job.interruptedReview.at)}　決議は未成立</summary>
            <p>{job.interruptedReview.issue}</p>
            <small>受け取った票と改善指示を表示しています。次の審議に票は持ち越しません。</small>
            {job.interruptedReview.rounds.map((r, i) => (
              <LiveRound key={i} review={r} previous interrupted />
            ))}
          </details>
        )}
        {!data.state.narrative && (
          <a href="#principles">
            企業の原則を登録する
            <ChevronRight />
          </a>
        )}
        {!active && !pending && !job.candidate && !job.boardQueue && (
          <BoardControls {...props} job={job} busy={changeBlocked} ready={!reviewNeeds(job, data).length} />
        )}
        {!active && !rounds.length && !!job.steps.length && !dirty && (
          <QualityPlan factCheck={job.factCheck} />
        )}
        {!active && !rounds.length && (
          <p>
            設計と接続先を分析担当がまとめ、5名が同じ資料で審議します。保留時は改善指示をもとに再設計し、試行前審議から確認します。
          </p>
        )}
        {!!rows.length && (
          <>
            <h3>審議の経緯</h3>
            {rows}
          </>
        )}
        {more}
      </section>
      <section className="surface stack journey-panel" hidden={tab !== 'human'}>
        <h2>
          <UserCheck />
          人間承認
        </h2>
        {pending ? (
          <>
            <p>
              {stage(pending)}で保留　承認 {count(pending.votes)}　
              {job.approved ? '現行チームでの運用を継続します。' : 'まだ業務を開始できません。'}
            </p>
            <Concerns decision={pending} />
            <details>
              <summary>最終案・リスクと審議の詳細</summary>
              <BoardRecord record={pending} data={data} />
            </details>
            {trials[0] && (
              <details>
                <summary>{pending.trial ? '今回の試行結果' : '直近の試行結果（以前の案）'}</summary>
                <TrialResult trial={trials[0]} steps={trialSteps(trials[0])} />
              </details>
            )}
            <HumanDecision
              key={pending.id}
              job={job}
              send={send}
              decision={pending}
              busy={busy}
              ready={ready}
            />
          </>
        ) : (
          <p>
            いま判断が必要な案件はありません。ボードで合意できない場合に、ここで理由を添えて次の対応を選べます。
          </p>
        )}
        {!!decisions.length && (
          <>
            <h3>人による判断の記録</h3>
            {decisions.map((r) => (
              <details key={r.id}>
                <summary>
                  {timestamp(r.human!.at)}　
                  {r.human!.edit
                    ? '設計に戻す'
                    : r.human!.accept
                      ? r.stage
                        ? '再検討を依頼'
                        : '承認'
                      : '見送り'}
                </summary>
                <p>{r.human!.reason}</p>
                <BoardRecord record={r} data={data} />
              </details>
            ))}
          </>
        )}
        {more}
      </section>
    </>
  )
}

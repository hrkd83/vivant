import { useState, type ReactNode } from 'react'
import { ArrowRight, GitMerge, TimerReset } from 'lucide-react'
import type {
  BoardDecision,
  Dashboard,
  PendingPortfolio,
  PortfolioJob,
  PortfolioReport,
} from '../server/schema'
import type { Props } from './Studio'
import { AgentRoster } from './AgentRoster'
import { StaffLabel } from './StaffLabel'
import { revisionNotice } from './QualityHistory'
import { TrialEvidence } from './TrialEvidence'
import { QualityPlan, workflowCounts } from './WorkflowDiagram'
import { decisionFor, ExecutionModels } from './ExecutionModels'
import { boardApproved } from './overview'
import './Portfolio.css'

const status = {
  applied: '再編を反映',
  pending: 'ボード承認済み',
  held: '全員の合意に至らず現体制を維持',
  kept: '現行体制を維持',
  rejected: '再編を見送り',
  failed: '再編を中止・変更なし',
} satisfies Record<PortfolioReport['status'], string>

const timestamp = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  dateStyle: 'medium',
  timeStyle: 'short',
})

type Human = NonNullable<BoardDecision['human']>

function outcome(report: PortfolioReport, human?: Human) {
  if (report.status === 'rejected' && human?.accept !== false) return '比較試行が条件を満たさず変更なし'
  return status[report.status]
}

export function PortfolioJudgment({ human }: { human: Human }) {
  return (
    <div className="portfolio-judgment" data-approved={human.accept}>
      <div className="row wrap">
        <strong>人間の最終判断　{human.accept ? '承認' : '見送り'}</strong>
        <small>
          <time dateTime={human.at}>{timestamp.format(new Date(human.at))} JST</time>
        </small>
      </div>
      <p>理由　{human.reason}</p>
    </div>
  )
}

export function portfolioNotice(data: Dashboard) {
  const route = data.boardRoute
  if (!route) return ''
  const model = data.endpoints.find((e) => e.id === route.executionModel)?.name ?? '業務の実行モデル'
  const router = decisionFor(data, route.executionModel)
  return (
    '週次会議では、企業の原則・経営方針、対象業務の要件・担当・工程・実績、成果の抜粋と議事要旨（週次会議での人の判断理由を含む）を' +
    route.name +
    '（推論強度 ' +
    route.effort +
    '）に共有します。試行前審議を通過した再編案は、' +
    (router ? router + ' が工程ごとに選定したモデル' : model) +
    'に保存済みの入力と資料を再送して隔離試行します。' +
    route.name +
    'の分析担当も入力・参照資料を受け取り、前回と試行の成果、実績を比較します。情報源には再接続しません。'
  )
}

export function PortfolioJobs({ jobs, data }: { jobs: PortfolioJob[]; data?: Dashboard }) {
  return (
    <div className="portfolio-jobs">
      {jobs.map((job, i) => (
        <div key={job.id || i}>
          {data?.state.assignments.some((j) => j.id === job.id) ? (
            <a href={'#job/' + job.id}>{job.title}</a>
          ) : (
            <b>{job.title}</b>
          )}
          <details>
            <summary>{workflowCounts(job)}</summary>
            <ol>
              {job.steps.map((step, index) => (
                <li key={index}>
                  <StaffLabel {...step} />
                  <p>{step.instruction}</p>
                </li>
              ))}
            </ol>
            <QualityPlan factCheck={job.factCheck} />
            <ExecutionModels executionPlan={job.executionPlan} steps={job.steps} />
          </details>
        </div>
      ))}
    </div>
  )
}

export function PortfolioResult({
  report,
  data,
  pending = false,
  human,
  compact,
}: {
  report: PortfolioReport
  data: Dashboard
  pending?: boolean
  human?: Human
  compact?: boolean
}) {
  const { before, after, moves, check } = report
  const applied = report.status === 'applied'
  const proposed = after.some((j) => !before.some((old) => old.id === j.id))
  return (
    <section className="portfolio-result" aria-label="横断点検の結果">
      {!compact && (
        <div className="row wrap">
          <strong data-verdict={report.status}>
            {pending && report.status === 'pending' ? '人間の最終判断待ち' : outcome(report, human)}
          </strong>
          {proposed && (
            <small>
              {applied ? '変更実績' : '提案・未反映'}　{before.length}業務
              <ArrowRight /> {after.length}業務
            </small>
          )}
        </div>
      )}
      {human && <PortfolioJudgment human={human} />}
      {check && !compact && <TrialEvidence text={check} />}
      {proposed && (
        <small>
          独立レビューは再編後も全件必須です。統合するすべての業務で事実照合の省略が承認されている場合に限り、省略を引き継げます。
        </small>
      )}
      <div className="portfolio-compare">
        <div>
          <small>{applied ? '再編前' : '点検対象'}</small>
          <PortfolioJobs jobs={before} data={data} />
        </div>
        {proposed && (
          <div>
            <small>{applied ? '再編後' : '再編案'}</small>
            <PortfolioJobs jobs={after} data={applied ? data : undefined} />
          </div>
        )}
      </div>
      {!!moves.length && (
        <details open={compact}>
          <summary>
            AI社員の{applied || !proposed ? '配置結果' : '配置案'}
            {['続投', '異動', '休止', '新規'].map((s) => {
              const n = moves.filter((move) => move.status === s).length
              return n ? (
                <span key={s}>
                  {s} {n}名
                </span>
              ) : null
            })}
          </summary>
          <dl className="portfolio-staff">
            {moves.map(({ name, employeeId, status, from, to }, i) => (
              <div key={employeeId ?? i}>
                <dt>
                  <b>{name}</b>
                  <span data-move={status}>{status}</span>
                </dt>
                <dd>
                  <span>{from || '―'}</span>
                  <ArrowRight />
                  <span>{to || '―'}</span>
                  {employeeId && (
                    <small>
                      {status === '新規' && !applied ? '試行時のID' : '社員ID'}　<code>{employeeId}</code>
                    </small>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      {!!report.trialAgents?.length && (
        <details>
          <summary>比較試行と検証に参加したAI社員</summary>
          <AgentRoster kind="trial" agents={report.trialAgents} />
        </details>
      )}
    </section>
  )
}

export function PortfolioDecision({ data, busy, send, pending }: Props & { pending: PendingPortfolio }) {
  const [reason, setReason] = useState('')
  const pre = pending.rounds.at(-2)
  const final = pending.rounds.at(-1)
  const unanimous = (round: BoardDecision) =>
    round.status === 'approved' &&
    !round.human &&
    round.votes.length === 5 &&
    round.votes.every((v) => v.approve)
  const approved =
    pending.portfolio.status === 'pending' &&
    pending.portfolio.meetingId === pending.id &&
    pending.groups.length > 0 &&
    pre?.stage === 'pre' &&
    unanimous(pre) &&
    final?.stage === 'post' &&
    unanimous(final) &&
    final.fingerprint === pre.fingerprint &&
    final.trial?.passed === true &&
    final.trial.preId === pre.id &&
    !!final.trial.outputDigest
  function decide(accept: boolean) {
    if (busy || !reason.trim() || (accept && (!approved || !data.boardRoute))) return
    void send(
      {
        action: 'resolvePortfolio',
        decision: pending.id,
        target: pending.target,
        accept,
        reason: reason.trim(),
      },
      true,
    )
  }
  return (
    <section className="board-final" aria-label="業務再編の最終判断">
      <h3>業務再編の最終判断</h3>
      <p>
        {approved
          ? 'ボード5名全員が試行結果を承認しました。あなたが承認すると、試行した案に業務と配置を切り替えます。見送ると現体制を維持します。'
          : '試行後の全員承認を確認できないため切り替えられません。見送りの理由を記録して現体制を維持します。'}
        判断と理由、日時、適用結果を議事録に残します。判断理由も組織ナレッジに保存し、今後の相談や審議で許可済みのモデルが参照します。
      </p>
      {approved && !data.boardRoute && <small>切り替えには審議モデルと実行モデルの接続が必要です。</small>}
      <label>
        判断理由（必須）
        <textarea
          aria-label="横断再編の判断理由"
          rows={3}
          required
          value={reason}
          disabled={busy}
          onChange={(event) => setReason(event.target.value)}
          placeholder={approved ? '承認または見送りの理由を入力' : '見送りの理由を入力'}
        />
      </label>
      <div className="actions">
        <button className="secondary" disabled={busy || !reason.trim()} onClick={() => decide(false)}>
          再編を見送る
        </button>
        {approved && (
          <button
            className="primary"
            disabled={busy || !reason.trim() || !data.boardRoute}
            onClick={() => decide(true)}
          >
            再編を承認して切り替え
          </button>
        )}
      </div>
    </section>
  )
}

export function PortfolioPanel({ data, send, busy, children }: Props & { children?: ReactNode }) {
  const { pendingPortfolio: pending, active, nextPortfolioAt } = data.state
  const running = active?.action === 'reviewPortfolio' || active?.action === 'resolvePortfolio'
  const targets = data.portfolioTargets ?? []
  const byId = new Map(data.state.assignments.map((job) => [job.id, job]))
  const selected = targets.slice(0, 8).flatMap((id) => byId.get(id) ?? [])
  const ready = !!data.boardRoute && targets.length >= 2
  const latest = data.boardKnowledge?.minutes.find((m) => m.portfolio)
  const scheduled = data.portfolioDueAt ?? nextPortfolioAt
  const weekly = data.state.assignments.find((j) => j.presetId === 'weekly')
  const paused = weekly && !boardApproved(weekly)
  const judgment = latest?.rounds.at(-1)?.human
  return (
    <section className="portfolio-panel" aria-label="業務横断の週次会議">
      <div className="row wrap">
        <h3>
          <GitMerge /> 業務横断の週次会議
        </h3>
        {running ? (
          <small role="status">
            {active.role} · {active.action === 'resolvePortfolio' ? '処理中' : '審議中'}
          </small>
        ) : (
          !pending && <small>点検候補 {targets.length} 件</small>
        )}
      </div>
      {running ? (
        <>
          {active.action === 'resolvePortfolio' && active.human && (
            <PortfolioJudgment human={active.human} />
          )}
          <AgentRoster kind="board" agents={active.agents} />
        </>
      ) : pending ? (
        <>
          <a href={'#approvals/' + pending.id}>
            承認一覧で試行結果と審議の経緯を確認 <ArrowRight />
          </a>
          <PortfolioResult report={pending.portfolio} data={data} pending />
          {children}
          <PortfolioDecision key={pending.id} pending={pending} data={data} send={send} busy={busy} />
        </>
      ) : (
        <>
          <p>
            週次会議で業務の統廃合とAI社員の配置転換を検討します。現体制を変えずにサンドボックスで再編案を試し、同じ入力で成果を比較します。試行前後のボード5名全員の賛成と独立検査の合格を経て、あなたが承認した案を適用します。
          </p>
          {weekly && (
            <a href={'#job/' + weekly.id}>
              {paused
                ? '週次の自動点検は停止中です。定例業務の承認状況を確認'
                : '週次の議題と実施予定を確認'}
              <ArrowRight />
            </a>
          )}
          <a href="#approvals">
            承認一覧を開く <ArrowRight />
          </a>
          {!data.boardRoute ? (
            <small>
              横断点検には、<a href="#connections">外部接続</a>
              で審議モデルと組織の実行モデルを有効にしてください。
            </small>
          ) : !ready ? (
            <small>
              {weekly && '定例業務は再編の対象外です。'}
              同じ組織用モデルで承認した業務を2件以上、それぞれ一度実行してください。比較用の入力が残っていない過去の業務は、次の実行が成功すると対象になります。
            </small>
          ) : (
            <>
              <details className="portfolio-selected">
                <summary>今回の対象業務　{selected.length}件</summary>
                <ol>
                  {selected.map((job) => (
                    <li key={job.id}>{job.title ?? job.brief}</li>
                  ))}
                </ol>
              </details>
              <small>
                {portfolioNotice(data)}
                {revisionNotice}
              </small>
              <div className="row wrap">
                <small>
                  {paused
                    ? '手動で横断点検を依頼できます。'
                    : scheduled
                      ? '次回の週次会議　' + timestamp.format(new Date(scheduled)) + ' JST'
                      : '週次会議を待たずに点検できます。'}
                </small>
                <button
                  className="secondary"
                  disabled={busy || running}
                  onClick={() => send({ action: 'reviewPortfolio', target: targets[0] }, true)}
                >
                  <TimerReset /> 横断点検を今すぐ
                </button>
              </div>
            </>
          )}
          {latest?.portfolio && (
            <details key={latest.id} className="portfolio-latest">
              <summary>直近の横断点検　{outcome(latest.portfolio, judgment)}</summary>
              <p>{latest.summary}</p>
              <PortfolioResult report={latest.portfolio} data={data} human={judgment} />
            </details>
          )}
        </>
      )}
    </section>
  )
}

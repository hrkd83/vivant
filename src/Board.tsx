import { webDescription } from '../server/webTools'
import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowRight,
  Boxes,
  ChartNoAxesCombined,
  ChevronDown,
  Check,
  CirclePause,
  Compass,
  FlaskConical,
  Landmark,
  LockKeyhole,
  Network,
  ShieldCheck,
  TimerReset,
} from 'lucide-react'
import { boardNames, headquartersName, vivantPurpose, type BoardRole } from '../server/headquarters'
import {
  missing,
  routes,
  type Assignment,
  type BoardDecision,
  type Dashboard,
  type BoardMinute,
  type BoardPolicy,
} from '../server/schema'
import { appCredentials, readTimeout } from './appRequest'
import { EmployeeFacts, type DirectoryProps } from './EmployeeDirectory'
import { groupMembers } from './employeeGroups'
import type { Props } from './Studio'
import { AgentRoster } from './AgentRoster'
import { boardApproved, legacyHold, needsHuman, pendingDecision, reviewing } from './overview'
import { StaffLabel } from './StaffLabel'
import { PortfolioJobs, PortfolioPanel, PortfolioResult, portfolioNotice } from './Portfolio'
import { TrialQuality, revisionNotice } from './QualityHistory'
import { TrialEvidence } from './TrialEvidence'
import { factCheckNote, QualityPlan, workflowCounts } from './WorkflowDiagram'
import { decisionFor, ExecutionModels, executionModels, ModelChanges } from './ExecutionModels'
import { MediaReview, useWorkAudio } from './WorkMedia'
import { ServiceInput } from './ServiceRunner'
import { RoutineInput } from './Routine'
import './Board.css'

export const mandates = {
  CEO: '目的・提供価値',
  CAIO: 'AI人材・報酬',
  CTO: '基盤・接続・知識資産',
  CFO: '費用・投資効果',
  CRO: 'リスク・信頼',
} as const
export const emblems = {
  CEO: Compass,
  CAIO: Network,
  CTO: Boxes,
  CFO: ChartNoAxesCombined,
  CRO: ShieldCheck,
}
const responsibility: Record<BoardRole, string> = {
  CEO: '移管時はAIチームが求められる成果と品質を再現できるか確かめます。移管後は部門を越えて業務の流れを最初から最後までたどり、工程とチーム編成を見直します。',
  CAIO: 'AI社員の負荷と役割の偏りを調べ、配置や育成を判断します。報酬には評価や推論資源の配分を提案します。',
  CTO: 'VIVANTの実行基盤、接続先、モデルの適合性を確認し、成果物を知識資産として再利用できるか検討します。',
  CFO: 'チームの規模や推論回数、手戻りを踏まえ、移管の効果が投資に見合うかを判断します。',
  CRO: '情報の目的外利用、権限の逸脱、取り消せない操作を防ぐ仕組みを独立して点検します。',
}
const seats = Object.keys(boardNames) as BoardRole[]
const kinds = { launch: '臨時会議', health: '日次点検', improvement: '改善審議' }
function meetingName(record: BoardDecision) {
  const agenda = record.portfolio ? '週次会議' : kinds[record.kind]
  return record.stage === 'pre'
    ? agenda + ' · 試行前審議'
    : record.stage === 'post'
      ? agenda + ' · 試行後審議'
      : agenda
}
function judgmentLabel(record: BoardDecision) {
  if (record.human?.edit) return '修正してから再申請'
  if (!record.human?.accept) return '見送り'
  if (record.portfolio) return '承認'
  return record.stage ? '再検討を依頼' : 'リスクを引き受けて運用を許可'
}
const format = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Asia/Tokyo',
})
function date(at: string) {
  return <time dateTime={at}>{format.format(new Date(at))} JST</time>
}

export function boardNotice(data: Dashboard, modelId?: string, presetId?: Assignment['presetId']) {
  const route = data.boardRoute
  const model = data.endpoints.find((e) => e.id === modelId)?.name
  const usingSol = route && route.executionModel === modelId
  const router = decisionFor(data, modelId)
  return (
    '経営会議には' +
    (usingSol
      ? route.name + '（推論強度 ' + route.effort + '）'
      : model
        ? '実行モデルの' + model
        : '業務の実行モデル') +
    'を使い、企業の原則、経営方針、組織の集計値、業務の要件・工程・稼働実績、接続候補の表示名、関連する議事要旨を共有します。' +
    (data.state.assignments.some((j) => j.presetId === 'daily')
      ? '日次の自動点検には「業務改善ボード会議」の承認と、当日の議題の品質確認が必要です。'
      : '運用開始後は24時間ごとに点検します。') +
    '改善案の隔離試行では、保存した入力・参照資料と成果を各工程と分析担当のモデルに送り、検査結果を5名が審議します。' +
    (router
      ? router +
        ' に設計情報・評価・改善指示・集計実績と候補を渡して、工程別のモデルと推論強度を選びます。業務デザイナーは候補を比較し、分類・分岐や補助モデルの利用を設計します。変更時も試行・再審議します。'
      : '') +
    (presetId
      ? '定例業務はAIシオリの事実照合とAIリツの独立レビューが必須です。'
      : '独立レビューは全件必須です。事実照合は、業務デザイナーが事実に依存しない創作と判断した場合だけ省略できます。') +
    revisionNotice +
    (usingSol && (!presetId || presetId === 'weekly') ? portfolioNotice(data) : '')
  )
}

function PrinciplesNeeded({ queued = false }: { queued?: boolean }) {
  return (
    <p className="note">
      {queued ? '審議の依頼は保存しました。' : '審議には企業の原則が必要です。'}
      作戦室の<a href="#principles">「企業の原則」</a>を登録してください。
      {queued && '登録後、自動で審議を始めます。'}
    </p>
  )
}

export function BoardRoom({ jobs, directory, agents, data, send, busy }: DirectoryProps & Props) {
  const [selected, select] = useState<BoardRole>()
  const members = groupMembers(directory ?? [], 'board')
  const selectedMember = members.find((employee) => employee.role === selected)
  const { narrative, pendingPortfolio: pending } = data.state
  const daily = data.state.assignments.find((j) => j.presetId === 'daily')
  const paused = daily && !boardApproved(daily)
  const priority =
    pending || ['reviewPortfolio', 'resolvePortfolio'].includes(data.state.active?.action ?? '')
  const panel = (
    <PortfolioPanel data={data} send={send} busy={busy}>
      {pending && (
        <div className="board-report">
          {pending.rounds.map((record) => (
            <details key={record.id}>
              <summary>
                第{record.round}回　{meetingName(record)}　賛成{' '}
                {record.votes.filter((v) => v.approve).length} / {seats.length}
              </summary>
              <BoardRecord record={record} data={data} />
            </details>
          ))}
        </div>
      )}
    </PortfolioPanel>
  )
  const cases = jobs.filter(
    ({ job, status }) =>
      job.board ||
      job.candidate ||
      job.lastReview ||
      job.improvementFollowUp ||
      job.boardError ||
      job.boardHistory?.length ||
      status === 'review',
  )
  cases.sort(
    (a, b) =>
      Number(needsHuman(b.job)) - Number(needsHuman(a.job)) ||
      Number(boardApproved(a.job)) - Number(boardApproved(b.job)),
  )
  return (
    <section className="board-room" aria-label="AI経営ボード">
      <div className="row wrap">
        <h2>
          <Landmark />
          AI経営ボード
        </h2>
        {data.boardRoute && (
          <small>
            Foundryでの審議　{data.boardRoute.name}（推論強度 {data.boardRoute.effort}）
          </small>
        )}
      </div>
      {priority && panel}
      <div className="board-purpose">
        <h3>
          VIVANTの目的 <LockKeyhole aria-label="編集不可" />
        </h3>
        <p>{vivantPurpose}</p>
      </div>
      <div className="board-seats">
        {seats.map((role) => {
          const Icon = emblems[role]
          const member = members.find((e) => e.role === role)
          const active = member && agents?.some((a) => a.employeeId === member.id && a.state !== 'released')
          return (
            <button
              key={role}
              data-active={!!active}
              aria-pressed={selected === role}
              onClick={() => select(selected === role ? undefined : role)}
            >
              <b>
                <Icon />
                {role}
              </b>
              <strong>{member?.name ?? boardNames[role]}</strong>
              <small>{mandates[role]}</small>
              {active ? <small>審議中</small> : member?.status !== 'active' && <small>在籍未確認</small>}
            </button>
          )
        })}
      </div>
      <p aria-live="polite">
        {selected ? (
          <>
            <b>
              {selected}　{selectedMember?.name ?? boardNames[selected]}
            </b>
            　{responsibility[selected]}
          </>
        ) : (
          <>
            {headquartersName('分析担当')}
            が運用実績を報告し、ボードが改善の要否を判断します。改善は業務・組織デザイナーに依頼し、再審議します。
          </>
        )}
      </p>
      {selected && selectedMember && (
        <details className="directory-entry board-member" key={selectedMember.id}>
          <summary>
            <span>{selectedMember.name ?? boardNames[selected]}の社員情報・実行環境</span>
            <ChevronDown aria-hidden />
          </summary>
          <EmployeeFacts
            employee={selectedMember}
            agents={agents}
            runtime={data.runtime}
            unit="VIVANT本部 · 経営ボード"
            duty={mandates[selected]}
            dutyTitle="審議の責任範囲"
          />
        </details>
      )}
      {narrative ? (
        <p className="board-principle">
          <a href="#principles">企業の原則 ・ 第{narrative.version}版</a>
          {selected ? (
            <>
              <b>　{selected}の判断指針</b>
              <br />
              {narrative.principles[selected]}
            </>
          ) : (
            '　各役職を選ぶと判断指針を確認できます。'
          )}
        </p>
      ) : (
        <PrinciplesNeeded queued={jobs.some(({ job }) => job.boardQueue === 'launch')} />
      )}
      {!priority && panel}
      <BoardLibrary data={data} />
      <h3>業務ごとの開始審議と日次点検</h3>
      {daily && (
        <a href={'#job/' + daily.id}>
          {paused ? '日次の自動点検は停止中です。定例業務の承認状況を確認' : '日次の議題と実施予定を確認'}
          <ArrowRight />
        </a>
      )}
      <p>
        新規の委託と日次の改善案は、試行前に設計を、試行後に結果を確認します。両方で{seats.length}
        名全員が承認した案だけを運用に移します。改善案を保留しても現行業務は継続します。
      </p>
      <small>
        {headquartersName('独立レビュー担当')}
        の独立レビューは全件必須です。事実を含む業務や判断が曖昧な業務では、
        {headquartersName('ファクトチェッカー')}の事実照合にも合格する必要があります。
      </small>
      {cases.length === 0 && <small>審議対象の業務はまだありません。</small>}
      {cases.map(({ job, label }) => (
        <a key={job.id} className="board-case" href={'#job/' + job.id}>
          <span data-approved={boardApproved(job)}>{label}</span>
          <strong>{job.title || job.brief}</strong>
          <small>
            {job.candidate ? (
              <>試行許可　{date(job.candidate.decision.at)}</>
            ) : !paused && job.nextReviewAt && boardApproved(job) ? (
              <>次回の点検予定　{date(job.nextReviewAt)}</>
            ) : (
              job.board && <>前回審議　{date(job.board.at)}</>
            )}
          </small>
          <ArrowRight />
        </a>
      ))}
    </section>
  )
}

const meetings = { launch: '新規委託', regular: '日次点検', human: '個別の最終判断' }
const policies = { keep: '維持', adopt: '採択', revise: '改定', retire: '撤回' }

function Policy({ policy }: { policy: BoardPolicy }) {
  return (
    <div className="board-policy">
      <div className="row wrap">
        <b>
          {policy.role} ・ 第{policy.version}版　{policy.active ? '有効' : '撤回'}
        </b>
        <small>{date(policy.at)}</small>
      </div>
      <p>{policy.principle}</p>
      <small>理由　{policy.why}</small>
      <small>
        会議ID　<code>{policy.meeting}</code>
      </small>
    </div>
  )
}

const relationLabel = {
  prior: '前回の判断',
  proposal: '元の審議',
  decision: '人の最終判断',
  review: 'その後の点検',
} as const

export function Minute({
  minute,
  data,
  linked = false,
}: {
  minute: BoardMinute
  data: Dashboard
  linked?: boolean
}) {
  const boardHref = '#home/board/'
  const [expanded, setExpanded] = useState(linked)
  const { id, at, kind, title, seq, summary, rounds, references, policy, portfolio } = minute
  const judgment = rounds.at(-1)?.human
  const last = rounds.at(-1)
  return (
    <details className="board-minute" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        記録 #{seq}
        {'　'}
        {portfolio
          ? kind === 'human'
            ? '業務再編の最終判断' + (judgment ? (judgment.accept ? ' · 承認' : ' · 見送り') : '')
            : '業務横断の週次会議'
          : meetings[kind] +
            (kind === 'human' && last
              ? ' · ' + judgmentLabel(last)
              : last?.stage === 'pre'
                ? ' · 試行前審議'
                : last?.stage === 'post'
                  ? ' · 試行後審議'
                  : '')}
        {'　'}
        {date(at)}　{title}
      </summary>
      {expanded && (
        <div className="board-report">
          <small>
            {!linked && (
              <>
                <a href={boardHref + seq}>記録 #{seq} を開く</a>　
              </>
            )}
            会議ID　<code>{id}</code>
            {portfolio?.meetingId && portfolio.meetingId !== id && (
              <>
                　元の週次会議ID　<code>{portfolio.meetingId}</code>
              </>
            )}
          </small>
          {minute.related?.length ? (
            <nav aria-label="関連する組織ナレッジ" className="row wrap">
              {minute.related.map((link) => (
                <a key={link.relation + link.seq} href={boardHref + link.seq} title={link.title}>
                  {relationLabel[link.relation]}　記録 #{link.seq}
                </a>
              ))}
            </nav>
          ) : null}
          <p>{summary}</p>
          {portfolio && <PortfolioResult report={portfolio} data={data} human={judgment} />}
          {references.length > 0 && (
            <details>
              <summary>参考にした経営方針　{references.length}件</summary>
              {references.map((item) => (
                <Policy policy={item} key={item.role + item.version} />
              ))}
            </details>
          )}
          {policy && (
            <div>
              <h3>経営方針の決議</h3>
              <Policy policy={policy} />
            </div>
          )}
          {!policy && kind === 'regular' && <small>この会議で経営方針の変更はありません。</small>}
          {rounds.map((record, i) => (
            <BoardRecord key={record.id} record={record} data={data} previous={rounds[i - 1]} />
          ))}
        </div>
      )}
    </details>
  )
}

export async function minutesBefore(cursor: number) {
  const response = await fetch('/api/board?before=' + cursor, {
    headers: { 'X-Vivant': 'local' },
    credentials: appCredentials(),
    signal: AbortSignal.timeout(readTimeout),
    cache: 'no-store',
    redirect: 'error',
  })
  if (!response.ok) throw Error()
  const page: NonNullable<Dashboard['boardKnowledge']> = await response.json()
  if (
    !Array.isArray(page.minutes) ||
    page.minutes.some(
      (m, i) => !Number.isSafeInteger(m.seq) || m.seq >= (i ? page.minutes[i - 1].seq : cursor),
    )
  )
    throw Error()
  return page.minutes
}

export function LinkedMinute({ data, seq }: { data: Dashboard; seq: number }) {
  const known = data.boardKnowledge?.minutes.find((m) => m.seq === seq)
  const [older, setOlder] = useState<BoardMinute | null>()
  const total = data.boardKnowledge?.total
  useEffect(() => {
    if (known) return
    let stopped = false
    setOlder(undefined)
    // The reader may have lost access to a cited job. Never substitute an adjacent meeting.
    void minutesBefore(seq + 1)
      .then((page) => {
        if (!stopped) setOlder(page.find((m) => m.seq === seq) ?? null)
      })
      .catch(() => {
        if (!stopped) setOlder(null)
      })
    return () => {
      stopped = true
    }
  }, [seq, !!known, total])
  const minute = known ?? older
  return (
    <section className="board-room" aria-label="組織ナレッジ">
      <div className="row wrap">
        <h2>組織ナレッジ</h2>
        <a href="#home/board">経営ボードに戻る</a>
      </div>
      <div className="board-library">
        {minute ? (
          <Minute minute={minute} data={data} linked />
        ) : minute === null ? (
          <p role="alert">記録 #{seq} を確認できません。経営ボードの議事録をご確認ください。</p>
        ) : (
          <p role="status">記録 #{seq} を取得中…</p>
        )}
      </div>
    </section>
  )
}

function Minutes({ data }: { data: Dashboard }) {
  const [older, setOlder] = useState<BoardMinute[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const { minutes, total } = data.boardKnowledge!
  const list = [...minutes, ...older]
  const cursor = list.at(-1)?.seq
  async function more() {
    if (loading || cursor === undefined) return
    setLoading(true)
    setFailed(false)
    try {
      const page = await minutesBefore(cursor)
      if (!page.length) throw Error()
      setOlder((prev) => [...prev, ...page])
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      {!list.length && <small>会議が終わると、議事録がここに残ります。</small>}
      {list.map((minute) => (
        <Minute key={minute.id} minute={minute} data={data} />
      ))}
      {failed && <p role="alert">議事録を取得できませんでした。再度お試しください。</p>}
      {cursor !== undefined && list.length < total && (
        <button className="link" disabled={loading} onClick={more}>
          {loading ? '読み込み中…' : '過去の議事録をさらに表示'}　{list.length} / {total}
        </button>
      )}
    </>
  )
}

function BoardLibrary({ data }: { data: Dashboard }) {
  const knowledge = data.boardKnowledge
  if (!knowledge) return <small>経営方針と議事録を取得できていません。</small>
  const { policies, minutes, total } = knowledge
  return (
    <section className="board-library" aria-label="経営方針と議事録">
      <h3>組織ナレッジ</h3>
      <p>
        日次点検と週次会議の議事録には、改善案や各役員の投票、人間の判断とその理由を残します。ハヤトと本部のメンバーは関連する記録を参照し、次の提案や審議に生かします。
      </p>
      <details>
        <summary aria-label="経営方針">経営方針　{policies.filter((p) => p.active).length}件有効</summary>
        <p>
          日次点検の最終審議で全員が業務を承認し、方針案も全員が支持した場合に採択・改定・撤回します。業務と方針の投票は別々に記録します。
        </p>
        {policies.length === 0 && <small>決議された経営方針はまだありません。</small>}
        {policies.map((p) => (
          <Policy policy={p} key={p.role + p.version} />
        ))}
      </details>
      <details>
        <summary aria-label="議事録">議事録　{total}件</summary>
        <Minutes key={JSON.stringify([minutes.map((m) => m.seq), total])} data={data} />
      </details>
    </section>
  )
}

function Proposal({
  proposal,
  data,
}: {
  proposal: NonNullable<BoardDecision['proposal']>
  data: Dashboard
}) {
  return (
    <div className="board-proposal">
      <ol>
        {proposal.steps.map((step, index) => (
          <li key={index}>
            <StaffLabel {...step} />
            <p>{step.instruction}</p>
          </li>
        ))}
      </ol>
      {proposal.sources.map((source, index) => (
        <div key={index}>
          <b>{source.name}</b>　{source.route === 'manual' ? '入力資料' : routes[source.route]}
          {source.endpoint && (
            <> ・ {data.endpoints.find((e) => e.id === source.endpoint)?.name ?? '登録を確認できません'}</>
          )}
          <p>
            {[webDescription(source.endpoint, source.operation), source.scope].filter(Boolean).join('　')}
          </p>
        </div>
      ))}
    </div>
  )
}

function FinalProposal({ record, data }: { record: BoardDecision; data: Dashboard }) {
  const { risks, proposal, human } = record
  return (
    <div className="board-escalation">
      {!!risks?.length && <h3>残るリスクと対策</h3>}
      {risks?.map(({ role, risk, mitigation }) => (
        <div key={role}>
          <StaffLabel name={record.votes.find((v) => v.role === role)?.name} role={role} />
          <p>
            <b>リスク</b>　{risk}
          </p>
          <p>
            <b>対策</b>　{mitigation}
          </p>
        </div>
      ))}
      {proposal && (
        <div>
          <h3>最終案の工程と接続先　{workflowCounts(proposal)}</h3>
          <Proposal proposal={proposal} data={data} />
        </div>
      )}
      {human && !record.portfolio && (
        <div>
          <h3>
            人間の最終判断　
            {judgmentLabel(record)}
          </h3>
          <p>{human.reason}</p>
          <small>{date(human.at)}</small>
        </div>
      )}
    </div>
  )
}

export function BoardRecord({
  record,
  data,
  previous,
}: {
  record: BoardDecision
  data: Dashboard
  previous?: BoardDecision
}) {
  const { analysis, metrics, directives, connection, changes, agents, votes, status, round, risks } = record
  const policy = record.policyProposal
  const votePolicy = policy && policy.action !== 'keep'
  return (
    <div className="board-record" data-stage={record.stage}>
      <div className="row wrap">
        <strong>
          {round && '第' + round + '回　'}
          {meetingName(record)}　{date(record.at)}
        </strong>
        <span className="board-count" data-approved={status === 'approved'}>
          {status === 'approved' ? '全員承認' : '保留'}　{votes.filter((v) => v.approve).length} /{' '}
          {seats.length}
        </span>
      </div>
      {record.proposal && <QualityPlan factCheck={record.proposal.factCheck} />}
      <ModelChanges before={previous?.proposal} after={record.proposal} />
      <ExecutionModels
        executionPlan={record.trial?.executionPlan ?? record.proposal?.executionPlan}
        steps={record.proposal?.steps}
      />
      <MediaReview plan={record.trial?.executionPlan ?? record.proposal?.executionPlan} />
      {record.trial && (
        <section className="board-evidence" aria-label="隔離試行の結果" data-passed={record.trial.passed}>
          <div className="row wrap">
            <h3>
              <FlaskConical /> 隔離試行 {record.trial.attempt}回目
            </h3>
            <strong>{record.trial.passed ? '独立検査を通過' : '未達・未確認の条件あり'}</strong>
          </div>
          {record.trial.factCheck && !record.proposal && (
            <small>{factCheckNote(record.trial.factCheck)}</small>
          )}
          {record.portfolio && !!record.trial.portfolioChecks?.length && (
            <details>
              <summary>比較試行での事実照合と実行モデル　{record.trial.portfolioChecks.length}業務</summary>
              {record.trial.portfolioChecks.map(({ id, factCheck, executionPlan }, i) => {
                const plan = record.portfolio?.plans.find((p) => p.id === id)
                return (
                  <div key={id}>
                    <small>
                      <b>{plan?.title ?? '対象業務 ' + (i + 1)}</b>　{factCheckNote(factCheck)}
                    </small>
                    <ExecutionModels executionPlan={executionPlan} steps={plan?.steps} />
                  </div>
                )
              })}
            </details>
          )}
          <TrialQuality trial={record.trial} plans={record.portfolio?.plans} />
          <TrialEvidence text={record.trial.evidence} />
          <details>
            <summary>試行の識別情報と実行記録</summary>
            <small>検査日時　{date(record.trial.at)}</small>
            <small>
              試行前の決議ID　<code>{record.trial.preId}</code>
            </small>
            <small>
              試行ID　<code>{record.trial.id}</code>
            </small>
            <small>
              検証記録のハッシュ　<code>{record.trial.digest}</code>
            </small>
            {record.trial.outputDigest && (
              <small>
                試行成果のハッシュ　<code>{record.trial.outputDigest}</code>
              </small>
            )}
            <AgentRoster kind="trial" agents={record.trial.agents} />
          </details>
        </section>
      )}
      {record.meter && (
        <details>
          <summary>基盤の計測機能の確認結果</summary>
          <p>{record.meter}</p>
        </details>
      )}
      {record.charter && <small>審議で参照した企業の原則　第{record.charter}版</small>}
      {connection && (
        <p>
          <b>{headquartersName('接続設計担当')} ・ 接続設計</b>　{connection}
        </p>
      )}
      {analysis && analysis !== record.trial?.evidence && (
        <p>
          <b>{headquartersName('分析担当')} ・ 分析</b>　{analysis}
        </p>
      )}
      {record.portfolio && (
        <>
          <p>
            <b>{headquartersName('業務デザイナー')} ・ 業務設計</b>　{record.portfolio.design}
          </p>
          <p>
            <b>{headquartersName('組織デザイナー')} ・ 組織設計</b>　{record.portfolio.staffing}
          </p>
          {!!record.portfolio.plans.length && (
            <details>
              <summary>審議した再編案　{record.portfolio.plans.length}業務</summary>
              <PortfolioJobs jobs={record.portfolio.plans} />
            </details>
          )}
        </>
      )}
      {policy && (
        <div className="board-policy">
          <h3>
            {policy.role} ・ 経営方針の{policies[policy.action]}案
          </h3>
          <p>{policy.principle}</p>
          <small>理由　{policy.why}</small>
          {votePolicy && (
            <small>
              方針案への支持　{votes.filter((v) => v.supportPolicy).length} / {seats.length}名
            </small>
          )}
        </div>
      )}
      {record.period && (
        <div>
          <b>前回決議以降</b>　{date(record.period.since)} から
          <p>
            完了 {record.period.runs}件　失敗 {record.period.failed}件　推論 {record.period.turns}回
          </p>
          {!record.period.runs && <small>完了した業務がないため、成果への効果は未確認です。</small>}
        </div>
      )}
      <small>
        {record.portfolio ? '対象業務の累計' : 'この業務の累計'}　完了 {metrics.runs}件　失敗{' '}
        {metrics.failed}件　推論 {metrics.turns}回　AI社員 {metrics.employees}名
      </small>
      <ul className="board-votes">
        {votes.map((vote) => (
          <li key={vote.role} data-approved={vote.approve}>
            <div>
              <StaffLabel role={vote.role} name={vote.name} />
              <small>{mandates[vote.role]}</small>
            </div>
            <span className="board-ballot">
              {vote.approve ? <Check /> : <CirclePause />}
              {vote.approve ? '承認' : '保留'}
            </span>
            <div>
              <p>{vote.reason}</p>
              {vote.risk && !risks?.length && <p>リスク　{vote.risk}</p>}
              {vote.directive && <p className="board-directive">指示　{vote.directive}</p>}
              {votePolicy && (
                <small>
                  経営方針案　
                  {vote.supportPolicy === undefined ? '未表明' : vote.supportPolicy ? '支持' : '不支持'}
                </small>
              )}
            </div>
          </li>
        ))}
      </ul>
      {record.kind === 'improvement' && !!directives?.length && (
        <div>
          <h3>デザイナーへの改善指示</h3>
          {directives.map((line, index) => (
            <TrialEvidence key={index} text={line} />
          ))}
        </div>
      )}
      {(!!risks?.length || (!!record.human && !record.portfolio)) && (
        <FinalProposal record={record} data={data} />
      )}
      {record.proposal && !risks?.length && !record.human && (
        <details>
          <summary>
            {record.stage === 'pre'
              ? '審議した試行案'
              : record.kind === 'improvement'
                ? status === 'approved'
                  ? '採用した改善案'
                  : '保留中の改善案'
                : '審議した業務案'}
            　{workflowCounts(record.proposal)} ・ 情報源 {record.proposal.sources.length}件
          </summary>
          <Proposal proposal={record.proposal} data={data} />
        </details>
      )}
      {!!changes?.length && !record.proposal && (
        <details>
          <summary>
            {status === 'approved' ? '採用した改善案' : '保留中の改善案'}　{changes.length}工程
          </summary>
          <ol className="job-process">
            {changes.map((step, index) => (
              <li key={index}>
                <StaffLabel {...step} />
                <p>{step.instruction}</p>
              </li>
            ))}
          </ol>
        </details>
      )}
      {!!agents.length && (
        <details>
          <summary>参加したAI社員と実行記録</summary>
          <AgentRoster agents={agents} kind="board" />
        </details>
      )}
    </div>
  )
}

function ApprovalSteps({ decision }: { decision: BoardDecision }) {
  const after = decision.stage === 'post'
  const approved = decision.status === 'approved'
  const stopped = !approved
  const current = after ? (approved ? 3 : 2) : approved ? 1 : 0
  return (
    <ol className="board-phases" aria-label="運用開始までの流れ">
      {['試行前審議', '隔離試行', '試行後審議', '運用開始'].map((label, i) => (
        <li
          key={label}
          data-complete={i < current || (i === 3 && current === 3)}
          data-held={stopped && i === current}
          aria-current={current === i ? 'step' : undefined}
        >
          <span>{i < current || (i === 3 && current === 3) ? <Check aria-label="完了" /> : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  )
}

function TrialRecords({ decision, data }: { decision: BoardDecision; data: Dashboard }) {
  const records = data.boardKnowledge?.minutes
  const sequence = (id?: string) =>
    records?.find((m) => m.kind !== 'human' && m.rounds.some((r) => r.id === id))?.seq
  const pre = sequence(decision.trial?.preId)
  const post = sequence(decision.id)
  return (
    <nav className="row wrap board-record-links" aria-label="試行の議事録">
      {pre && pre !== post && <a href={'#home/board/' + pre}>試行前審議の議事録 #{pre}</a>}
      {post && (
        <a href={'#home/board/' + post}>
          {pre === post ? '試行前後の審議の議事録' : '試行後審議の議事録'} #{post}
        </a>
      )}
      {(!pre || !post) && <a href="#home/board">経営ボードで過去の議事録を探す</a>}
    </nav>
  )
}

export function BoardReport({
  job,
  data,
  children,
}: {
  job: Assignment
  data: Dashboard
  children?: ReactNode
}) {
  const { board, candidate, lastReview, boardError, nextReviewAt } = job
  const latest = candidate?.decision ?? lastReview ?? board
  const boardHistory = job.boardHistory?.filter(
    (record) => record.id !== latest?.id && record.id !== board?.id,
  )
  const active = data.state.active
  const processing = reviewing(job, active)
  const daily = data.state.assignments.find((j) => j.presetId === 'daily')
  return (
    <section className="board-report" aria-label="経営ボードの審議">
      <div className="row wrap">
        <h2>
          <Landmark />
          AI経営ボード
        </h2>
        {boardApproved(job) && nextReviewAt && (
          <small>
            <TimerReset />
            {daily && !boardApproved(daily) ? (
              <a href={'#job/' + daily.id}>日次の自動点検は停止中</a>
            ) : (
              <>次回の点検予定　{date(nextReviewAt)}</>
            )}
          </small>
        )}
      </div>
      {!processing && !job.supersededBy && latest?.stage && latest.stage !== 'monitor' && (
        <ApprovalSteps decision={latest} />
      )}
      {!processing && latest?.trial && <TrialRecords decision={latest} data={data} />}
      {processing && (
        <div role="status">
          <p>
            {active?.action === 'modelRenewal'
              ? '廃止予定の共通モデルの切替を審議しています。'
              : active?.action === 'approve'
                ? job.presetId
                  ? '定例業務の審議と隔離試行の状況は連絡官の「経営ボード」で確認できます。'
                  : '提案した設計で隔離試行に進めるか審議しています。'
                : active?.action === 'trial'
                  ? '候補チームの隔離試行と審議を進めています。'
                  : active?.action === 'reviewBoard'
                    ? '日次点検でこの業務の運用を見直しています。'
                    : active?.action === 'reviewPortfolio'
                      ? '週次会議で業務横断の再編を検討しています。'
                      : '業務再編の最終判断を処理しています。'}
          </p>
          {active?.role && <small>処理中　{active.role}</small>}
          {active?.action === 'modelRenewal' && <a href="#connections">対象モデルと切替履歴を確認</a>}
          <AgentRoster
            agents={active?.agents}
            kind={
              active?.action === 'trial' || /試行|独立検査/.test(active?.role ?? '') ? 'trial' : 'board'
            }
          />
        </div>
      )}
      {job.presetApproval && !job.board && boardApproved(job) && !processing && (
        <p className="note">
          標準設計で承認済みです。導入時の投票はありません。運用後の改善案は隔離試行の前後に経営ボードが審議します。
        </p>
      )}
      {!processing && boardError && (
        <p className="note" role="alert">
          {boardError}
        </p>
      )}
      {!processing && job.reviewError && (
        <p className="note" role="alert">
          {job.reviewError}
          {boardApproved(job) &&
            !job.supersededBy &&
            '現行チームで業務を続けながら、「経営ボード」で再点検を依頼できます。'}
        </p>
      )}
      {!data.state.narrative && <PrinciplesNeeded queued={job.boardQueue === 'launch'} />}
      {!processing && job.boardQueue && data.state.narrative && (
        <p role="status">
          {job.boardQueue === 'start'
            ? '全員が承認し、初回の実行を待っています。'
            : '審議を受け付けました。まもなく開始します。'}
        </p>
      )}
      {!processing && job.improvementFollowUp && (
        <div className="note">
          <strong>現行版の継続を全員が承認</strong>
          <p>
            改善案は
            {job.improvementFollowUp.decision.trial?.remedy === 'measurement' ? '比較計測' : '照合資料'}
            が不足したため適用していません。
            新しい実績が品質確認を通過した後の日次点検で、改善の必要性を改めて判断します。手動の承認操作は不要です。
          </p>
          <TrialRecords decision={job.improvementFollowUp.decision} data={data} />
          <details>
            <summary>前回の改善案と指摘を確認　{date(job.improvementFollowUp.decision.at)}</summary>
            <BoardRecord record={job.improvementFollowUp.decision} data={data} />
          </details>
        </div>
      )}
      {!processing && needsHuman(job) && (
        <p className="note">
          {boardApproved(job)
            ? '改善案は保留です。現行のチームは引き続き運用できます。'
            : '業務の移管は保留です。'}
          審議の理由と残るリスクを確認し、判断を記録してください。
        </p>
      )}
      {!processing && candidate && (
        <p role="status">
          {candidate.periodic
            ? '改善案の試行が許可されました。現行のチームで業務を続けられます。'
            : '試行前審議を通過しました。まだ業務は移管されていません。'}
          {!children &&
            (job.presetId
              ? '「サンドボックス」から自動で用意した資料で試行できます。'
              : '「サンドボックス」から試行用の資料を渡してください。')}
        </p>
      )}
      {!processing &&
        !candidate &&
        !job.supersededBy &&
        !boardApproved(job) &&
        !needsHuman(job) &&
        !job.boardQueue && (
          <p>
            {legacyHold(job)
              ? 'この案は二段階審議の導入前に保留されました。「業務設計」で試行前審議を依頼してください。'
              : latest?.human?.accept === false
                ? 'この提案は見送りになりました。'
                : job.approved
                  ? 'この業務には経営ボードの審議が必要です。'
                  : ''}
            隔離試行の前後にボード全{seats.length}名の承認が必要です。
          </p>
        )}
      {children}
      {latest && latest.id !== board?.id && <BoardRecord record={latest} previous={board} data={data} />}
      {board &&
        (latest?.id !== board.id ? (
          <details>
            <summary>
              {boardApproved(job) ? '現行版の決議' : '前回の記録'}　{date(board.at)}
            </summary>
            <BoardRecord record={board} data={data} />
          </details>
        ) : (
          <>
            {(processing || boardError || (board.status === 'approved' && !job.approved)) && (
              <small>前回の記録</small>
            )}
            <BoardRecord record={board} data={data} />
          </>
        ))}
      {!!boardHistory?.length && (
        <details>
          <summary>過去の審議　{boardHistory.length}件</summary>
          {boardHistory.map((entry) => (
            <details key={entry.id}>
              <summary>
                {date(entry.at)}　{entry.round && '第' + entry.round + '回　'}
                {meetingName(entry)} ・ {entry.status === 'approved' ? '承認' : '保留'}
                {entry.human && ' ・ ' + judgmentLabel(entry)}
              </summary>
              <BoardRecord record={entry} data={data} />
            </details>
          ))}
        </details>
      )}
    </section>
  )
}

export function HumanDecision({
  job,
  decision,
  send,
  busy,
  ready,
}: {
  job: Assignment
  decision: BoardDecision
  send: Props['send']
  busy: boolean
  ready: boolean
}) {
  const [reason, setReason] = useState('')
  function decide(accept: boolean, edit?: true) {
    void send({
      edit,
      action: 'humanDecision',
      target: job.id,
      decision: decision.id,
      accept,
      reason: reason.trim(),
    })
  }
  return (
    <section className="board-final" aria-label="人間の最終判断">
      <h3>人間の最終判断</h3>
      <p>
        {!job.presetId &&
          !job.approved &&
          decision.stage &&
          '「設計に戻す」を選ぶと、修正後に自分で再申請するまで審議を止めます。'}
        「再検討を依頼」ではすぐに試行前審議をやり直します。判断と理由は議事録に残ります。モデルには判断結果のみを共有します。
        {job.presetId
          ? '定例業務の要件と接続先は固定です。再検討では、ボードの指摘をもとに改善案を審議します。'
          : '要件の修正や試行資料の追加は、それぞれの入力欄で行ってください。'}
      </p>
      <label>
        判断理由（必須）
        <textarea
          aria-label="判断理由"
          required
          rows={3}
          value={reason}
          placeholder="再検討または見送りの理由を記録"
          onChange={(event) => setReason(event.target.value)}
          disabled={busy}
        />
      </label>
      {!ready && <small>最終案の接続先や実行モデルを確認できません。設定を確認してください。</small>}
      <div className="actions">
        <button className="secondary" disabled={busy || !reason.trim()} onClick={() => decide(false)}>
          見送り
        </button>
        {!job.presetId && !job.approved && decision.stage && (
          <button
            className="secondary"
            disabled={busy || !reason.trim()}
            onClick={() => decide(true, true)}
          >
            設計に戻す
          </button>
        )}
        <button
          className="primary"
          disabled={busy || !reason.trim() || !ready}
          onClick={() => decide(true)}
        >
          再検討を依頼
        </button>
      </div>
    </section>
  )
}

export function TrialInput({ job, data, send, busy }: Props & { job: Assignment }) {
  const [text, setText] = useState('')
  const candidate = job.candidate
  const audio = useWorkAudio(candidate?.decision.proposal?.executionPlan, data.modelPlugins)
  if (!candidate) return null
  const proposal = candidate.decision.proposal
  const manuals = proposal?.sources.filter((s) => s.route === 'manual').map((s) => s.name)
  const manual = !!manuals?.length
  const reads = proposal?.sources.filter((s) => s.route !== 'manual').map((s) => s.name)
  const ready =
    !!data.state.narrative && !!proposal && !missing({ ...job, ...proposal }, data.endpoints).length
  const execution = data.endpoints.find((e) => e.id === job.model)?.name
  const analysis = data.boardRoute?.executionModel === job.model ? data.boardRoute.name : execution
  const recipients = executionModels(proposal?.executionPlan)
  if (!recipients.length && execution) recipients.push(execution)
  if (analysis && !recipients.includes(analysis)) recipients.push(analysis)
  return (
    <section className="board-trial" aria-label="試行の準備">
      <h3>
        <FlaskConical /> サンドボックスで試す
      </h3>
      <p>
        通常実行と同じ品質確認を行い、分析担当が試行結果をまとめます。必要な確認にすべて合格し、ボード5名全員が承認すると
        {candidate.periodic ? '改善案に切り替えます。' : 'チームを配置します。'}
        試行で作ったものは配布せず、通常の成果物にも加えません。
        {revisionNotice}
      </p>
      {proposal && (
        <>
          <strong>{workflowCounts(proposal)}</strong>
          <QualityPlan factCheck={proposal.factCheck} />
          {candidate.periodic && <ModelChanges before={job} after={proposal} />}
          <ExecutionModels executionPlan={proposal.executionPlan} steps={proposal.steps} />
          <MediaReview plan={proposal.executionPlan} />
        </>
      )}
      {!!reads?.length && <small>試行前に読み取り専用で取得する資料　{reads.join('、')}</small>}
      {job.presetId ? (
        <RoutineInput id={job.presetId} />
      ) : (
        <>
          {audio.field(busy, true)}
          <label>
            試行用の入力
            {audio.required
              ? '（補足の文章・資料は任意）'
              : manual
                ? '（手渡し資料　' + manuals.join('、') + '）'
                : '（任意）'}
            <textarea
              aria-label="試行用の入力"
              rows={4}
              required={manual && !audio.required}
              value={text}
              onChange={(event) => setText(event.target.value)}
              disabled={busy}
              placeholder={
                manual && !audio.required
                  ? '試行に使ってよい資料の本文を貼り付けてください'
                  : '今回の試行に必要な補足を入力'
              }
            />
          </label>
          <ServiceInput
            data={data}
            disabled={busy}
            append={(result) => setText((prior) => [prior, result].filter(Boolean).join('\n\n'))}
          />
        </>
      )}
      {ready ? (
        <small>
          入力・参照資料と成果を、各工程と分析担当が必要とする範囲で {recipients.join('、')}
          に送ります。分析担当の検査結果と実績をボードが確認します。
        </small>
      ) : (
        <small>企業の原則、試行案の接続先、実行モデルの設定を確認してください。</small>
      )}
      <button
        type="button"
        className="primary"
        disabled={
          busy || !ready || (!job.presetId && (audio.required ? audio.missing : manual && !text.trim()))
        }
        onClick={() =>
          send(
            {
              action: 'trial',
              target: job.id,
              decision: candidate.decision.id,
              text: job.presetId ? '' : text,
              ...(!job.presetId && audio.payload),
            },
            true,
          )
        }
      >
        隔離試行と再審議 <ArrowRight />
      </button>
    </section>
  )
}

export function BoardControls({
  job,
  data,
  send,
  busy,
  ready,
}: Props & {
  job: Assignment
  ready: boolean
}) {
  const approved = boardApproved(job)
  const decision = pendingDecision(job)
  if (job.candidate || job.boardQueue) return null
  return (
    <div className="board-actions">
      {job.presetId && !approved && !decision && (
        <>
          <RoutineInput id={job.presetId} />
          <small>
            開始前に5名が承認すると隔離試行に進み、選定した工程ごとのモデルと分析担当に資料と成果を共有します。
            試行の結果を全員が承認した後に定例運用を開始します。
          </small>
          {!ready && <small>「業務設計」で開始に必要な項目を確認してください。</small>}
        </>
      )}
      <small>{boardNotice(data, job.model, job.presetId)}</small>
      {decision ? (
        <HumanDecision
          key={decision.id}
          decision={decision}
          job={job}
          send={send}
          ready={ready}
          busy={busy}
        />
      ) : approved ? (
        <button
          className="secondary"
          disabled={busy || !data.state.narrative}
          onClick={() => send({ action: 'reviewBoard', target: job.id }, true)}
        >
          <TimerReset />
          {job.reviewError ? 'この業務を再点検' : 'この業務を個別に点検'}
        </button>
      ) : (
        <button
          className="primary"
          disabled={busy || !ready || !data.state.narrative}
          onClick={() => send({ action: 'approve', target: job.id }, true)}
        >
          {!legacyHold(job) && (job.board || job.lastReview || job.boardError || job.boardHistory?.length)
            ? '再審議を依頼'
            : job.presetId
              ? '開始審議を依頼'
              : '試行前審議を依頼'}
        </button>
      )}
    </div>
  )
}

import { Bot, ChevronDown, Cpu } from 'lucide-react'
import type { AgentView } from '../server/agentTypes'
import { headquartersName } from '../server/headquarters'
import { StaffLabel } from './StaffLabel'
import './AgentRoster.css'

const heading = {
  design: '設計エージェント',
  board: '審議に参加したAI社員',
  trial: '隔離試行と検証の実行記録',
  run: '実行エージェント',
  history: '実行エージェントの記録',
  interruption: '中断したエージェントの記録',
}
const phase = {
  starting: '生成中',
  working: '作業中',
  checking: '検証中',
  waiting: '次の工程を待機中',
  released: '回収済み',
}
const outcome = {
  completed: '完了',
  failed: '失敗',
  cancelled: 'キャンセル',
  interrupted: '中断',
}
const toolNames = new Map([
  ['search', '資料内検索'],
  ['inspect', '工程の記録を参照'],
  ['validate', '形式確認（自動）'],
])
const time = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

type Props = {
  kind: keyof typeof heading
  agents?: (AgentView & { activity?: string })[]
  steps?: { id?: string; role: string; stepNumber?: number }[]
  currentStep?: number
  designers?: { role: string; effort: string }[]
  employeeNames?: ReadonlyMap<string, string | undefined>
}

export function AgentRoster({ kind, agents, steps, currentStep, designers, employeeNames }: Props) {
  if (!agents?.length) return null
  const ordered =
    kind === 'history' || kind === 'trial' || kind === 'interruption'
      ? agents.toSorted((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
      : agents
  const released = agents.filter((a) => a.state === 'released').length
  return (
    <section className="agent-roster" data-kind={kind} aria-label={heading[kind]}>
      <div className="agent-heading">
        <Cpu aria-hidden />
        {heading[kind]}
        <span role="status">
          回収 {released} / {agents.length}体
        </span>
      </div>
      {kind !== 'trial' && agents.some((a) => a.employeeId) && (
        <small className="agent-note">
          実行用プロセスの回収後も、社員IDとエージェント定義は作戦室で確認できます。
        </small>
      )}
      {ordered.map((a) => {
        const name =
          a.name ??
          (a.employeeId ? employeeNames?.get(a.employeeId) : undefined) ??
          (kind === 'design' ? headquartersName(a.role) : undefined)
        const effort = designers?.find((d) => d.role === a.role)?.effort
        const assigned = steps?.flatMap((step, i) =>
          (step.id ? step.id === a.id : step.role === a.role) ? [i] : [],
        )
        const stopped = a.outcome && a.outcome !== 'completed'
        return (
          <details className="agent-entry" key={a.id} data-state={a.state} data-stopped={!!stopped}>
            <summary>
              <span className="agent-role">
                <Bot aria-hidden />
                <StaffLabel name={name} role={a.role} />
              </span>
              <span className="agent-phase">
                {a.outcome && outcome[a.outcome] + ' · '}
                {phase[a.state]}
              </span>
              <ChevronDown aria-hidden />
              <span className="agent-stats">
                {a.activity && <span>{a.activity}</span>}
                {a.employeeId && (
                  <span>
                    社員ID <code>{a.employeeId.slice(0, 8)}…</code>
                  </span>
                )}
                <span>
                  実行ID <code>{a.id.slice(0, 8)}…</code>
                </span>
                {!!assigned?.length && (
                  <span>
                    工程{' '}
                    {assigned.map((step, i) => (
                      <span key={step} aria-current={step === currentStep ? 'step' : undefined}>
                        {i ? '・' : ''}
                        {steps?.[step]?.stepNumber ?? step + 1}
                      </span>
                    ))}
                  </span>
                )}
                <span>推論 {a.turns}回</span>
                <span>検索・参照 {a.tools.filter((t) => t !== 'validate').length}回</span>
                {a.runtime && <span className="agent-runtime">{a.runtime.name}</span>}
              </span>
            </summary>
            <div className="agent-facts">
              {a.employeeId && (
                <>
                  <span>社員ID</span>
                  <code>{a.employeeId}</code>
                </>
              )}
              <span>実行ID</span>
              <code>{a.id}</code>
              {a.agent && (
                <>
                  <span>実行時の定義</span>
                  <span>VIVANT 第{a.agent.revision}版</span>
                  <span>Hosted Agent 識別名</span>
                  <code>{a.agent.name}</code>
                </>
              )}
              {a.runtime && (
                <>
                  <span>実行基盤</span>
                  <span>
                    {a.runtime.name} <code>{a.runtime.version}</code>
                  </span>
                  <span>セッションID</span>
                  <code>{a.runtime.sessionId}</code>
                  <span>実行時のプロセスID</span>
                  <code>{a.runtime.pid}</code>
                </>
              )}
              {a.issue && (
                <>
                  <span>中断理由</span>
                  <span>{a.issue}</span>
                </>
              )}
              <span>モデル</span>
              <span>
                {a.model}
                {effort && ' · 推論 ' + effort} · 上限 {a.limit}回
              </span>
              <span>処理履歴</span>
              <span>{a.tools.map((t) => toolNames.get(t) ?? 'その他').join(' → ') || 'なし'}</span>
              <span>実行開始</span>
              <time dateTime={a.startedAt}>{time.format(new Date(a.startedAt))} JST</time>
              {a.endedAt && (
                <>
                  <span>回収日時</span>
                  <time dateTime={a.endedAt}>{time.format(new Date(a.endedAt))} JST</time>
                </>
              )}
            </div>
          </details>
        )
      })}
    </section>
  )
}

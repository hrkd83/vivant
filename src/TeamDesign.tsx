import { Fragment, useId, useRef, useState } from 'react'
import {
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  Maximize2,
  MessagesSquare,
  Network,
  Plug,
  ShieldCheck,
  Workflow,
  X,
} from 'lucide-react'
import type { Handoff, MemoryView } from '../server/memoryTypes'
import { headquartersName } from '../server/headquarters'
import { AgentRoster } from './AgentRoster'
import { StaffLabel } from './StaffLabel'
import { WorkflowDiagram, qualitySteps } from './WorkflowDiagram'
import './TeamDesign.css'

export { WorkflowEditor } from './WorkflowDiagram'

type Design = NonNullable<MemoryView['design']>
type Props = { design: Design; draft: Handoff }

function Designers({ design, full }: { design: Design; full: boolean }) {
  const tasks = [
    { role: '業務デザイナー', done: !!design.process, active: !design.process },
    { role: '組織デザイナー', done: !!design.team, active: !!design.process && !design.team },
  ]
  return (
    <details className="designers" open={full}>
      <summary title="担当モデルと推論強度">
        {tasks.map(({ role, done, active }, i) => {
          const state = done ? '完了' : !active ? '待機' : design.stage === 'failed' ? '未完了' : '設計中'
          const Icon = { 完了: CircleCheck, 待機: Circle, 未完了: CircleAlert, 設計中: LoaderCircle }[state]
          return (
            <Fragment key={role}>
              {i > 0 && <ArrowRight />}
              <span data-state={state}>
                <Icon aria-label={state} />
                <StaffLabel name={headquartersName(role)} role={role} />
              </span>
            </Fragment>
          )
        })}
        <ChevronDown />
      </summary>
      {design.designers.map(({ role, model, effort }) => (
        <small key={role}>
          {role}　{model} · 推論 {effort}
        </small>
      ))}
    </details>
  )
}

const activity = {
  process: headquartersName('業務デザイナー') + 'が工程と必要な情報源を整理しています。',
  team: headquartersName('組織デザイナー') + 'がAI社員の名前と職務、担当工程を検討しています。',
  ready: '',
  failed: '設計は未完了です。',
}

function Blueprint({ design, draft, full = false }: Props & { full?: boolean }) {
  const { process, team, stage } = design
  const [selected, select] = useState<number | null>(null)
  const manual = process?.connections.every(({ route }) => route === 'manual')
  // The interview often phrases the same question slightly differently.
  // Keep the designer's questions together; the interview stays under 要件.
  const questions = process?.questions.length
    ? [...new Set(process.questions)]
    : [draft.next].filter(Boolean)
  return (
    <div className="blueprint">
      {design.agents?.length ? (
        <AgentRoster kind="design" agents={design.agents} designers={design.designers} />
      ) : (
        <Designers design={design} full={full} />
      )}
      <div role="status">
        {stage !== 'ready' ? (
          <p className="design-activity">{activity[stage]}</p>
        ) : (
          <div className="design-counts">
            <span>
              <Workflow />
              業務 {process?.steps.length}工程
            </span>
            <span>
              <Bot />
              AI担当 {team?.roles.length}役
            </span>
            <span>
              <ShieldCheck />
              共通確認 {qualitySteps(process?.factCheck).length}工程
            </span>
            <span>
              <Plug />
              {manual ? '外部接続不要' : '接続案あり'}
            </span>
          </div>
        )}
      </div>
      {!process ? (
        <div className="design-input">
          <h4>
            <Workflow />
            設計の前提
          </h4>
          <p>{draft.outcome}</p>
          {draft.timing && <small>{draft.timing}</small>}
          {!!draft.sources.length && <small>情報源　{draft.sources.join('、')}</small>}
        </div>
      ) : (
        <>
          <h4>
            <Workflow />
            業務プロセス
          </h4>
          <WorkflowDiagram
            factCheck={process.factCheck}
            modelNote="工程別のモデルを自動選定する場合、開始審議でモデル・推論強度が決まります。"
            steps={process.steps.map(({ name, instruction, output, independent }, index) => {
              const owner = team?.roles[team.assignment[index]]
              return {
                task: name,
                instruction,
                output,
                independent,
                role: owner?.role ?? '',
                name: owner?.name,
              }
            })}
            selected={selected}
            select={select}
          />
          <div className="design-columns">
            <div>
              {team && (
                <div className="design-roles">
                  <h4>
                    <Network />
                    AIチームの構成案
                  </h4>
                  {team.roles.map(({ role, name, mission }, i) => (
                    <div key={i} data-role={i}>
                      <Bot />
                      {name ? <StaffLabel role={role} name={name} /> : <strong>{role}</strong>}
                      <div className="role-steps">
                        {team.assignment.map(
                          (owner, step) =>
                            owner === i && (
                              <button
                                key={step}
                                type="button"
                                aria-label={
                                  (name ? name + ' ' : '') +
                                  role +
                                  'の工程を開く　' +
                                  process.steps[step].name
                                }
                                title={process.steps[step].name}
                                onClick={() => select(step)}
                              >
                                工程 {String(step + 1).padStart(2, '0')}
                              </button>
                            ),
                        )}
                      </div>
                      <p>{mission}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              {process.review && (
                <div className="design-review">
                  <h4>
                    <ShieldCheck />
                    人が確認すること
                  </h4>
                  <p>{process.review}</p>
                </div>
              )}
              <div className="design-access">
                <h4>
                  <Plug />
                  情報源と外部接続
                </h4>
                {manual ? (
                  <small>
                    <Check />
                    業務ツールへの外部接続は不要です。
                  </small>
                ) : (
                  <small>
                    接続先の候補です。権限は付与されていません。<a href="#tools">登録済みのツールを確認</a>
                  </small>
                )}
                {process.connections.map(({ name, route, scope }, i) => (
                  <div key={i}>
                    <span data-route={route}>
                      {route === 'manual'
                        ? '手渡し'
                        : route === 'unknown'
                          ? '要確認'
                          : route === 'plugin'
                            ? 'プラグイン'
                            : route}
                    </span>
                    <strong>{name}</strong>
                    <p>{scope}</p>
                  </div>
                ))}
              </div>
              {!!questions.length && (
                <div className="design-questions">
                  <h4>
                    <MessagesSquare />
                    ハヤトと確認すること
                  </h4>
                  <ul>
                    {questions.map((question) => (
                      <li key={question}>{question}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export function DesignPreview({ design, draft }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [open, setOpen] = useState(false)
  return (
    <section className="handoff-body design-preview" aria-label="業務と組織の設計案">
      <div className="design-heading">
        <h3>{design.process?.title ?? draft.brief}</h3>
        <button
          className="link"
          aria-label="設計案を拡大"
          title="設計案を拡大"
          aria-haspopup="dialog"
          onClick={() => {
            setOpen(true)
            dialog.current?.showModal()
          }}
        >
          <Maximize2 />
        </button>
      </div>
      <Blueprint key={design.revision} design={design} draft={draft} />
      <dialog
        ref={dialog}
        className="design-dialog"
        aria-labelledby={titleId}
        onClose={() => setOpen(false)}
      >
        <div className="design-heading">
          <h2 id={titleId}>
            <Network />
            業務と組織の設計案
          </h2>
          <button className="square" aria-label="設計案を閉じる" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        {open && (
          <>
            <h3>{design.process?.title ?? draft.brief}</h3>
            <small>
              ハヤトからの提案です。AI経営ボードが試行前と試行後に審議し、両方で全員の承認を得た職務にAI社員を配置します。実行用エージェントは担当工程がすべて終わると回収します。
            </small>
            <Blueprint key={design.revision} design={design} draft={draft} full />
          </>
        )}
      </dialog>
    </section>
  )
}

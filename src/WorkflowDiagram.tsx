import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileInput,
  FileOutput,
  LockKeyhole,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { isQualityRole, qualityMandates, qualityPosts, requiresFactCheck } from '../server/headquarters'
import { limits } from '../server/limits'
import type { ExecutionPlan, FactCheckPlan, Step } from '../server/schema'
import { BranchTarget, hasBranches, judgeName, ModelChoice, StepPlan, toolLabels } from './ExecutionModels'
import { StaffLabel } from './StaffLabel'
import './WorkflowDiagram.css'

type FlowStep = Step & {
  task?: string
  output?: string
  independent?: boolean
  employeeId?: string
}

// These checks belong to VIVANT. Keep them outside the job's editable steps,
// employee assignments and history, even while previewing an unapproved plan.
const research: FlowStep = {
  role: 'ファクトチェッカー',
  name: qualityPosts.ファクトチェッカー,
  task: '根拠のリサーチと事実照合',
  instruction:
    '受け取った入力と、利用を許可された取得済みの資料から根拠を探します。成果物の記述を原資料と照らし合わせ、矛盾や裏付けのない箇所を特定します。',
}

export function qualitySteps(factCheck?: FactCheckPlan) {
  const required = requiresFactCheck(factCheck)
  const review: FlowStep = {
    role: '独立レビュー担当',
    name: qualityPosts.独立レビュー担当,
    task: '成果物とリスクの独立レビュー',
    instruction:
      (required ? '先の判定を見ずに' : '') +
      '原資料を自ら確認し、事実関係、業務要件、権限の範囲を点検します。法的なリスク、会社の信用や評判への影響、法令や社内規程に反する点がないかも確認します。',
  }
  return required ? [research, review] : [review]
}

export function workflowCounts(plan: { steps: Step[]; factCheck?: FactCheckPlan }) {
  return '業務 ' + plan.steps.length + '工程 ＋ 共通確認 ' + qualitySteps(plan.factCheck).length + '工程'
}

function factCheckText(plan?: FactCheckPlan) {
  const required = requiresFactCheck(plan)
  return {
    required,
    title: qualityPosts.ファクトチェッカー + '　事実照合' + (required ? '必須' : '省略'),
    reason:
      (plan?.required === required && typeof plan.reason === 'string' && plan.reason.trim()) ||
      '業務デザイナーが事実に依存しない創作と判断した場合だけ省略できます。事実と創作が混在する場合や、判断がつかない場合も照合します。',
  }
}

export function factCheckNote(plan?: FactCheckPlan) {
  const { title, reason } = factCheckText(plan)
  return title + '　' + reason
}

export function QualityPlan({ factCheck }: { factCheck?: FactCheckPlan }) {
  const { title, reason, required } = factCheckText(factCheck)
  return (
    <div className="quality-plan" role="group" aria-label="品質確認の計画">
      <div>
        <span className="quality-scope" data-skipped={!required}>
          {title}
        </span>
        <span>{reason}</span>
      </div>
      <div>
        <span className="quality-scope">{qualityPosts.独立レビュー担当}　独立レビュー必須</span>
        <span>{qualityMandates.独立レビュー担当}</span>
      </div>
    </div>
  )
}

type Edit = {
  busy: boolean
  change: (index: number, patch: Partial<Pick<Step, 'role' | 'instruction'>>) => void
  setSteps: (steps: Step[]) => void
}

type DiagramProps = {
  steps: FlowStep[]
  factCheck?: FactCheckPlan
  executionPlan?: ExecutionPlan
  modelNote?: string
  selected: number | null
  select: (index: number | null) => void
  edit?: Edit
}

function StepFields({
  index,
  step,
  edit,
  checkCount,
}: {
  index: number
  step: FlowStep
  edit?: Edit
  checkCount: number
}) {
  const prefix = '工程' + (index + 1)
  return edit ? (
    <>
      {step.name && (
        <span className="flow-person">
          <Bot />
          {step.name}
        </span>
      )}
      <label>
        担当の職務
        <input
          aria-label={prefix + 'の職務'}
          maxLength={limits.workflow.roleLength}
          disabled={edit.busy}
          value={step.role}
          onChange={(e) => edit.change(index, { role: e.target.value })}
        />
      </label>
      <label>
        この工程で行うこと
        <textarea
          aria-label={prefix + 'の指示'}
          disabled={edit.busy}
          rows={6}
          value={step.instruction}
          onChange={(e) => edit.change(index, { instruction: e.target.value })}
        />
      </label>
    </>
  ) : (
    <>
      {step.task && <strong>{step.task}</strong>}
      {step.role && (
        <span className="flow-person">
          {checkCount ? <ShieldCheck /> : <Bot />}
          <StaffLabel name={step.name} role={step.role} />
        </span>
      )}
      {checkCount > 0 && (
        <small className="flow-readonly">
          <LockKeyhole />
          本部の確認工程・編集不可
        </small>
      )}
      {step.employeeId && (
        <small>
          社員ID <code>{step.employeeId}</code>
        </small>
      )}
      {step.independent && (
        <small>
          <ShieldCheck />
          独立した検証
        </small>
      )}
      <div>
        <small>この工程で行うこと</small>
        <p>{step.instruction}</p>
      </div>
      {checkCount > 0 && (
        <div>
          <small>納品条件</small>
          <p>
            {checkCount === 1
              ? '独立レビューに合格した成果物だけを納品します。'
              : '事実照合と独立レビューの両方で合格した成果物だけを納品します。'}
          </p>
        </div>
      )}
      {step.output && (
        <div>
          <small>
            <FileOutput />
            成果物
          </small>
          <p>{step.output}</p>
        </div>
      )}
    </>
  )
}

// Fold linear flows at row ends. For plans with branches, list each step
// beside its outgoing routes so a skipped step never appears mandatory.
export function WorkflowDiagram({
  steps,
  factCheck,
  executionPlan,
  modelNote,
  selected,
  select,
  edit,
}: DiagramProps) {
  const list = useRef<HTMLOListElement>(null)
  const panel = useRef<HTMLElement>(null)
  const panelId = useId()
  const [capacity, setCapacity] = useState(1)
  const checks = qualitySteps(factCheck)
  const path = [...steps, ...checks]
  const choices = [
    ...steps.map((_, i) => executionPlan?.steps[i]),
    ...checks.map(({ role }) => (isQualityRole(role) ? executionPlan?.quality[role] : undefined)),
  ]
  const count = path.length + 2
  const routed = hasBranches(executionPlan)
  const columns = routed ? 1 : Math.ceil(count / Math.ceil(count / capacity))
  const roles = [...new Set(steps.map((step) => step.role))]
  const active = selected === null ? undefined : path[selected]
  const model = selected === null ? undefined : choices[selected]
  const shared = selected !== null && selected >= steps.length
  const describe = (index: number) =>
    index < steps.length ? '工程' + (index + 1) : '共通確認' + (index + 1 - steps.length)
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      // Each node gets at least 148px, plus a 32px connector.
      setCapacity(Math.max(1, Math.floor((entry.contentRect.width + 32) / 180)))
    })
    observer.observe(list.current!)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (selected === null) return
    panel.current?.scrollTo(0, 0)
    panel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [selected, shared])

  function close() {
    if (selected !== null)
      list.current?.querySelectorAll<HTMLButtonElement>('.flow-node')[selected]?.focus()
    select(null)
  }

  return (
    <div className="flow-view">
      <div className="flow-layout" data-expanded={!!active}>
        <div className="flow-canvas">
          <ol
            aria-label="工程の流れ"
            data-routed={routed}
            ref={list}
            style={{
              gridTemplateColumns: routed ? 'minmax(0, 1fr)' : 'repeat(' + columns + ', minmax(0, 195px))',
            }}
          >
            {Array.from({ length: count }, (_, position) => {
              const index = position - 1
              const step = path[index]
              const check = step && index >= steps.length
              const row = Math.floor(position / columns)
              const offset = position % columns
              const reverse = row % 2 === 1
              const column = reverse ? columns - offset : offset + 1
              const direction = offset === columns - 1 ? 'down' : reverse ? 'left' : 'right'
              const role = step?.role.trim() || (edit ? '職務を入力' : '担当を検討中')
              const name = step?.name?.trim()
              const owner = name && name !== role ? name : undefined
              const choice = choices[index]
              const tools = choice?.tools?.map((tool) => toolLabels[tool.kind]).join('・')
              const label = [describe(index), role, owner, choice?.decision && '分類あり', tools]
                .filter(Boolean)
                .join(' ')
              const branches = choice?.branches?.length
                ? choice.branches
                : [{ label: '*', next: index + 1 < steps.length ? index + 2 : ('end' as const) }]
              return (
                <li
                  key={position}
                  style={{ gridColumn: column, gridRow: row + 1 }}
                  data-role={check ? 'quality' : step && roles.indexOf(step.role)}
                >
                  {step ? (
                    <button
                      className="flow-node"
                      type="button"
                      aria-expanded={index === selected}
                      aria-controls={index === selected ? panelId : undefined}
                      aria-label={label}
                      title={choice ? label + '　' + choice.name + ' · ' + choice.effort : label}
                      onClick={() => (index === selected ? close() : select(index))}
                    >
                      {check ? <ShieldCheck /> : step.independent ? <ClipboardCheck /> : <Bot />}
                      <span className="flow-caption">
                        {routed && <small>{describe(index)}</small>}
                        <span>{role}</span>
                        {owner && <strong>{owner}</strong>}
                        {choice && (
                          <small>
                            {choice.name} · {choice.effort}
                          </small>
                        )}
                        {choice?.decision && executionPlan && (
                          <small>分類　{judgeName(choice, executionPlan.router)}</small>
                        )}
                        {tools && <small>＋ {tools}</small>}
                      </span>
                    </button>
                  ) : (
                    <span className="flow-end">
                      {position === 0 ? (
                        <>
                          <FileInput />
                          入力
                        </>
                      ) : (
                        <>
                          <FileOutput />
                          成果物
                        </>
                      )}
                    </span>
                  )}
                  {routed && step && !check ? (
                    <div className="flow-branches">
                      {branches.map((b) => {
                        const target =
                          b.next === 'end' ? steps.length : b.next === 'hold' ? null : b.next - 1
                        const line = (
                          <>
                            <span>{b.label === '*' ? '完了後' : b.label}</span>
                            <BranchTarget branch={b} />
                          </>
                        )
                        return target === null ? (
                          <span key={b.label}>{line}</span>
                        ) : (
                          <button
                            key={b.label}
                            type="button"
                            onClick={() => select(target)}
                            title={describe(target) + 'の詳細を表示'}
                          >
                            {line}
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    position < count - 1 && (
                      <span className="flow-wire" data-direction={direction} aria-hidden="true">
                        <ChevronRight />
                      </span>
                    )
                  )}
                </li>
              )
            })}
          </ol>
          <div className="flow-key">
            <small>
              <ShieldCheck />
              {checks.length === 1 ? '独立レビューに合格後、納品' : '2つの共通確認に合格後、納品'}
            </small>
            <span>職務を選ぶと詳細を表示</span>
            {routed && <span>分岐先を選ぶと移動します。繰り返しの上限を超えると納品を停止します。</span>}
          </div>
        </div>
        {selected !== null && active && (
          <section
            id={panelId}
            className="flow-inspector"
            data-role={shared ? 'quality' : roles.indexOf(active.role)}
            aria-label={describe(selected) + 'の詳細'}
            ref={panel}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                close()
              }
            }}
          >
            <div className="flow-switch">
              <span>
                {shared
                  ? '共通確認 ' + (selected + 1 - steps.length) + ' / ' + checks.length
                  : '工程 ' + (selected + 1) + ' / ' + steps.length}
              </span>
              <button
                className="link"
                type="button"
                aria-label="前の工程"
                disabled={selected === 0}
                onClick={() => select(selected - 1)}
              >
                <ChevronLeft />
              </button>
              <button
                className="link"
                type="button"
                aria-label="次の工程"
                disabled={selected === path.length - 1}
                onClick={() => select(selected + 1)}
              >
                <ChevronRight />
              </button>
              <button className="link" type="button" aria-label="工程の詳細を閉じる" onClick={close}>
                <X />
              </button>
            </div>
            <StepFields
              key={selected}
              index={selected}
              step={active}
              edit={shared ? undefined : edit}
              checkCount={shared ? checks.length : 0}
            />
            {model ? (
              <div className="flow-model">
                <small>モデル・推論強度</small>
                <ModelChoice choice={model} />
                <small>選定理由　{executionPlan?.router}</small>
                <p>{model.reason}</p>
              </div>
            ) : modelNote ? (
              <small>{modelNote}</small>
            ) : null}
            {model && executionPlan && <StepPlan choice={model} router={executionPlan.router} />}
            {!shared && edit && steps.length > 1 && (
              <button
                className="link flow-delete"
                type="button"
                aria-label={'工程' + (selected + 1) + 'を削除'}
                disabled={edit.busy}
                onClick={() => {
                  list.current
                    ?.querySelectorAll<HTMLButtonElement>('.flow-node')
                    [Math.min(selected, steps.length - 2)]?.focus()
                  edit.setSteps(steps.filter((_, i) => i !== selected))
                  select(null)
                }}
              >
                <Trash2 />
                この工程を削除
              </button>
            )}
          </section>
        )}
        <QualityPlan factCheck={factCheck} />
      </div>
    </div>
  )
}

export function WorkflowEditor({
  steps,
  factCheck,
  executionPlan,
  modelNote,
  locked,
  team,
  busy,
  dirty,
  change,
  setSteps,
  save,
}: Edit & {
  steps: Step[]
  factCheck?: FactCheckPlan
  executionPlan?: ExecutionPlan
  modelNote?: string
  locked: boolean
  team: ReadonlyMap<string, string>
  dirty: boolean
  save: () => void
}) {
  const [selected, select] = useState<number | null>(!locked && !steps[0]?.role ? 0 : null)
  return (
    <>
      <WorkflowDiagram
        steps={locked ? steps.map((step) => ({ ...step, employeeId: team.get(step.role) })) : steps}
        factCheck={factCheck}
        executionPlan={executionPlan}
        modelNote={modelNote}
        selected={selected}
        select={select}
        edit={locked ? undefined : { busy, change, setSteps }}
      />
      {!locked && (
        <div className="row wrap">
          <button
            type="button"
            className="link"
            title="共通確認の前に業務工程を追加"
            disabled={busy || steps.length >= limits.workflow.steps}
            onClick={() => {
              select(steps.length)
              setSteps([...steps, { role: '', instruction: '' }])
            }}
          >
            <Plus />
            工程を追加
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || !dirty || steps.some((s) => !s.role.trim() || !s.instruction.trim())}
            onClick={save}
          >
            設計案を保存
          </button>
        </div>
      )}
    </>
  )
}

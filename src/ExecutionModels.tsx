import { ArrowRight, Cpu, Repeat2 } from 'lucide-react'
import { qualityPosts, type QualityRole } from '../server/headquarters'
import { definitions } from '../server/modelCatalog'
import { classifierId, classifierName, textClassifier } from '../server/decisionModels'
import type {
  Dashboard,
  ExecutionChoice,
  ExecutionPlan,
  Step,
  WorkBranch,
  WorkTool,
} from '../server/schema'
import { StaffLabel } from './StaffLabel'
import './ExecutionModels.css'

type Stage = Pick<Step, 'role' | 'name'> & { stepNumber?: number }
type Planned = { executionPlan?: ExecutionPlan; steps?: Stage[] }
type Row = Stage & { key: string; label: string; choice: ExecutionChoice }

export const toolLabels: Record<WorkTool['kind'], string> = {
  stt: '文字起こし',
  embedding: '埋め込み',
  image: '画像生成',
  tts: '音声合成',
}
export function toolName(model: string) {
  if (model === 'speech:tts') return 'Azure Speech TTS'
  if (model === 'speech:stt') return 'Azure Speech STT'
  if (model === 'azure:document-read') return 'Azure Document Intelligence'
  if (model === 'azure:language') return 'Azure Language'
  return definitions.find((d) => d.id === model)?.name ?? model
}
export const judgeName = classifierName

function Comparison({ result }: { result: NonNullable<ExecutionChoice['evaluation']> }) {
  return (
    <div className="execution-comparison">
      <strong>業務デザイナーの比較　{result.cases} ケース</strong>
      <span>{result.basis}</span>
      <dl>
        {result.scores.map(({ model, correct, meanMs, estimatedYen }) => (
          <div key={model}>
            <dt>
              {toolName(model)}
              {result.winner === model && <b>選定</b>}
            </dt>
            <dd>
              <span>
                適合 {correct} / {result.cases}
              </span>
              <span>平均 {Math.round(meanMs).toLocaleString('ja-JP')} ms</span>
              <span>
                {estimatedYen === undefined
                  ? '費用不明'
                  : '合計 約' + estimatedYen.toLocaleString('ja-JP', { maximumFractionDigits: 6 }) + '円'}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
export function hasBranches(plan?: ExecutionPlan) {
  return plan?.steps.some((s) => !!s.branches?.length)
}
export function BranchTarget({ branch }: { branch: WorkBranch }) {
  const { next, maxRepeats } = branch
  return (
    <>
      {maxRepeats ? <Repeat2 aria-label="繰り返し" /> : <ArrowRight aria-hidden />}
      {next === 'end' ? '共通確認' : next === 'hold' ? '納品保留' : '工程 ' + next}
      {maxRepeats && '（上限 ' + maxRepeats + ' 回）'}
    </>
  )
}

// A run can skip or revisit a step. Keep its observed staff separate from
// the plan order, including when the same employee serves in several steps.
function rows({ executionPlan: plan, steps }: Planned): Row[] {
  if (!plan) return []
  const routed = steps?.some((s) => s.stepNumber !== undefined)
  const result: Row[] = plan.steps.map((choice, i) => {
    const stage = routed ? steps?.find((s) => s.stepNumber === i + 1) : steps?.[i]
    return {
      key: 'step-' + i,
      label: '工程 ' + (i + 1) + (routed && !stage ? '　未実行' : ''),
      role: stage?.role ?? '',
      name: stage?.name,
      choice,
    }
  })
  for (const role of Object.keys(qualityPosts) as QualityRole[]) {
    const choice = plan.quality[role]
    if (choice) result.push({ key: role, label: '本部', role, name: qualityPosts[role], choice })
  }
  return result
}

export function executionModels(plan?: ExecutionPlan) {
  if (!plan) return []
  const names = new Set(rows({ executionPlan: plan }).map((r) => r.choice.name))
  for (const step of plan.steps) {
    if (step.decision) names.add(judgeName(step, plan.router))
    for (const tool of step.tools ?? []) names.add(toolName(tool.model))
  }
  return [...names]
}

export function decisionFor(data: Dashboard, model?: string) {
  if (!model || model !== data.organization?.model || model !== data.boardRoute?.executionModel) return
  if (data.setupOptions?.automatic === false) return
  if (data.modelCatalog?.some((m) => m.kind === 'text' && m.status === 'ready')) return data.decision?.name
}

export function ModelChoice({ choice }: { choice: ExecutionChoice }) {
  return (
    <span className="model-choice" title={choice.model}>
      <span>{choice.name}</span>
      <span data-effort={choice.effort} aria-label={'推論強度 ' + choice.effort}>
        {choice.effort}
      </span>
    </span>
  )
}

export function StepPlan({
  choice,
  router,
  phase,
}: {
  choice: ExecutionChoice
  router: string
  phase?: '変更前' | '変更後'
}) {
  const { decision, branches, tools, evaluation, comparisons } = choice
  if (!decision && !branches?.length && !tools?.length && !evaluation && !comparisons?.length)
    return phase ? <span className="execution-reason">{phase}　分類・分岐・補助モデルなし</span> : null
  return (
    <div className="execution-decision" role="group" aria-label={phase ? phase + 'の工程設定' : '工程設定'}>
      {phase && <b>{phase}</b>}
      {!!tools?.length && (
        <>
          <strong>補助モデル</strong>
          <dl>
            {tools.map(({ kind, model, reason }) => (
              <div key={kind}>
                <dt>{toolLabels[kind]}</dt>
                <dd>
                  <b>{toolName(model)}</b>
                  <br />
                  {reason}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {decision && (
        <>
          <span>
            {judgeName(choice, router)}
            {textClassifier(classifierId(choice, router) ?? '') && '（専用判断器・low）'} による分類
          </span>
          <strong>{decision.question}</strong>
          <dl>
            {decision.options.map(({ label, criterion }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{criterion}</dd>
              </div>
            ))}
            <div className="decision-unclear">
              <dt>要確認</dt>
              <dd>情報が足りない、または一つに絞れない場合</dd>
            </div>
          </dl>
          <span>担当が判定材料を整理し、分類結果はラベル一つだけを出力します。</span>
        </>
      )}
      {!!branches?.length && (
        <>
          <strong>次の工程</strong>
          <dl>
            {branches.map((branch) => (
              <div key={branch.label}>
                <dt>{branch.label === '*' ? '完了後' : branch.label}</dt>
                <dd className="execution-next" data-hold={branch.next === 'hold'}>
                  <BranchTarget branch={branch} />
                </dd>
              </div>
            ))}
          </dl>
          {branches.some((b) => b.maxRepeats) && <span>繰り返しの上限を超えると納品を停止します。</span>}
        </>
      )}
      {evaluation && <Comparison result={evaluation} />}
      {comparisons?.map((result, index) => (
        <Comparison key={index} result={result} />
      ))}
    </div>
  )
}

export function ExecutionModels({ executionPlan, steps }: Planned) {
  if (!executionPlan) return null
  const assisted = executionPlan.steps.some((s) => !!s.tools?.length)
  const decision = executionPlan.steps.some((s) => s.decision)
  const branched = hasBranches(executionPlan)
  const evaluated = executionPlan.steps.some((s) => s.evaluation || s.comparisons?.length)
  return (
    <details className="execution-models">
      <summary>
        工程別のモデル・推論強度と選定理由
        {assisted && '・補助モデル'}
        {decision && '・分類基準'}
        {branched && '・分岐'}
        {evaluated && '・比較結果'}
        <span>
          <Cpu />
          {(assisted || decision || branched || evaluated) && 'モデル選定 '}
          {executionPlan.router}
        </span>
      </summary>
      {branched && <small>分岐の指定がない工程は番号順に進み、最後に共通確認を行います。</small>}
      <div className="execution-rows">
        {rows({ executionPlan, steps }).map(({ key, label, role, name, choice }) => (
          <div key={key}>
            <div className="execution-owner">
              <small>{label}</small>
              {role && <StaffLabel role={role} name={name} />}
            </div>
            <ModelChoice choice={choice} />
            <span className="execution-reason">{choice.reason}</span>
            <StepPlan choice={choice} router={executionPlan.router} />
          </div>
        ))}
      </div>
    </details>
  )
}

// Project only behavioural fields in a stable order, independent of JSONB key order.
function configuration(choice?: ExecutionChoice, router?: string) {
  const { decision, branches, tools } = choice ?? {}
  return JSON.stringify([
    decision?.question,
    decision?.options.map(({ label, criterion }) => [label, criterion]),
    decision && choice && classifierId(choice, router),
    branches?.map(({ label, next, maxRepeats }) => [label, next, maxRepeats]),
    tools?.map(({ kind, model }) => [kind, model]),
  ])
}

export function ModelChanges({ before, after }: { before?: Planned; after?: Planned }) {
  if (!before || !after?.executionPlan) return null
  const plan = after.executionPlan
  const prior = new Map(rows(before).map((r) => [r.key, r]))
  const next = rows(after)
  const changes = next
    .map((row) => {
      const old = prior.get(row.key)
      const modelChanged = old?.choice.model !== row.choice.model || old.choice.effort !== row.choice.effort
      const criteriaChanged =
        configuration(old?.choice, before.executionPlan?.router) !== configuration(row.choice, plan.router)
      return { ...row, old, modelChanged, criteriaChanged }
    })
    .filter(({ modelChanged, criteriaChanged }) => modelChanged || criteriaChanged)
  const removed = [...prior.values()].filter(({ key }) => !next.some((row) => row.key === key))
  const changedRouter = before.executionPlan && before.executionPlan.router !== plan.router
  if (!changes.length && !removed.length && !changedRouter) return null
  const hasExtras =
    changes.some(({ criteriaChanged }) => criteriaChanged) ||
    removed.some(({ choice }) => choice.decision || choice.tools || choice.branches)
  return (
    <details className="execution-models model-changes">
      <summary>
        {changes.length || removed.length
          ? (hasExtras ? '実行計画' : 'モデル・推論強度') +
            'の変更　' +
            (changes.length + removed.length) +
            '工程'
          : '工程のモデル選定担当を変更'}
      </summary>
      {changedRouter && (
        <p>
          工程ごとのモデル選定　{before.executionPlan?.router} → {plan.router}
        </p>
      )}
      <div className="execution-rows">
        {changes.map(({ key, label, role, name, choice, old, modelChanged, criteriaChanged }) => (
          <div key={key}>
            <div className="execution-owner">
              <small>{label}</small>
              {role && <StaffLabel role={role} name={name} />}
            </div>
            <div className="execution-change">
              {modelChanged && (
                <>
                  {old && (old.role !== role || old.name !== name) && (
                    <StaffLabel role={old.role} name={old.name} />
                  )}
                  {old ? (
                    <ModelChoice choice={old.choice} />
                  ) : before.executionPlan ? (
                    '新規'
                  ) : (
                    '業務の既定モデル'
                  )}
                  <ArrowRight aria-label="変更後" />
                </>
              )}
              <ModelChoice choice={choice} />
            </div>
            <span className="execution-reason">{choice.reason}</span>
            {criteriaChanged && old && before.executionPlan && (
              <StepPlan phase="変更前" choice={old.choice} router={before.executionPlan.router} />
            )}
            <StepPlan phase={criteriaChanged ? '変更後' : undefined} choice={choice} router={plan.router} />
          </div>
        ))}
        {removed.map(({ key, label, role, name, choice }) => (
          <div key={key}>
            <div className="execution-owner">
              <small>{label}</small>
              {role && <StaffLabel role={role} name={name} />}
            </div>
            <div className="execution-change">
              <ModelChoice choice={choice} />
              <ArrowRight aria-label="変更後" />
              対象外
            </div>
            {before.executionPlan &&
              (choice.decision || choice.branches?.length || choice.tools?.length) && (
                <StepPlan phase="変更前" choice={choice} router={before.executionPlan.router} />
              )}
          </div>
        ))}
      </div>
    </details>
  )
}

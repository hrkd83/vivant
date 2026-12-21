import { checkedReport, isReportStep } from './advisoryReport.ts'
import { agentTurn, type AgentInference } from './agentModel.ts'
import { blogEditing } from './blogPolicy.ts'
import { reviewScope } from './reviewPolicy.ts'
import type { createAgents } from './agentRuntime.ts'
import type { AgentView } from './agentTypes.ts'
import { aiTextId, presetModel } from './ai-config.ts'
import { classifierName, classifierId, nativeDecision } from './decisionModels.ts'
import { decisionTurn } from './businessDecision.ts'
import { hasFlow, visitLimit, workflowPath } from './flow.ts'
import { prepareWork, produceWork } from './workTools.ts'
import { assertExecutionPlan } from './executionRouting.ts'
import { outputContract } from './modelEvaluation.ts'
import { completeExecution } from './gateway.ts'
import { qualityPosts, type QualityRole } from './headquarters.ts'
import type { Assignment, ExecutionChoice, ExecutionPlan, Result, Step } from './schema.ts'

type Brief = Pick<Assignment, 'brief' | 'outcome' | 'sources' | 'rules' | 'factCheck' | 'executionPlan'> &
  Partial<Pick<Assignment, 'model' | 'presetId'>>
export type Workflow = {
  correction?: { attempt: number; feedback: string; previous: string }
  runtime: ReturnType<typeof createAgents>
  job: Brief
  sequence: Step[]
  model: { id: string; name: string }
  presetChoice?: ExecutionChoice
  text: string
  audio?: string
  references?: { source: string; text: string }[]
  track?: (index: number) => (view: AgentView, agents: AgentView[], turn: number) => Promise<void>
  validateOutput?: (index: number, output: string) => void
  resumeSteps?: Result['steps']
  beforeStep?: (index: number) => Promise<void>
  afterStep?: (outputs: Result['steps']) => Promise<void>
  infer?: AgentInference
  beforeRequest?: (step: number, payload: string, model: string, kind?: 'decision') => void
}

// A redesign can change duties without selecting models for each step.
// The initial assignment remains in force until an approved plan replaces it.
export function presetExecutionChoice(job?: Pick<Assignment, 'presetId' | 'model' | 'executionPlan'>) {
  return job?.presetId && job.model === aiTextId && !job.executionPlan ? presetModel() : undefined
}

export function executionLabel(choice: ExecutionChoice, router?: string) {
  const classifier = choice.decision && classifierId(choice, router)
  return (
    choice.name +
    '・推論 ' +
    choice.effort +
    (choice.decision
      ? ' ＋ ' +
        classifierName(choice, router) +
        (classifier && !nativeDecision(classifier) ? '（専用判断器）' : '')
      : '') +
    (choice.tools ?? []).map((t) => ' ＋ ' + t.model).join('')
  )
}

export function executionSummary(plan: ExecutionPlan) {
  // JSONB need not preserve the order of the reviewer keys.
  const roles = Object.keys(qualityPosts) as QualityRole[]
  return [
    ...plan.steps.map((choice, index) => '工程' + (index + 1) + ' ' + executionLabel(choice, plan?.router)),
    ...roles.flatMap((role) => {
      const choice = plan.quality[role]
      return choice ? [role + ' ' + executionLabel(choice, plan?.router)] : []
    }),
  ].join('、')
}

export function context(job: Brief) {
  return {
    依頼: job.brief,
    成果: job.outcome,
    情報源: job.sources.map(({ name, scope, route, operation }) => ({ name, scope, route, operation })),
    手順と条件: job.rules,
    ...reviewScope(job.presetId),
    ...(job.presetId === 'blog' && { 編集時の照合: blogEditing }),
  }
}

// The caller verifies board approval, resolves registered assignments and
// owns the runtime's lifecycle. Keep the same handoff and validation rules
// regardless of whether the provider lives in this process or its parent.
export async function executeWorkflow({
  runtime,
  job,
  sequence,
  model,
  presetChoice,
  text,
  audio,
  references = [],
  track,
  validateOutput,
  resumeSteps,
  correction,
  beforeStep,
  afterStep,
  infer,
  beforeRequest,
}: Workflow): Promise<Result['steps']> {
  // Pin a validated copy across all turns. The lab inference shim cannot
  // supersede an approved deployment, even for a single draft or retry.
  const plan = structuredClone(job.executionPlan)
  if (plan !== undefined) {
    if (infer || model.id !== aiTextId || (job.model !== undefined && job.model !== model.id))
      throw Error('承認された実行モデルを確認してください。')
    assertExecutionPlan({ model: model.id, steps: sequence, factCheck: job.factCheck, executionPlan: plan })
  }
  const outputs: Result['steps'] = structuredClone(resumeSteps ?? [])
  const advance = workflowPath(plan)
  const routed = hasFlow(plan)
  const limit = plan ? visitLimit(plan) : 1
  let index = 0
  let transcript: string | undefined
  // Replay only the deterministic routing decisions, including loop counters.
  // Previous outputs are already committed and must never be generated again.
  for (const saved of outputs) {
    const step = sequence[index]
    if (
      !step ||
      saved.role !== step.role ||
      saved.instruction !== step.instruction ||
      (routed ? saved.stepNumber !== index + 1 : saved.stepNumber !== undefined)
    )
      throw Error('確定した工程と実行計画が一致しません。')
    transcript = saved.transcript ?? transcript
    index = advance(index, saved.output)
  }
  while (index < sequence.length) {
    runtime.signal.throwIfAborted()
    await beforeStep?.(index)
    const { role, name, instruction } = sequence[index]
    const step = { role, ...(name && { name }), instruction }
    const choice = plan ? plan.steps[index] : job.presetId ? presetChoice : undefined
    if (plan && !choice) throw Error('工程の実行モデルを確認してください。')
    const last = index === sequence.length - 1
    const publication =
      job.presetId === 'advisory' && isReportStep(choice?.branches, last)
        ? 'advisory'
        : job.presetId === 'blog' && last
          ? 'blog'
          : undefined
    const label = choice ? executionLabel(choice, plan?.router) : model.name
    const next = sequence.findIndex((s, i) => i > index && s.role === role)
    const tools = choice?.tools ?? []
    const previous = outputs.at(-1)?.output ?? ''
    const prepared = await prepareWork(
      tools,
      { text, references, previous, instruction, audio },
      runtime.signal,
    )
    transcript = prepared.transcript ?? transcript
    const search = prepared.references.slice(references.length)
    const extra = {
      ...(correction && {
        品質指摘への対応: {
          修正回: correction.attempt,
          前案: job.presetId === 'advisory' ? checkedReport(correction.previous) : correction.previous,
          指摘: correction.feedback,
        },
      }),
      ...(transcript && { 文字起こし: transcript }),
      ...(search.length && { 検索結果: search }),
      ...(routed &&
        outputs.length && {
          通過工程: outputs.map((o) => o.stepNumber),
          判定前の成果: outputs
            .slice(0, -1)
            .reverse()
            .find((o) => !plan!.steps[o.stepNumber! - 1].decision)?.output,
        }),
    }
    const agent = await runtime.run<string>({
      role,
      name,
      model: label,
      nextModel: plan && next !== -1 ? executionLabel(plan.steps[next], plan.router) : undefined,
      nextModels: routed
        ? sequence.flatMap((s, i) =>
            s.role === role ? [executionLabel(plan!.steps[i], plan!.router)] : [],
          )
        : undefined,
      assignments: sequence.filter((s) => s.role === role).length * limit,
      last: !routed && next === -1,
      requireDraft: model.id === aiTextId,
      task: {
        業務: context(job),
        担当: step,
        今回の入力: text,
        参照資料: references,
        前工程: previous,
        ...(Object.keys(extra).length && { 補足: extra }),
      },
      update: track?.(index),
      think: (input, signal) =>
        choice?.decision
          ? decisionTurn(
              choice,
              choice.decision,
              input,
              signal,
              plan!.router,
              beforeRequest && ((payload, name, kind) => beforeRequest(index, payload, name, kind)),
            )
          : agentTurn(
              model.id,
              input,
              signal,
              choice
                ? (system, payload, schema) =>
                    completeExecution(choice, system + outputContract(choice), payload, { schema, signal })
                : infer,
              beforeRequest && ((payload) => beforeRequest(index, payload, label)),
              publication,
            ),
    })
    validateOutput?.(index, agent.value)
    const following = advance(index, agent.value)
    const assets = await produceWork(tools, agent.value, runtime.signal)
    outputs.push({
      ...step,
      id: agent.id,
      output: agent.value,
      ...(routed && { stepNumber: index + 1 }),
      ...(prepared.transcript && { transcript: prepared.transcript }),
      ...(assets.length && { assets }),
    })
    index = following
    await afterStep?.(outputs)
  }
  if (routed) await runtime.completePath()
  return outputs
}

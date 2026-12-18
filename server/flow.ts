import type { ExecutionPlan, Result, WorkBranch } from './schema.ts'
import { limits } from './limits.ts'

function requireFlow(ok: unknown): asserts ok {
  if (!ok) throw Error('工程の分岐先、判定ラベル、終了条件または繰り返し上限を確認してください。')
}

export const hasFlow = (plan?: ExecutionPlan) => !!plan?.steps.some((c) => c.branches !== undefined)

// Each backward traversal consumes one of the explicitly approved repeat slots.
// Between such traversals all transitions are strictly forward.
export function visitLimit(plan: ExecutionPlan) {
  return (
    1 + plan.steps.reduce((n, c) => n + (c.branches ?? []).reduce((m, b) => m + (b.maxRepeats ?? 0), 0), 0)
  )
}

function outgoing(plan: ExecutionPlan, i: number): WorkBranch[] {
  return plan.steps[i].branches ?? [{ label: '*', next: i + 1 === plan.steps.length ? 'end' : i + 2 }]
}
export function assertFlow(plan: ExecutionPlan) {
  if (!hasFlow(plan)) return
  const reachable = new Set([0])
  const terminating = new Set<number>()
  let success = false
  for (const [i, c] of plan.steps.entries()) {
    const labels = new Set(c.decision ? [...c.decision.options.map((o) => o.label), '要確認'] : ['*'])
    if (c.branches === undefined) continue
    requireFlow(Array.isArray(c.branches) && c.branches.length === labels.size)
    for (const b of c.branches) {
      requireFlow(b && labels.delete(b.label))
      requireFlow(
        b.next === 'end' ||
          b.next === 'hold' ||
          (Number.isSafeInteger(b.next) && b.next >= 1 && b.next <= plan.steps.length),
      )
      const back = typeof b.next === 'number' && b.next <= i + 1
      if (back)
        requireFlow(
          c.decision &&
            Number.isSafeInteger(b.maxRepeats) &&
            b.maxRepeats! >= 1 &&
            b.maxRepeats! <= limits.workflow.maxRepeats,
        )
      else requireFlow(b.maxRepeats === undefined)
    }
  }
  for (const i of reachable)
    for (const b of outgoing(plan, i)) if (typeof b.next === 'number') reachable.add(b.next - 1)
  requireFlow(reachable.size === plan.steps.length)
  // Every step must have an exit independent of another retry.
  for (let i = plan.steps.length - 1; i >= 0; i--) {
    for (const b of outgoing(plan, i)) {
      if (b.next === 'end') success = true
      if (typeof b.next === 'string' || terminating.has(b.next - 1)) terminating.add(i)
    }
    requireFlow(terminating.has(i))
  }
  requireFlow(success)
}

export class FlowHold extends Error {}
export function workflowPath(plan?: ExecutionPlan) {
  const repeats = new Map<WorkBranch, number>()
  return (i: number, output: string) => {
    const step = plan?.steps[i]
    if (step?.decision)
      requireFlow(output === '要確認' || step.decision.options.some((o) => o.label === output))
    if (!step?.branches) return i + 1
    const branch = step.branches.find((b) => b.label === (step.decision ? output : '*'))
    requireFlow(branch)
    if (branch.next === 'hold')
      throw new FlowHold(
        '判定結果「' + output + '」により納品を保留しました。入力資料と判定条件を確認してください。',
      )
    if (branch.next === 'end') return plan!.steps.length
    if (branch.next <= i + 1) {
      const n = (repeats.get(branch) ?? 0) + 1
      if (n > branch.maxRepeats!)
        throw new FlowHold('工程' + (i + 1) + 'で承認された繰り返し回数に達したため、納品を保留しました。')
      repeats.set(branch, n)
    }
    return branch.next - 1
  }
}
export function checkPath(plan: ExecutionPlan, results: Result['steps']): number[] {
  assertFlow(plan)
  const advance = workflowPath(plan)
  const routed = hasFlow(plan)
  let current = 0
  const indices = results.map((r) => {
    const i = current
    requireFlow(
      i < plan.steps.length && ((!routed && r.stepNumber === undefined) || r.stepNumber === i + 1),
    )
    current = advance(i, r.output)
    return i
  })
  requireFlow(current === plan.steps.length)
  return indices
}

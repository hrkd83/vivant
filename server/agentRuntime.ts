import { limits } from './limits.ts'
import { startProcess } from './agentProcess.ts'
import type { SpecialistRuntime } from './hostedHayato.ts'
import { headquartersName } from './headquarters.ts'
import { RedactedPublication } from './publicationReview.ts'
import { ModelError } from './model.ts'
import {
  sameBinding,
  type EmployeeBinding,
  type AgentView,
  type ResolveEmployee,
  type TurnAction,
  type TurnInput,
} from './agentTypes.ts'

const maxTurns = limits.turnsPerStep
export type Think = (input: TurnInput, signal: AbortSignal) => Promise<TurnAction>
type Update = (view: AgentView, agents: AgentView[], turn: number) => Promise<void>
type Order = {
  role: string
  name?: string
  model: string
  /** For an approved multi-step assignment, pin this actor's next model before it waits. */
  nextModel?: string
  nextModels?: string[]
  task: TurnInput['task']
  think: Think
  assignments?: number
  last?: boolean
  requireDraft?: boolean
  update?: Update
}

export function interrupted(agents: AgentView[]): AgentView[] {
  const endedAt = new Date().toISOString()
  return agents.map((a) =>
    a.state === 'released' ? a : { ...a, state: 'released', outcome: 'interrupted', endedAt },
  )
}

// Job titles can recur across assignments, trials and headquarters.
export function resolveHostedEmployee(
  resolve: ResolveEmployee | undefined,
  role: string,
  binding?: EmployeeBinding,
): SpecialistRuntime | undefined {
  const worker = resolve?.worker
  const remote = worker
    ? binding && resolve?.workers?.get(binding.employeeId)
    : resolve?.specialists?.get(role)
  const azure = process.env.VIVANT_RUNTIME === 'azure'
  if (!remote) {
    if (azure) throw Error('担当の Hosted Agent と Entra Agent ID の登録・照合が必要です。')
    return
  }
  const registeredRole = worker?.kind === 'trial' && worker.roleFor ? worker.roleFor(role) : role
  if (
    !binding ||
    (remote.binding ? !sameBinding(remote.binding, binding) : azure || !!worker) ||
    (worker?.kind === 'trial' &&
      (worker.scope !== 'trial' ||
        !/^trial-[1-9][0-9]{0,3}$/.test(registeredRole) ||
        binding.agent.revision !== 1)) ||
    (worker?.kind === 'worker' && (!worker.scope || ['platform', 'trial'].includes(worker.scope))) ||
    (worker
      ? !remote.worker ||
        remote.worker.scope !== worker.scope ||
        remote.worker.kind !== worker.kind ||
        remote.worker.role !== registeredRole
      : !!remote.worker)
  )
    throw Error('配備済みの社員と登録情報が一致しません。')
  return remote
}

// One supervisor per run. The map is never shared between jobs or reruns.
// Each actor is a separate, fixed Python application running an SDK agent.
export function createAgents(owner: AbortSignal, resolveEmployee?: ResolveEmployee) {
  let closed = false
  const roster = new Map<
    string,
    {
      process: ReturnType<typeof startProcess>
      remote?: SpecialistRuntime
      view: AgentView
      nextModels?: string[]
      done?: Promise<void>
    }
  >()
  const snapshots = () => structuredClone([...roster.values()].map((a) => a.view))
  type Actor = NonNullable<ReturnType<typeof roster.get>>
  function spawn(order: Order, binding?: EmployeeBinding, remote?: SpecialistRuntime): Actor {
    owner.throwIfAborted()
    const view: AgentView = {
      id: crypto.randomUUID(),
      ...(binding && { employeeId: binding.employeeId, agent: { ...binding.agent } }),
      role: order.role,
      ...(order.name && { name: order.name }),
      model: order.model,
      state: 'starting',
      turns: 0,
      limit: maxTurns * (order.assignments ?? 1),
      tools: [],
      startedAt: new Date().toISOString(),
    }
    const actor: Actor = {
      process: startProcess(view, maxTurns, !!order.requireDraft, remote),
      remote,
      view,
    }
    roster.set(order.role, actor)
    return actor
  }
  function release(actor: Actor, outcome: NonNullable<AgentView['outcome']>) {
    return (actor.done ??= actor.process.stop().then(() => {
      Object.assign(actor.view, { state: 'released', outcome, endedAt: new Date().toISOString() })
    }))
  }
  async function close(outcome: NonNullable<AgentView['outcome']> = 'cancelled') {
    closed = true
    owner.removeEventListener('abort', cancel)
    await Promise.all([...roster.values()].map((actor) => release(actor, outcome)))
  }
  const cancel = () => {
    void close()
  }
  owner.addEventListener('abort', cancel, { once: true })
  async function step(actor: Actor, order: Order) {
    const { process: agent, view } = actor
    const failure = new AbortController()
    const signal = AbortSignal.any([owner, agent.disconnected, failure.signal])
    const previousTools = view.tools
    let abort!: () => void
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(new Error('実行中断'))
    })
    async function checkBinding() {
      signal.throwIfAborted()
      const binding = await resolveEmployee?.(view.role)
      if (
        !sameBinding(view, binding ?? {}) ||
        resolveHostedEmployee(resolveEmployee, view.role, binding) !== actor.remote
      )
        throw Error('担当または定義の版が変更されています。')
      signal.throwIfAborted()
    }
    async function exchange() {
      signal.throwIfAborted()
      let revised = false
      await agent.start(order.task, order.last === false, checkBinding)
      for (let turn = 1; ; turn++) {
        const message = await agent.next(turn)
        signal.throwIfAborted()
        view.tools = [...previousTools, ...message.tools]
        if (message.type === 'result') {
          await checkBinding()
          return message.value
        }
        if (++view.turns > view.limit) throw Error('inference budget reached')
        view.state = message.input.draft === undefined ? 'working' : 'checking'
        await order.update?.(structuredClone(view), snapshots(), turn)
        await checkBinding()
        const result = await order.think({ ...message.input, task: order.task, revised }, signal)
        if (result.action === 'revise') revised = true
        if (actor.remote) await checkBinding()
        else signal.throwIfAborted()
        agent.reply(result)
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    try {
      return await Promise.race([exchange(), stopped])
    } catch (error) {
      if (!owner.aborted && !view.runtime)
        view.issue = actor.remote
          ? '担当の Hosted Agent の配備先と起動状態を確認してください。'
          : 'Microsoft Agent Framework を開始できません。pnpm agents:setup で環境を確認してください。'
      else if (error instanceof ModelError || error instanceof RedactedPublication) view.issue = error.issue
      failure.abort()
      throw Error('担当の処理を完了できませんでした。')
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
  async function run<T>(order: Order): Promise<{ id: string; value: T }> {
    owner.throwIfAborted()
    if (closed) throw Error('実行はすでに終了しています。')
    const binding = await resolveEmployee?.(order.role)
    if (resolveEmployee?.headquarters) order = { ...order, name: headquartersName(order.role) }
    owner.throwIfAborted()
    if (closed || (resolveEmployee && !binding?.employeeId)) throw Error('担当の在籍を確認できません。')
    const remote = resolveHostedEmployee(resolveEmployee, order.role, binding)
    const existing = roster.get(order.role)
    if (
      existing &&
      (existing.view.state !== 'waiting' ||
        existing.remote !== remote ||
        existing.view.name !== order.name ||
        !(existing.nextModels ?? [existing.view.model]).includes(order.model) ||
        existing.done ||
        !sameBinding(existing.view, binding ?? {}))
    )
      throw Error('担当が利用できません。')
    const actor = existing ?? spawn(order, binding, remote)
    actor.view.model = order.model
    actor.view.state = 'starting'
    try {
      const value = await step(actor, order)
      owner.throwIfAborted()
      if (order.last === false) {
        actor.nextModels = order.nextModels?.slice() ?? (order.nextModel ? [order.nextModel] : undefined)
        actor.view.state = 'waiting'
      } else await release(actor, 'completed')
      return { id: actor.view.id, value: value as T }
    } catch (error) {
      await release(actor, owner.aborted ? 'cancelled' : 'failed')
      throw error
    }
  }
  async function completePath() {
    owner.throwIfAborted()
    await Promise.all(
      [...roster.values()].filter((a) => a.view.state === 'waiting').map((a) => release(a, 'completed')),
    )
  }
  return { run, snapshots, close, completePath, signal: owner }
}

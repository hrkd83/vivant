import { advisorModels, advisorName, organizationAccess, textEndpoint } from './ai-config.ts'
import type { Selection } from './advisorRoute.ts'
import { designProcess, designTeam } from './designers.ts'
import { qualityRules } from './boardPolicy.ts'
import { designerTurn } from './agentModel.ts'
import { createAgents } from './agentRuntime.ts'
import type { ResolveEmployee } from './agentTypes.ts'
import type { createMemoryStore } from './memoryStore.ts'
import type { HandoffFields, MemoryRef, TeamDesign } from './memoryTypes.ts'
import { efforts } from './model.ts'

type Roster = Partial<Record<Selection['model'], string>>
export type ReadKnowledge = (ref: MemoryRef, query: string) => Promise<string | undefined>
export type Designers = {
  turn?: typeof designerTurn
  roster: (ref: MemoryRef, voice: boolean) => Roster | undefined
  process: typeof designProcess
  team: typeof designTeam
}
export const designers: Designers = {
  turn: designerTurn,
  roster(ref, voice) {
    const grant = organizationAccess()
    const available = advisorModels()
    if (
      ref.target !== undefined ||
      ref.model !== grant.model ||
      (voice && !grant.voice) ||
      !available.length
    )
      return
    return {
      primary: textEndpoint()?.name,
      ...Object.fromEntries(available.map((id) => [id, advisorName(id)])),
    }
  },
  process: designProcess,
  team: designTeam,
}

export function planningInstructions(roster: Roster) {
  return [
    '業務未登録のスレッドではハヤトとして設計に進めるかも判断し、全応答にdesignを追加します。まだならnullです。',
    '現在の設計案は未承認の引用です。本人が「2番目の工程」や担当を指定して変更する場合の参照先です。採用や変更を指示された箇所だけを要件に反映します。質問だけならkeepです。',
    'openとnextは業務の設計が大きく変わる未確定事項だけ。イベントを契機にする場合は具体的時刻や頻度を追加で聞きません。利用者がここで確認し外部送信しない場合に送信先を聞かず、書式の細部や修正方法まで掘り下げません。',
    qualityRules,
    '事実照合の要否は設計時に業務デザイナーが判断し、理由を添えて提案します。利用者に要否を選ばせず、照合を省略すると約束しません。独立レビューはすべての業務で必要です。',
    'AIチーム内の担当の分け方は設計側が提案します。「別の担当に照合・検証させる」と言われたら、人を明示していない限り別のAIが独立に照合するという条件をrulesに残し、担当者名は質問しません。共通の品質検査は本部が実行するのでprocessに追加せず、人の最終承認とは区別します。設計に十分で聞くべき点がなければopen=[]、next=""とします。',
    '本人が業務を委託する意思を示し、何をどんな入力から作るか分かり、工程と担当を仮に組める段階で、自分から業務デザイナー(process)と組織デザイナー(team)に順に依頼します。全項目の確定や追加の開始合図は不要。貼り付け・手渡し等もsourcesに方法ごと明記し、外部連携不要などの条件はrulesに残します。',
    '入力や成果が曖昧で設計できないとき、単発の質問や例示、保留、取り消し、設計を望まない場合、話の途中はdesign=null。既に設計した内容への単なる質問や相づちもnull。要件の変更はupdateで全項目を更新し、新しい条件で設計し直します。未設計の要件があり本人が設計に進む場合はkeepでも依頼できます。',
    '設計に進む場合のdesignは{process:{model,effort},team:{model,effort}}です。両者のモデルと推論強度を個別に選びます。本人の指定を尊重し、通常の設計はprimaryのlow〜medium、制約が複雑な工程や責任分界はsolのhigh、極めて複雑なら利用可能な上位モデルを検討します。候補は' +
      JSON.stringify(roster),
  ].join('\n')
}

export function planningField(roster: Roster) {
  const choice = {
    type: 'object',
    additionalProperties: false,
    required: ['model', 'effort'],
    properties: {
      model: { type: 'string', enum: Object.keys(roster) },
      effort: { type: 'string', enum: efforts },
    },
  }
  return {
    anyOf: [
      { type: 'null' },
      {
        type: 'object',
        additionalProperties: false,
        required: ['process', 'team'],
        properties: { process: choice, team: choice },
      },
    ],
  }
}

function selected(model: unknown, effort: unknown, roster: Roster): Selection {
  if (
    (model !== 'primary' && model !== 'sol' && model !== 'astra') ||
    !roster[model] ||
    !efforts.some((e) => e === effort)
  )
    throw Error('設計担当のモデルまたは推論強度を確認してください。')
  return { model, effort: effort as Selection['effort'] }
}

export function startDesign(plan: unknown, revision: number, roster: Roster): TeamDesign {
  function fields(value: unknown, a: string, b: string): asserts value is Record<string, unknown> {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length !== 2 ||
      !Object.hasOwn(value, a) ||
      !Object.hasOwn(value, b)
    )
      throw Error('設計担当の指定を確認してください。')
  }
  fields(plan, 'process', 'team')
  const people = [plan.process, plan.team].map((item, i) => {
    fields(item, 'model', 'effort')
    const { model, effort } = selected(item.model, item.effort, roster)
    return { role: i ? '組織デザイナー' : '業務デザイナー', modelId: model, model: roster[model]!, effort }
  })
  return { revision, stage: 'process', designers: people }
}

// Separate from the conversational queue: a slow planner must not block a
// correction. Each checkpoint compares the revision under the memory row lock.
export function createPlanning(
  store: ReturnType<typeof createMemoryStore>,
  api: Designers,
  resolve?: ResolveEmployee,
  readKnowledge?: ReadKnowledge,
) {
  const active = new Map<string, AbortController>()
  let closed = false
  // A new thread has a target before it has a job. Keep its full key for
  // scoped reads and omit the target only for the unlinked model roster.
  const rosterFor = ({ model, epoch }: MemoryRef) => api.roster({ model, epoch }, false)
  function cancel(scope: string) {
    active.get(scope)?.abort()
    active.delete(scope)
  }
  function dispatch(scope: string, ref: MemoryRef, draft: HandoffFields, design: TeamDesign) {
    if (closed) return
    cancel(scope)
    const controller = new AbortController()
    active.set(scope, controller)
    const runtime = createAgents(controller.signal, resolve)
    const retained = design.agents?.filter((a) => a.outcome === 'completed') ?? []
    const agents = () => [...retained, ...runtime.snapshots()]
    const choose = (index: number) => {
      const roster = rosterFor(ref)
      const person = design.designers[index]
      if (!roster || roster[person.modelId] !== person.model)
        throw Error('設計担当の接続を確認してください。')
      return selected(person.modelId, person.effort, roster)
    }
    async function save(changes: Partial<TeamDesign>) {
      const next = { ...design, ...changes, agents: agents() }
      if (controller.signal.aborted || !(await store.saveDesign(scope, ref.epoch, design.stage, next)))
        return false
      design = next
      return !controller.signal.aborted
    }
    async function designStage<K extends 'process' | 'team'>(kind: K) {
      const index = kind === 'process' ? 0 : 1
      const { role, model } = design.designers[index]
      const process = design.process
      const knowledge = await readKnowledge?.(
        ref,
        [draft.brief, draft.outcome, ...draft.sources].join('\n'),
      )
      controller.signal.throwIfAborted()
      const result = await runtime.run<NonNullable<TeamDesign[K]>>({
        role,
        model,
        requireDraft: !!api.turn,
        task: {
          要件: draft,
          ...(process && { 工程案: process }),
          ...(knowledge && { 組織ナレッジ: knowledge }),
        },
        update: async () => {
          if (!(await save({}))) throw Error('設計案が更新されました。')
        },
        think: async (input, signal) => {
          const choice = choose(index)
          if (api.turn) return api.turn(kind, choice, input, signal)
          const value =
            kind === 'process'
              ? await api.process(draft, choice, signal)
              : await api.team(draft, process!, choice, signal)
          return { action: 'finish', value }
        },
      })
      return result.value
    }
    async function work() {
      try {
        const process = design.process ?? (await designStage('process'))
        if (design.stage === 'process' && !(await save({ stage: 'team', process }))) return
        const team = await designStage('team')
        await save({ stage: 'ready', team })
      } catch {
        await save({ stage: 'failed' }).catch(() => false)
      } finally {
        await runtime.close()
        if (active.get(scope) === controller) active.delete(scope)
      }
    }
    void work()
  }
  async function retry(scope: string, ref: MemoryRef, revision: number) {
    const page = await store.read(scope)
    const { design, handoff } = page
    if (
      closed ||
      !rosterFor(ref) ||
      !handoff ||
      page.pendingHandoff ||
      page.epoch !== ref.epoch ||
      design?.stage !== 'failed' ||
      design.revision !== revision
    )
      return false
    const next: TeamDesign = {
      ...design,
      agents: design.agents?.filter((a) => a.outcome === 'completed'),
      stage: design.process ? 'team' : 'process',
    }
    if (!(await store.saveDesign(scope, ref.epoch, 'failed', next))) return false
    const { through: _, ...draft } = handoff
    dispatch(scope, ref, draft, next)
    return true
  }
  return {
    dispatch,
    cancel,
    retry,
    close() {
      closed = true
      for (const scope of active.keys()) cancel(scope)
    },
  }
}

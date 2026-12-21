import { evidenceRule } from './reviewPolicy.ts'
import { limits } from './limits.ts'
import { consultModel } from './gateway.ts'
import { createAgents } from './agentRuntime.ts'
import type { AgentView, ResolveEmployee } from './agentTypes.ts'
import { hostedPosts, vivantPurpose, type BoardRole, type HostedPost } from './headquarters.ts'

// Only the sanitized issue from the runtime may be shown on a meeting record.
export class BoardAgentFailure extends Error {
  constructor(role: HostedPost, issue: string) {
    super(hostedPosts[role] + '（' + role + '）　' + issue)
  }
}

export function consultBoard(
  system: string,
  input: string,
  signal: AbortSignal,
  schema: Record<string, unknown>,
) {
  return consultModel(
    'sol',
    system,
    input,
    { effort: 'high', maxOutputTokens: limits.outputTokens.agent, signal },
    schema,
    'vivant_agent',
  )
}

export const duties: Record<BoardRole, string> = {
  CEO: 'Vivantの目的に対する責任を持つ。会社の行動指針に照らし、初回は何をどの品質で再現するか、再現をどう確かめるかを判断。移管後は個々の部門の効率よりも依頼から成果が届くまでの全体価値を重視。不要な転記、中間報告、待ち、重複、担当の細分化を探し、機能別組織に縛られない一気通貫のチームを検討する。',
  CAIO: 'AI人材・組織。職務分担、負荷と独立検証、配置や育成を判断。本部の固定品質検査は業務担当の定員外であり、同じ検査をチーム内に重複させない。報酬は改善機会・評価・推論資源配分の提案として扱う。自己申告や処理数だけで高評価にしない。',
  CTO: '基盤・知識資産。Vivant、モデル、接続先、成果物の品質と保守性、情報の流れが実現可能かを判断。',
  CFO: '資本・計算資源。人数、工程、推論回数、手戻りに対して移管効果が見合うかを判断。業務固有の生成負荷と本部の品質検査負荷を分け、両者の合計を一件の負荷として評価する。試行時の分析と審議は通常実行には含めない。実額や削減効果はデータがある場合のみ示す。',
  CRO: 'リスク・信頼。目的外利用、権限、誤り、越権、不可逆な操作、利益相反の防止策を独立に判断。',
}

export type BoardAsk = <T>(
  role: HostedPost,
  mission: string,
  data: object,
  schema: Record<string, unknown>,
  parse: (value: unknown) => T,
) => Promise<{ value: T; employeeId: string; revision: number }>

type Order<T> = {
  role: HostedPost
  mission: string
  instructions: string[]
  task: Record<string, unknown>
  model: string
  signal: AbortSignal
  resolve: ResolveEmployee
  update: (agents: AgentView[], turn: number) => Promise<void>
  infer: (system: string, input: string, signal: AbortSignal) => Promise<string>
  parse: (raw: unknown) => T
  repair?: (error: unknown) => string | undefined
}

// Every seat, including a new vote by the same employee, gets a fresh MAF
// session. A format correction stays inside that seat. No failed transport,
// business rejection or already valid vote is replayed.
export async function runBoardAgent<T>(order: Order<T>) {
  const { role, task, signal, resolve } = order
  signal.throwIfAborted()
  const system = [
    'あなたはVivantの' + hostedPosts[role] + '（' + role + '）。' + order.mission,
    '変更できないVivantの目的。' + vivantPurpose,
    evidenceRule,
    ...order.instructions,
    ...(task.組織ナレッジ
      ? [
          '過去の判断を今回の判断根拠に使った場合だけ、提示された出典の「記録 #番号」と、何を踏襲・変更・見送ったかを、指定された理由・分析・方針の説明欄に簡潔に添える。根拠のない番号を補わない。先例が無関係なら引用不要。作業指示・氏名・方針本文には番号を入れない。',
        ]
      : []),
  ].join('\n')
  const runtime = createAgents(signal, resolve)
  let invalid: unknown
  try {
    const { value } = await runtime.run<T>({
      role,
      name: hostedPosts[role],
      model: order.model,
      task,
      update: (_, agents, turn) => order.update(agents, turn),
      async think(input, owner) {
        const prompt = input.turn === 1 ? task : { ...task, 出力形式の補正: input.observations.at(-1) }
        const raw = await order.infer(system, JSON.stringify(prompt), owner)
        try {
          const parsed = order.parse(JSON.parse(raw))
          return { action: 'finish', value: parsed }
        } catch (error) {
          const issue = input.turn === 1 ? order.repair?.(error) : undefined
          if (issue) return { action: 'revise', issue: issue.slice(0, 270) }
          invalid = error
          throw error
        }
      },
    })
    const [agent] = runtime.snapshots()
    if (
      !agent.employeeId ||
      !agent.agent ||
      !agent.runtime ||
      agent.state !== 'released' ||
      agent.outcome !== 'completed' ||
      agent.turns < 1 ||
      agent.turns > (order.repair ? 2 : 1)
    )
      throw Error('担当の実行を確認できませんでした。')
    return { value, agent, employeeId: agent.employeeId, revision: agent.agent.revision }
  } catch (error) {
    signal.throwIfAborted()
    const issue = runtime.snapshots().find((a) => a.outcome === 'failed')?.issue
    if (issue) throw new BoardAgentFailure(role, issue)
    throw invalid ?? error
  } finally {
    await runtime.close()
  }
}

import type { AgentView } from './agentTypes.ts'
import type { BoardRole } from './headquarters.ts'

export type LabOp = 'extract' | 'transfer' | 'repeat' | 'draft' | 'audit'
export type LabStep = {
  op?: LabOp
  kind?: 'work' | 'draft' | 'verify'
  sourceName?: string
  role: string
  name: string
  instruction: string
  employeeId?: string
  output?: string
  turns?: number
  sessionId?: string
  revision?: number
}
export type LabJob = { title: string; steps: LabStep[] }
export type LabVote = {
  role: BoardRole
  name: string
  revision?: number
  approve: boolean
  reason: string
  risk: string
  directive: string
  employeeId: string
}
export type LabRound = {
  number: number
  at: string
  analysis: string
  design: string
  staffing: string
  proposal: LabJob
  proposals?: LabJob[]
  strategy?: 'keep' | 'merge' | 'redesign'
  connection?: string
  agents?: AgentView[]
  votes: LabVote[]
}
// Only these codes may leave the worker. Never forward model responses,
// service exceptions, provider URLs or an SDK stack trace on a failed run.
const problems = {
  json: 'モデルの返答をJSONとして読み取れませんでした。',
  shape: '担当の返答に不足または指定外の項目があります。',
  length: '担当の返答が項目ごとの文字数上限を超えました。',
  ballot: '投票内容と保留理由・改善指示が一致しません。',
  session: '担当の実行環境または社員IDを確認できませんでした。',
  task: '実験台帳への登録または工程の検証を完了できませんでした。',
  quality: '原票との不一致または最終成果の形式違反を検出し、切り替えを中止しました。',
  worker: '実験用プロセスが途中で終了しました。',
} as const
export type LabProblem = keyof typeof problems
export class LabError extends Error {
  readonly code: LabProblem
  constructor(code: LabProblem) {
    super(problems[code])
    this.code = code
  }
}

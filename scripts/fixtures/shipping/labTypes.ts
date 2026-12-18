import type { ResolveEmployee } from '../../../server/agentTypes.ts'
import type { NarrativeFields } from '../../../server/schema.ts'
import type { LabJob, LabRound } from '../../../server/labTypes.ts'
export {
  LabError,
  type LabJob,
  type LabRound,
  type LabStep,
  type LabProblem,
} from '../../../server/labTypes.ts'

export type LabMode = 'approve' | 'hold' | 'live'
export type LabOrder = { id: string; customer: string; promised: string; expected: string }
export type LabScenario = {
  company: string
  principles: NarrativeFields
  jobs: LabJob[]
  orders: LabOrder[]
  sampleRuns: number
  sampleDelays: number
}
export type LabSnapshot = {
  jobs: LabJob[]
  output: string
  metrics: {
    employees: number
    steps: number
    handoffs: number
    crossJobHandoffs: number
    turns: number
    jobs: number
  }
}
export type LabResult = {
  before: LabSnapshot
  after: LabSnapshot
  rounds: LabRound[]
  outcome: 'merged' | 'held' | 'retained' | 'redesigned'
  checks: {
    sameOutput: boolean
    independentReview: boolean
    humanApprovalRequired: boolean
    historyPreserved: boolean
  }
  suspended: number
  created: number
}
export type LabRun = {
  id: string
  engine?: 'autonomous'
  staffing?: 'redeploy'
  boardModel?: string
  boardCalls?: number
  origin?: 'cli' | 'app'
  mode: LabMode
  source?: { scenario: LabScenario; digest: string }
  startedAt: string
  endedAt?: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  progress: string
  calls: number
  result?: LabResult
  error?: string
  rounds: LabRound[]
}
export type LabState = {
  scenario: LabScenario
  live: boolean
  model: string
  boardModel?: string
  limit: number
  version: string
  runs: LabRun[]
}

export type LabReview = (resolve: ResolveEmployee, before: LabSnapshot) => Promise<LabRound[]>
export type LabInfer = (
  instructions: string,
  input: string,
  schema: Record<string, unknown>,
  channel?: 'board' | 'work',
) => Promise<string>

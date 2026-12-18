import type { AgentView } from './agentTypes.ts'
import type { FactCheckPlan } from './schema.ts'
// Conversation data shared by the local ledger, memory service and client.
export type MemoryEntry = {
  source: 'voice' | 'text'
  session: string
  index: number
  role: 'user' | 'assistant'
  text: string
  advice?: string
}
export type MemoryRecord = MemoryEntry & { id: number; at: string }
export type MemorySummary = { facts: string[]; open: string[]; next: string; through: number }
export type MemoryRef = { model: string; target?: string; epoch: number }
// This is a record of the interview. It has no model, endpoint, grant or execution fields.
export type HandoffFields = {
  brief: string
  outcome: string
  timing: string
  sources: string[]
  process: string[]
  rules: string[]
  open: string[]
  next: string
}
export type Handoff = HandoffFields & { through: number }
export type TeamDesign = {
  revision: number
  agents?: AgentView[]
  stage: 'process' | 'team' | 'ready' | 'failed'
  process?: {
    /** Absent on design proposals saved before the business designer named jobs. */
    title?: string
    /** Older designs without a proposal require both quality checks. */
    factCheck?: FactCheckPlan
    steps: { name: string; instruction: string; output: string; independent: boolean }[]
    connections: {
      name: string
      route: 'manual' | 'unknown' | 'API' | 'MCP' | 'A2A' | 'plugin' | 'WEB'
      scope: string
    }[]
    review: string
    questions: string[]
  }
  team?: { roles: { role: string; name?: string; mission: string }[]; assignment: number[] }
  designers: { role: string; model: string; modelId: 'primary' | 'sol' | 'astra'; effort: string }[]
}
export type HandoffCursor = {
  through: number
  boundary?: number
  updatedBy?: number
  draft?: HandoffFields
  design?: TeamDesign
}
export type MemoryView = {
  epoch: number
  entries: MemoryRecord[]
  summary?: MemorySummary
  hasMore: boolean
  status: 'idle' | 'summarizing' | 'failed'
  handoff?: Handoff
  design?: TeamDesign
  handoffStatus?: 'idle' | 'updating' | 'failed'
}

// A local registration target. This is never an Azure resource or a credential.
export type AgentReference = { name: string; revision: number }
export function agentNameFor(id: string) {
  return 'va-' + id.replaceAll('-', '')
}

export type Employee = {
  id: string
  agent?: AgentReference
  name?: string
  role: string
  scope: string
  status: 'active' | 'suspended' | 'retired'
  createdAt: string
  entra?: { tenantId: string; objectId: string }
  hrId?: string
}
export type EmployeeBinding = { employeeId: string; agent: AgentReference }
export type WorkerScope = { scope: string; kind: 'worker' | 'trial' }
export type ResolveEmployee = ((role: string) => Promise<EmployeeBinding>) & {
  headquarters?: boolean
  specialists?: ReadonlyMap<string, import('./hostedHayato.ts').SpecialistRuntime>
  /** Commissioned and trial seats are addressed by employee ID, never by their shared job title. */
  worker?: WorkerScope & { roleFor?: (role: string) => string }
  workers?: ReadonlyMap<string, import('./hostedHayato.ts').SpecialistRuntime>
}
export function sameBinding(a: Partial<EmployeeBinding>, b: Partial<EmployeeBinding>) {
  return (
    a.employeeId === b.employeeId &&
    a.agent?.name === b.agent?.name &&
    a.agent?.revision === b.agent?.revision
  )
}

// Serializable boundary between the host and a per-role process. No provider
// credentials, host callbacks or database handles cross this boundary.
export type AgentView = {
  id: string
  trialPosting?: { scope: string; role: string; planned?: EmployeeBinding }
  agent?: AgentReference
  name?: string
  employeeId?: string
  runtime?: {
    name: 'Microsoft Agent Framework'
    version: string
    sessionId: string
    pid: number
    hostedVersion?: string
  }
  role: string
  model: string
  state: 'starting' | 'working' | 'checking' | 'waiting' | 'released'
  turns: number
  limit: number
  tools: string[]
  outcome?: 'completed' | 'failed' | 'cancelled' | 'interrupted'
  issue?: string
  startedAt: string
  endedAt?: string
}
export type TurnInput = {
  task: Record<string, unknown>
  turn: number
  remaining: number
  tools: ('search' | 'inspect')[]
  observations: string[]
  /** Tracked locally per step. The SDK accepts a single revision request. */
  revised?: boolean
  memory: string[]
  draft?: unknown
}
export type TurnAction =
  | { action: 'search' | 'inspect'; query: string }
  | { action: 'propose' | 'finish'; value: unknown }
  | { action: 'accept' }
  | { action: 'revise'; issue: string }

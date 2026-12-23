import type { Endpoint } from './gateway.ts'
import type { LedgerRecord } from './ledger.ts'
import type { AgentReference, AgentView, Employee } from './agentTypes.ts'
import type { BoardRole, QualityRole } from './headquarters.ts'

export const hayatoVoice = 'harema'

export const routes = {
  unknown: '接続方法を相談したい',
  manual: '自分で内容を渡す',
  WEB: 'Web検索・公開ページ',
  API: 'API / OpenAPI',
  MCP: 'MCP',
  A2A: 'A2A',
  plugin: '専用プラグインを検討',
} as const
export type Source = {
  name: string
  scope: string
  route: keyof typeof routes
  operation: string
  endpoint: string
}
export type Step = { role: string; name?: string; instruction: string }
export type NarrativeFields = {
  mission: string
  vision: string
  values: string
  story: string
  priorities: string
  boundaries: string
}
export type CompanyPage = { name: string; url: string; text: string; kind: 'html' | 'pdf' }
export type CompanyTrait = {
  label: string
  value: string
  confidence: 'high' | 'medium' | 'low'
  evidence: string
  url?: string
}
export type CompanyDocumentReport = {
  url: string
  name: string
  kind?: 'html' | 'pdf'
  status: 'read' | 'skipped' | 'failed' | 'pending'
  reason?: string
  used?: string[]
  analysis?: { model: 'read' | 'layout'; pages: string; status: 'used' | 'failed' | 'limit' }
}
export type CompanyStrategy = {
  text: string
  quote: string
  name: string
  url: string
  page?: number
}
export type CompanyResearch = {
  url: string
  scope?: string
  profile: CompanyTrait[]
  strategy: CompanyStrategy[]
  reviewedAt?: string
}
export type CompanyReview = {
  items: { name: string; url: string; status: 'same' | 'changed' | 'unavailable'; fields: string[] }[]
}
export type CompanyProgress = {
  stage: 'discover' | 'profile' | 'collect' | 'organize' | 'refine'
  profile?: CompanyTrait[]
  plan?: string[]
  discovered: number
  read: number
  pdfs: number
  skipped: number
  current?: string
}
export type CompanySummary = Omit<CompanyProgress, 'stage' | 'current'> & {
  modelName?: string
  sitemaps: number
  partial: boolean
  ocr?: number
  layout?: number
  unreadablePdfs?: number
  language?: boolean
  warnings?: string[]
  documents?: CompanyDocumentReport[]
  externalLinks?: { url: string; name: string }[]
  strategy?: CompanyStrategy[]
  passes?: number
  durationMs?: number
}
export type NarrativeSource = {
  kind?: CompanyPage['kind']
  name: string
  url?: string
  quotes: Partial<Record<keyof NarrativeFields, string>>
  pages?: Partial<Record<keyof NarrativeFields, number>>
}
export type CompanyNarrative = NarrativeFields & {
  version: number
  at: string
  principles: Record<BoardRole, string>
  sources?: NarrativeSource[]
  research?: CompanyResearch
}
export type BoardPolicy = {
  role: BoardRole
  version: number
  principle: string
  why: string
  meeting: string
  active: boolean
  at: string
}
export type ExecutionEffort = 'low' | 'medium' | 'high'
export type ResearchServices = { documents?: string; language?: string }
export type ModelApi = 'text' | 'image' | 'embedding' | 'voice' | 'decision'
export type ServiceOptions = {
  region?: string
  knowledgeBase?: string
  projectId?: string
  publishedName?: string
  prediction?: 'classify' | 'detect'
}
export type ModelRoute = {
  /** Undefined is a legacy route. Null keeps an unresolved draft inactive. */
  api?: ModelApi | null
  endpoint: string
  deployment: string
  auth: 'entra' | 'key'
  keyEnv?: string
  gateway?: true
  serviceOptions?: ServiceOptions
}
export type ModelPlugin = {
  suggestedApi?: ModelApi
  check?: { ok: boolean; at: string }
  documentModels?: import('./pluginRoute.ts').DocumentModel[]
  apim?: boolean
  operation?: import('./pluginRoute.ts').PluginOperation
  managedURL?: string
  gateway?: string
  service?: string
  reasoningProfile?: 'fast' | 'general' | 'analytical' | 'deep'
  retirement?: string
  retiringSoon?: boolean
  connection?: ModelRoute
  managed?: boolean
  directKey?: boolean
  configurable?: boolean
  id: string
  name: string
  purpose: string
  kind: ModelConnection['kind'] | 'voice' | 'speech' | 'other'
  deployments: string[]
  deployment?: string
  status: 'candidate' | 'registered' | 'enabled'
  reason?: string
  usage?: string
}
export type ModelGrant = {
  documentModels?: import('./pluginRoute.ts').DocumentModel[]
  connection?: ModelRoute
  id: string
  deployment?: string
  enabled: boolean
  binding?: string
}
export type ModelConnection = {
  id: string
  name: string
  kind: 'text' | 'image' | 'embedding' | 'decision'
  status: 'ready' | 'unavailable' | 'unconfigured'
  deployment?: string
  efforts: ExecutionEffort[]
  purpose: string
}
export type BusinessDecision = {
  question: string
  options: { label: string; criterion: string }[]
}
export type WorkTool = { kind: 'embedding' | 'image' | 'tts' | 'stt'; model: string; reason: string }
export type WorkAsset = {
  kind: 'image' | 'tts'
  model: string
  mime: 'image/png' | 'audio/ogg' | 'audio/wav'
  base64: string
}
export type WorkBranch = { label: string; next: number | 'end' | 'hold'; maxRepeats?: number }
export type ModelEvaluation = {
  winner: string
  cases: number
  scores: { model: string; correct: number; meanMs: number; estimatedYen?: number }[]
  basis: string
}
export type ExecutionChoice = {
  model: string
  name: string
  effort: ExecutionEffort
  reason: string
  decision?: BusinessDecision
  tools?: WorkTool[]
  branches?: WorkBranch[]
  evaluation?: ModelEvaluation
  comparisons?: ModelEvaluation[]
}
export type ExecutionPlan = {
  steps: ExecutionChoice[]
  quality: Partial<Record<QualityRole, ExecutionChoice>>
  router: string
}
export type FactCheckPlan = { required: boolean; reason: string }
export type PortfolioJob = {
  executionPlan?: ExecutionPlan
  factCheck?: FactCheckPlan
  id: string
  title: string
  steps: Step[]
}
export type PortfolioReport = {
  meetingId?: string
  trialAgents?: AgentView[]
  status: 'pending' | 'applied' | 'held' | 'kept' | 'rejected' | 'failed'
  before: PortfolioJob[]
  after: PortfolioJob[]
  moves: {
    name: string
    employeeId?: string
    from?: string
    to?: string
    status: '続投' | '異動' | '休止' | '新規'
  }[]
  check?: string
}
export type PortfolioInput = {
  audio?: string
  at: string
  digest: string
  text: string
  references: { source: string; text: string }[]
}
export type PendingPortfolio = {
  id: string
  target: string
  portfolio: PortfolioReport
  rounds: BoardDecision[]
  versions: string[]
  groups: string[][]
  transfers: import('./directory.ts').Transfer[]
  references: BoardPolicy[]
}
export type BoardMinute = {
  // Read-time navigation only. Never persist a link across a visibility change.
  related?: { seq: number; relation: 'prior' | 'proposal' | 'decision' | 'review'; title: string }[]
  previousDecision?: string
  staff?: { employeeId: string; role: string; name?: string }[]
  portfolio?: PortfolioReport
  seq: number
  id: string
  at: string
  target: string
  title: string
  kind: 'launch' | 'regular' | 'human'
  rounds: BoardDecision[]
  references: BoardPolicy[]
  policy?: BoardPolicy
  summary: string
}
export type BoardKnowledge = { policies: BoardPolicy[]; minutes: BoardMinute[]; total: number }
export type BoardVote = {
  remedy?: 'none' | 'redesign' | 'input' | 'measurement' | 'human'
  supportPolicy?: boolean
  role: BoardRole
  name: string
  employeeId: string
  revision: number
  approve: boolean
  reason: string
  directive: string
  risk?: string
}
export type QualityCheck = {
  correction?: 'draft' | 'clarify' | 'design'
  role: QualityRole
  status: 'pass' | 'revise' | 'insufficient'
  reason: string
  agent: AgentView
}
export type QualityRound = {
  checks: QualityCheck[]
  digest: string
  change?: { role: string; summary: string; added: number; removed: number }
}
export type QualityHistory = {
  initialAuthor?: AgentView
  rounds: QualityRound[]
  revisions: AgentView[]
  stop: 'passed' | 'limit' | 'unchanged' | 'repeated' | 'input' | 'unavailable' | 'budget' | 'interrupted'
}
export type TrialReport = {
  executionPlan?: ExecutionPlan
  factCheck?: FactCheckPlan
  portfolioChecks?: {
    qualityHistory?: QualityHistory
    id: string
    path?: number[]
    executionPlan?: ExecutionPlan
    factCheck?: FactCheckPlan
  }[]
  quality?: QualityCheck[]
  qualityHistory?: QualityHistory
  id: string
  outputDigest?: string
  remedy?: 'none' | 'redesign' | 'input' | 'measurement'
  preId: string
  at: string
  attempt: number
  passed: boolean
  evidence: string
  digest: string
  agents: AgentView[]
}
export type BoardDecision = {
  meter?: string
  redesignStopped?: 'unchanged'
  stage?: 'pre' | 'post' | 'monitor'
  trial?: TrialReport
  portfolio?: { design: string; staffing: string; plans: PortfolioJob[] }
  charter?: number
  policyProposal?: {
    role: BoardRole
    action: 'keep' | 'adopt' | 'revise' | 'retire'
    principle: string
    why: string
  }
  round?: number
  risks?: { role: BoardRole; risk: string; mitigation: string }[]
  human?: { edit?: true; accept: boolean; reason: string; at: string }
  proposal?: { executionPlan?: ExecutionPlan; factCheck?: FactCheckPlan; steps: Step[]; sources: Source[] }
  id: string
  at: string
  kind: 'launch' | 'health' | 'improvement'
  status: 'approved' | 'held'
  fingerprint: string
  votes: BoardVote[]
  analysis?: string
  connection?: string
  agents: AgentView[]
  changes?: Step[]
  directives?: string[]
  period?: { since: string; runs: number; failed: number; turns: number }
  metrics: { runs: number; failed: number; turns: number; employees: number }
}
export type Turn = {
  remembered?: boolean
  question: string
  answer: string
  model: string
  advice?: { session: string; label: string }
}
export type Result = {
  priceReview?: PriceReview
  reviewDigest?: string
  scheduledFor?: string
  inputDigest?: string
  knowledgeSources?: string[]
  webSources?: { source: string; url: string; title: string; fetchedAt: string; scope?: string }[]
  advisory?: import('./advisory.ts').AdvisoryRecord
  reference?: string
  /** Only a committed, independently reviewed blog run has an author. */
  blogAuthor?: { day: string; role: BoardRole; name: string; agent: AgentView }
  executionPlan?: ExecutionPlan
  factCheck?: FactCheckPlan
  quality?: QualityCheck[]
  qualityHistory?: QualityHistory
  at: string
  model: string
  steps: (Step & {
    id: string
    output: string
    stepNumber?: number
    assets?: WorkAsset[]
    transcript?: string
  })[]
  agents?: AgentView[]
}
export type SchedulePlan = {
  frequency: 'daily' | 'weekdays' | 'weekly'
  weekday?: number
  time: string
  timeZone: string
  budgetYen?: number
}
export type WorkSchedule = SchedulePlan & {
  enabled: boolean
  nextAt: string
  status: 'scheduled' | 'paused' | 'waiting' | 'running' | 'held' | 'completed' | 'recovering'
  reason?: string
  lastAt?: string
  lastRun?: string
  completedSteps?: number
  digest: string
}
export type Assignment = {
  schedule?: WorkSchedule
  interruption?: {
    reference: string
    scheduledFor: string
    inputDigest?: string
    completedSteps: number
    stage: string
    acknowledgedAt?: string
  }
  /** A shared business outcome. Grouping never merges approval or access scopes. */
  valueGroup?: { id: string; title: string; outcome: string }
  interruptedReview?: { at: string; issue: string; rounds: import('./board.ts').ReviewProgress[] }
  /** Only seeded server-side. Binds the protected job to its input and effect. */
  presetId?: PresetId
  /** Approval of a shipped workflow. Identifies the incumbents without recording votes. */
  presetApproval?: {
    version: 1
    at: string
    fingerprint: string
    charter?: number
    seats: Pick<BoardVote, 'role' | 'employeeId' | 'revision'>[]
  }
  /** First retrieval of public connection candidates before any model is authorized. */
  presetBootstrapAt?: string
  presetAttemptAt?: string
  executionPlan?: ExecutionPlan
  factCheck?: FactCheckPlan
  lastQualityHold?: {
    qualityHistory?: QualityHistory
    steps?: Pick<Step, 'role' | 'name'>[]
    executionPlan?: ExecutionPlan
    factCheck?: FactCheckPlan
    at: string
    quality: QualityCheck[]
  }
  candidate?: {
    decision: BoardDecision
    baseline: string
    attempt: number
    revisions?: number
    periodic: boolean
  }
  lastReview?: BoardDecision
  /** The approved routine continues. Only the proposed change needs fresh evidence. */
  improvementFollowUp?: { monitorId: string; decision: BoardDecision }
  reviewError?: string
  lastPortfolioAt?: string
  supersededBy?: string[]
  predecessors?: string[]
  portfolioMeeting?: string
  id: string
  board?: BoardDecision
  boardHistory?: BoardDecision[]
  nextReviewAt?: string
  boardError?: string
  boardQueue?: 'launch' | 'start' | 'monitor'
  queueDigest?: string
  failedRuns?: number
  failedTurns?: number
  designAgents?: AgentView[]
  namingAgent?: AgentView
  /** Display metadata only. The originating request remains bound to the approval via brief. */
  title?: string
  titleAgent?: AgentView
  brief: string
  intakeQuestions?: string[]
  outcome: string
  sources: Source[]
  rules: string
  discussion: Turn[]
  steps: Step[]
  model: string
  approved: boolean
  results: Result[]
}
export type Setup = {
  conversation?: { model: string; binding: string }
  execution?: string
  board?: string
  completedAt?: string
  bindings?: Record<string, string>
}
export type ModelRole = 'text' | 'voice' | 'board' | 'astra' | 'decision' | 'execution'
export type RoleBindings = Partial<Record<ModelRole, { model: string; binding: string; anchor?: string[] }>>
export type ModelNotice = {
  model: string
  retirement: string
  uses: string[]
  candidates: string[]
  preparation: string
  status: 'pending' | 'prepare' | 'failed'
  remaining: number
}
export type ModelVote = {
  seat: string
  approve: boolean
  reason: string
  employeeId: string
  revision: number
}
export type ModelReview = {
  key?: string
  role: ModelRole
  from: string
  to: string
  at: string
  status: 'applied' | 'rejected' | 'failed'
  detail: string
  before?: ModelVote[]
  trial?: string
  after?: ModelVote[]
}
export type Session = {
  /** Server-only recovery journal for the reserved occurrence. */
  scheduledWork?: import('./recurring.ts').ScheduledWork
  roleBindings?: RoleBindings
  modelReviews?: ModelReview[]
  modelAttempts?: Partial<Record<ModelRole, { key: string; at: string }>>
  setup?: Setup
  modelGrants?: ModelGrant[]
  catalogAttemptAt?: string
  catalogIssue?: string
  /** Public meters for display only, until the first reviewed price update. */
  setupRates?: { asOf: string; data: OfficialRate[] }
  setupRatesIssue?: string
  /** Display-only category overrides. Omitted entries use the model or connector defaults. */
  connectionTags?: Record<string, string[]>
  /** Server only, most recent successful input per active assignment. */
  portfolioInputs?: Record<string, PortfolioInput>
  pendingPortfolio?: PendingPortfolio
  nextPortfolioAt?: string
  narrative?: CompanyNarrative
  narrativeHistory?: CompanyNarrative[]
  threads?: import('./threads.ts').Thread[]
  assignments: Assignment[]
  trash?: { job: Assignment; deletedAt: string }[]
  chat: Turn[]
  lastAgents?: { target: string; agents: AgentView[] }
  active?: {
    review?: import('./board.ts').ReviewProgress
    previousReviews?: import('./board.ts').ReviewProgress[]
    decision?: string
    human?: NonNullable<BoardDecision['human']>
    id: string
    target: string
    action: string
    since: string
    role: string
    agent?: string
    agents?: AgentView[]
    step?: number
    advising?: string
  }
  concurrentChat?: { id: string; target: string; advising?: string }
}
export type ThreadActivity = { at: string; draft?: string; model: string; firstText?: string }
export type PriceReview = {
  asOf: string
  initial: boolean
  matching?: {
    accepted: number
    reused: number
    pending: { name: string; reason: string }[]
    failed?: boolean
  }
  rows: {
    ref: string
    current: OfficialRate
    previous?: Pick<OfficialRate, 'yen' | 'effective'>
    unitLabel: string
    change: 'initial' | 'added' | 'increase' | 'decrease' | 'unchanged'
    changePercent?: number
  }[]
}
export type OfficialRate = {
  model: string
  meterId: string
  meter: string
  skuMismatch?: true
  match?: { sku: string; product: string; reason: string }
  region: string
  unit: string
  yen: number
  effective: string
  kind: 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'other'
  perMillion?: number
}
export type AzureService = {
  id: string
  name: string
  state: 'available' | 'retiring' | 'retired'
  url: string
}
export type OfficialCatalog = {
  services?: AzureService[]
  serviceSource?: string
  servicesAsOf?: string
  servicesWarning?: string
  asOf: string
  region: string
  models: {
    id: string
    provider: string
    purpose: string
    regions: string[]
    offerings?: { type: string; version: string; regions: string[] }[]
    interfaces?: string[]
    documented?: boolean
    retirement?: string
    version?: string
    deployed?: boolean
    globalStandard?: boolean
    retirements?: { version: string; date: string }[]
  }[]
  source: string
}
export type ModelAvailability = { model: string; available: boolean; reason: string; checkedAt?: string }
export type PresetId = 'prices' | 'catalog' | 'daily' | 'weekly' | 'blog' | 'advisory'
export type BlogPost = {
  id: string
  jobId: string
  publishedAt: string
  role: BoardRole
  name: string
  title: string
  body: string
}
export type PresetJob = {
  id: PresetId
  title: string
  description: string
  frequency: string
  status: 'scheduled' | 'waiting' | 'running' | 'done' | 'error'
  lastAt?: string
  nextAt?: string
  summary: string
}
export type CostTotal = {
  /** Dashboard-only estimate for usage before the first reviewed price list. */
  initialEstimate?: { calls: number; yen: number; assumedUncached: number }
  unsupported?: number
  awaitingRates?: number
  documentReadPages?: number
  documentLayoutPages?: number
  missingDocumentPages?: number
  languageRecords?: number
  missingLanguageRecords?: number
  webSearchRequests?: number
  webSearchUnpriced?: number
  webSearchYen?: number
  yen: number
  calls: number
  unpriced: number
  inputTokens: number
  outputTokens: number
  seconds: number
}
export type CostGroup = CostTotal & { key: string }
export type CostSummary = {
  since: string
  total: CostTotal
  month: CostTotal
  byReference?: CostGroup[]
  byJob: CostGroup[]
  byPhase: CostGroup[]
  byModel: CostGroup[]
  recent: (CostTotal & { reference: string; target: string; phase: string; at: string })[]
}
export type Dashboard = LedgerRecord<Session> & {
  modelLifecycle?: { notices: ModelNotice[]; reviews: ModelReview[] }
  setupOptions?: {
    researchModel?: { id: string; name: string; effort: 'high' }
    researchServices?: ResearchServices
    activeBoard?: string
    activeExecution?: string
    text: string
    voice: string
    boardCandidates: string[]
    execution: string[]
    board: string[]
    automatic: boolean
  }
  blog?: BlogPost[]
  costs?: CostSummary
  availability?: ModelAvailability[]
  presets?: PresetJob[]
  officialCatalog?: OfficialCatalog
  rates?: OfficialRate[]
  portfolioDueAt?: string
  portfolioTargets?: string[]
  boardKnowledge?: BoardKnowledge
  runtime?: 'azure' | 'local'
  threadActivity?: Record<string, ThreadActivity>
  directory?: Employee[]
  hayato?: {
    hosted?: boolean
    hostedVersion?: string
    cleanup?: { pending: number; confirmed: number }
    employeeId: string
    agent?: AgentReference
    id: string
    state: 'ready' | 'working' | 'offline'
    name: 'Microsoft Agent Framework'
    version?: string
    pid?: number
    sessions: number
    runs: number
  }
  endpoints: Endpoint[]
  organization?: { model?: string; voice: boolean }
  advisors?: string[]
  modelCatalog?: ModelConnection[]
  modelPlugins?: ModelPlugin[]
  copilotStudioEnabled?: boolean
  knowledgeSearch?:
    | { label: string; consultation: boolean; workflow: boolean; count: number; approved: boolean }[]
    | 'invalid'
  modelConnectionDefaults?: { directKey: boolean; gateway?: string }
  catalogIssue?: string
  speech?: boolean
  boardRoute?: { executionModel: string; name: string; effort: 'high' }
  decision?: { name: string }
  defaults?: { secretary?: string; design?: string; execution?: string }
  voice?: { configured: boolean; retryAfterSeconds: number; name?: string }
}
export type Command =
  | { action: 'schedule'; mode: 'acknowledge'; target: string; reference: string }
  | { action: 'schedule'; target: string; mode: 'save'; plan: SchedulePlan }
  | { action: 'schedule'; target: string; mode: 'pause' | 'resume' | 'cancel' }
  | {
      action: 'modelPlugin'
      target: string
      operation: 'register' | 'update' | 'enable' | 'disable' | 'remove'
      connection?: ModelRoute
      apiKey?: string
      deployment?: string
    }
  | { action: 'refreshCatalog' }
  | { action: 'refreshSetupRates' }
  | { action: 'setup'; operation: 'conversation'; text: string }
  | { action: 'setup'; operation: 'select'; execution: string; board: string }
  | { action: 'setup'; operation: 'start' }
  | {
      action: 'setValueGroup'
      target: string
      group: null | { id: string } | { title: string; outcome: string }
    }
  | { action: 'setConnectionTags'; target: string; tags: string[] }
  | {
      action: 'narrative'
      fields: NarrativeFields
      version: number
      sources?: NarrativeSource[]
      research?: CompanyResearch
    }
  | { action: 'newThread' }
  | { action: 'renameThread'; target?: string; title: string }
  | { action: 'archiveThread'; target?: string; archived: boolean }
  | { action: 'commission'; text: string }
  | { action: 'trashJob' | 'restoreJob'; target: string }
  | { action: 'outcome' | 'rules'; target: string; text: string }
  | { action: 'source'; target: string; source: Source; index: number }
  | { action: 'remove'; target: string; index: number }
  | { action: 'plan'; target: string; steps: Step[]; model: string }
  | { action: 'approve'; target: string; startAfterApproval?: boolean }
  | { action: 'trial'; target: string; decision: string; text: string; audio?: string }
  | { action: 'reviewBoard'; target: string }
  | { action: 'reviewPortfolio'; target: string }
  | { action: 'resolvePortfolio'; target: string; decision: string; accept: boolean; reason: string }
  | {
      action: 'humanDecision'
      edit?: true
      target: string
      decision: string
      accept: boolean
      reason: string
    }
  | { action: 'reopen'; target: string }
  | { action: 'design'; target: string; model: string; executionModel?: string; submitBoard?: boolean }
  | { action: 'nameTeam'; target: string }
  | { action: 'nameJob'; target: string }
  | {
      action: 'chat'
      memoryEpoch?: number
      text: string
      model: string
      target?: string
    }
  | { action: 'forget'; memoryEpoch: number; model: string; target?: string }
  | {
      action: 'intake'
      memoryEpoch?: number
      model: string
      target?: string
      reviewed?: boolean
      submitBoard?: boolean
      handoffThrough?: number
      designRevision?: number
    }
  | { action: 'run'; target: string; text: string; audio?: string }
export function jobTitle(job: Pick<Assignment, 'title' | 'brief'>) {
  return job.title ?? job.brief
}
export function missing(job: Assignment, endpoints: Endpoint[]) {
  const needs: string[] = []
  if (!job.outcome) needs.push('成果と完了条件')
  if (!job.rules) needs.push('手順・承認条件')
  if (!job.steps.length) needs.push('担当と工程')
  if (!job.sources.length) needs.push('情報源')
  for (const source of job.sources) {
    if (
      source.route !== 'manual' &&
      !endpoints.some((c) => c.id === source.endpoint && c.protocol === source.route)
    )
      needs.push(source.name + 'の接続先')
  }
  if (!endpoints.some((c) => c.id === job.model && c.protocol === 'LLM')) needs.push('実行モデル')
  return needs
}
export function phase(job: Assignment) {
  if (job.supersededBy?.length) return '再編済み'
  if (job.candidate) return '試行待ち'
  if (job.approved) return '承認済み'
  if (job.steps.length) return '設計案'
  if (job.outcome && job.sources.length && job.rules) return '設計待ち'
  return '要件整理'
}
export const formats = {
  chat: 'Chat Completions',
  responses: 'Responses API',
  messages: 'Messages API',
  interactions: 'Interactions API',
}
export function pluginRequest(source: Source) {
  return {
    kind: 'connector-requirement',
    version: 1,
    source: source.name,
    requestedScope: source.scope,
    existingInterface: source.operation || null,
    checks: ['提供元の仕様確認', '認証と最小権限の確認', '読み取りテスト', '利用承認'],
    status: 'draft',
  }
}

// Product budgets, independent of provider context windows. Keep this module
// pure: authoring controls, validators and model schemas import the same values.
export const limits = {
  workflow: {
    titleLength: 24,
    steps: 8,
    // The designer sets the smaller per-edge budget before approval.
    maxRepeats: 5,
    sources: 8,
    roleLength: 60,
    sourceNameLength: 100,
    items: 8,
    questions: 3,
    questionLength: 150,
    nextLength: 200,
  },
  // Initial design/trial plus up to two revisions before human escalation.
  reviewAttempts: 3,
  qualityRevisions: 3,
  weeklyJobs: 8,
  // One set of ingestion budgets for the company's reference documents.
  materials: { files: 5, fileMiB: 8, expandedMiB: 32, characters: 40_000, citations: 12 },
  company: {
    documents: 24,
    sitemaps: 24,
    entries: 50_000,
    pdfMiB: 16,
    pdfCharacters: 750_000,
    ocrDocuments: 3,
    ocrPages: 10,
  },
  modelRequestMs: 28 * 60_000,
  readSource: { bytes: 256 * 1024, timeoutMs: 8000 },
  voice: { chunk: 1000, liveQuery: 2000 },
  // Context excerpts used for retrieval only. New handover turns remain intact.
  context: {
    handoffBatch: 8000,
    priorUtterance: 600,
    boardDecisions: 3000,
    weeklyStepOutputs: 3600,
    weeklyFinalOutputs: 5600,
    weeklyPrior: 5,
    weeklyPriorDirective: 460,
    dailyResults: 8,
    chatTurns: 4,
    priorAnswer: 6000,
  },
  turnsPerStep: 4,
  // Per request, including reasoning tokens when billed by the provider.
  outputTokens: {
    agent: 9000,
    handoff: 2400,
    process: 5200,
    team: 2800,
    maximum: 16384,
    minimum: 16,
    routing: 2048,
    voiceRouting: 1024,
    advice: 4096,
    synthesis: 6144,
    messages: 4096,
  },
  // A transport envelope, not a character count on the contents of a field.
  // Also passed to both local Python entry points by agentProcess.ts.
  messageBytes: 1024 * 1024,
} as const

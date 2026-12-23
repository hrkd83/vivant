import { createHash } from 'node:crypto'
import { approvedView } from './board.ts'
import type { AgentView } from '../../server/agentTypes.ts'
import type { Assignment, QualityCheck, Result } from '../../server/schema.ts'

export const time = Date.UTC(2026, 11, 23, 7, 44, 15, 123)
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export function actor(id: string, role: string): AgentView {
  return {
    id,
    role,
    employeeId: 'private-' + id,
    runtime: {
      name: 'Microsoft Agent Framework',
      version: '1',
      sessionId: 'private-session-' + id,
      pid: 1,
    },
    model: 'private-model',
    state: 'released',
    outcome: 'completed',
    turns: 1,
    limit: 1,
    tools: [],
    startedAt: new Date(time - 1000).toISOString(),
  }
}

export function delivery(at = time, output = '再請求は翌日に確認します。続きの説明は省略します。'): Result {
  const quality = (['ファクトチェッカー', '独立レビュー担当'] as const).map((role): QualityCheck => ({
    role,
    status: 'pass',
    reason: 'private-reason',
    agent: actor(role, role),
  }))
  return {
    at: new Date(at).toISOString(),
    reference: 'private-reference-' + at,
    model: 'private-model',
    steps: [
      {
        id: 'draft',
        role: '集計',
        instruction: 'private-draft',
        output: 'private-output',
        transcript: 'private-audio',
      },
      { id: 'final', role: '報告', instruction: 'private-instruction', output },
    ],
    agents: [actor('draft', '集計'), actor('final', '報告')],
    quality,
    qualityHistory: {
      rounds: [{ checks: structuredClone(quality), digest: digest(output) }],
      stop: 'passed',
      revisions: [],
    },
  }
}

export function reviewedAssignment(results = [delivery()]): Assignment {
  const job = approvedView({
    id: 'monthly',
    title: '月次請求の確認',
    approved: false,
    brief: 'private-request',
    rules: 'private-rules',
    outcome: 'private-output',
    model: 'private-model',
    discussion: [{ question: 'private-question', answer: 'private-answer', model: 'private-model' }],
    sources: [
      { name: 'private-source', scope: 'private-scope', route: 'manual', endpoint: '', operation: '' },
    ],
    steps: [
      {
        role: '集計',
        name: 'private-name',
        instruction: '請求書の集計\n責務　private-mission\nprivate-input\n成果　private-outcome',
      },
      { role: '報告', instruction: 'private-unstructured' },
    ],
    results,
  })
  job.board!.proposal = { steps: structuredClone(job.steps), sources: structuredClone(job.sources) }
  return job
}

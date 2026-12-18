// Tests that start *after* a vote use a complete, design-bound snapshot.
// These helpers have no command handler and are not part of either image.
import assert from 'node:assert/strict'
import type { Employee } from '../../server/agentTypes.ts'
import { designDigest, recordDecision, seats } from '../../server/boardPolicy.ts'
import { boardNames } from '../../server/headquarters.ts'
import type { openLedger } from '../../server/ledger.ts'
import type { Assignment, Session } from '../../server/schema.ts'

import { makeNarrative } from '../../server/narrative.ts'
export const fixtureNarrative = makeNarrative(
  {
    mission: '顧客の時間を守る',
    vision: '迅速な確認',
    values: '事実に基づく',
    priorities: '品質を優先',
    boundaries: '社外送信は人が決定',
    story: '共同研究から創業',
  },
  1,
)
type DB = Awaited<ReturnType<typeof openLedger<Session>>>

export function approvedFixture(job: Assignment, employees: Employee[]) {
  const approved = structuredClone(job)
  const votes = seats.map((role) => {
    const member = employees.find((e) => e.scope === 'platform' && e.status === 'active' && e.role === role)
    assert.ok(member?.agent && member.name === boardNames[role])
    return {
      role,
      name: member.name,
      employeeId: member.id,
      revision: member.agent.revision,
      approve: true,
      reason: '試験用の決議',
      directive: '',
    }
  })
  recordDecision(approved, {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    kind: 'launch',
    charter: 1,
    status: 'approved',
    fingerprint: designDigest(approved),
    votes,
    agents: [],
    metrics: { runs: 0, failed: 0, turns: 0, employees: new Set(job.steps.map((s) => s.role)).size },
  })
  return approved
}

// Standalone presentation snapshots have no employee directory.
export function approvedView(job: Assignment) {
  return approvedFixture(
    job,
    seats.map((role) => ({
      id: 'fixture-' + role,
      agent: { name: 'fixture-' + role, revision: 1 },
      role,
      scope: 'platform',
      status: 'active',
      name: boardNames[role],
      createdAt: '2026-01-01T00:00:00Z',
    })),
  )
}

export function approvalEntry(previous: Session, target: string, employees: Employee[]) {
  const state = structuredClone(previous)
  state.narrative ??= fixtureNarrative
  const index = state.assignments.findIndex((job) => job.id === target)
  assert.ok(index >= 0)
  const job = approvedFixture(state.assignments[index], employees)
  state.assignments[index] = job
  return {
    state,
    teamChange: job,
    event: { action: 'approve', target, actor: 'AI経営ボード', label: '試験用の決議' },
  }
}

export async function seedApproval(db: DB, target: string, id: string = crypto.randomUUID(), seq?: number) {
  const employees = await db.directory.list()
  return db.change(id, seq ?? (await db.read())!.seq, (previous) =>
    approvalEntry(previous!, target, employees),
  )
}

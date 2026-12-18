import assert from 'node:assert/strict'
import test from 'node:test'
import { change, Invalid } from './platform.ts'
import type { Assignment, BoardDecision, BoardMinute, Dashboard, Session } from './schema.ts'
import { jobRounds, nextStep } from '../src/journey.ts'

function fixture() {
  const r = {
    id: 'r',
    stage: 'pre',
    status: 'held',
    charter: 1,
    at: '2026-12-18T01:00:00Z',
  } as BoardDecision
  const job = {
    id: 'job',
    lastReview: r,
    approved: false,
    results: [],
    steps: [],
    sources: [],
  } as unknown as Assignment
  const state: Session = { assignments: [job], chat: [], narrative: { version: 1 } as Session['narrative'] }
  return { job, state, r, data: { state, events: [], seq: 0, endpoints: [] } satisfies Dashboard }
}

test('保留を編集に戻す判断で旧案の再審議や運用を始めず、判断の上書きも防ぐ', () => {
  const { job, state, r, data } = fixture()
  const cmd = {
    action: 'humanDecision',
    target: job.id,
    decision: r.id,
    accept: true,
    edit: true,
    reason: '成果と手順を見直す',
  } as const
  assert.equal(nextStep(job, data).tab, 'human')
  assert.throws(() => change(state, { ...cmd, accept: false }, []), Invalid)
  assert.throws(() => change(state, { ...cmd, reason: '' }, []), Invalid)
  const next = change(state, cmd, []).state
  const updated = next.assignments[0]
  assert.equal(updated.boardQueue, undefined)
  assert.equal(updated.approved, false)
  assert.equal(updated.lastReview?.human?.edit, true)
  assert.equal(nextStep(updated, { ...data, state: next }).tab, 'design')
  assert.throws(() => change(next, cmd, []), Invalid)
})
test('異なる業務の審議は除外し、再設計前の試行と人の判断を統合して一度ずつ表示', () => {
  const { job, r } = fixture()
  const past = {
    ...r,
    stage: 'post',
    id: 'old',
    at: '2026-12-18T00:40:00Z',
    trial: { id: 'trial' },
  } as BoardDecision
  const minutes = [
    { target: job.id, rounds: [past, r] },
    { target: 'other', rounds: [{ ...r, id: 'other' }] },
    { target: job.id, rounds: [{ ...r, human: { accept: false } }] },
  ] as BoardMinute[]
  const rows = jobRounds(job, minutes)
  assert.deepEqual(
    rows.map((x) => x.id),
    ['r', 'old'],
  )
  assert.equal(rows[0].human?.accept, false)
  assert.equal(rows[1].trial?.id, 'trial')
})
test('別案件の審議を混ぜず、試行待ち・進行中・運用を区別する', () => {
  const { job, data, r } = fixture()
  job.candidate = { decision: r, baseline: 'test', periodic: false, attempt: 1 }
  data.state.active = { action: 'trial', target: 'other' } as NonNullable<Session['active']>
  assert.equal(nextStep(job, data).tab, 'sandbox')
  data.state.active.target = job.id
  assert.equal(nextStep(job, data).tab, 'board')
  delete data.state.active
  delete job.lastReview
  delete job.candidate
  job.approved = true
  job.board = { ...r, stage: 'post', status: 'approved', trial: { passed: true } } as BoardDecision
  assert.equal(nextStep(job, data).tab, 'run')
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { listApprovals, pendingApprovalCount } from '../src/approvals.ts'
import type {
  Assignment,
  BoardDecision,
  BoardMinute,
  Dashboard,
  PendingPortfolio,
  PortfolioReport,
} from './schema.ts'

const time = (seq: number) => new Date(1_800_000_000_000 + seq * 1000).toISOString()
function minute(seq: number, target: string, kind: 'regular' | 'launch' = 'regular'): BoardMinute {
  const at = time(seq)
  const last: BoardDecision = {
    id: 'vote-' + seq,
    at,
    kind: 'improvement',
    stage: 'post',
    status: 'held',
    fingerprint: 'design',
    votes: [],
    agents: [],
    metrics: { runs: 1, failed: 0, turns: 3, employees: 1 },
  }
  return {
    seq,
    id: 'meeting-' + seq,
    target,
    title: '共通の業務名',
    kind,
    at,
    rounds: [last],
    references: [],
    summary: '判断待ち',
  }
}

function weekly(seq: number, keys: string[], status: PortfolioReport['status']): BoardMinute {
  const m = minute(seq, keys[0])
  const before = keys.map((id) => ({ id, title: m.title, steps: [] }))
  m.portfolio = { meetingId: m.id, status, before, after: [], moves: [] }
  if (status === 'pending') m.rounds[0].status = 'approved'
  return m
}

function resolve(source: BoardMinute, seq: number, accept: boolean): BoardMinute {
  const last = source.rounds.at(-1)!
  const human = { accept, reason: '確認済み', at: time(seq) }
  return {
    ...source,
    seq,
    id: 'human-' + seq,
    at: human.at,
    kind: 'human',
    rounds: [{ ...last, human }],
    ...(source.portfolio && {
      portfolio: { ...source.portfolio, status: accept ? 'applied' : 'rejected' },
    }),
  }
}

function dashboard(minutes: BoardMinute[], assignments: Assignment[] = []): Dashboard {
  return {
    state: { assignments, chat: [] },
    boardKnowledge: { minutes, policies: [], total: minutes.length },
    seq: 200,
    events: [],
    endpoints: [],
  }
}

function request(m: BoardMinute): PendingPortfolio {
  return {
    id: m.id,
    target: m.target,
    rounds: m.rounds,
    portfolio: m.portfolio!,
    groups: [],
    versions: [],
    references: [],
    transfers: [],
  }
}

function job(m: BoardMinute): Assignment {
  return {
    id: m.target,
    approved: m.kind === 'regular',
    lastReview: m.rounds.at(-1),
    brief: m.title,
    outcome: '',
    rules: '',
    sources: [],
    discussion: [],
    results: [],
    steps: [],
    model: '',
  }
}

test('週次は現役の案だけを数え、決裁後は同じIDで過去の否決・試行・元の会議をたどれる', () => {
  const source = weekly(162, ['a', 'b'], 'pending')
  const history = [source, weekly(135, ['c', 'b'], 'rejected'), weekly(108, ['a', 'b'], 'held')]
  const data = dashboard(history)
  assert.deepEqual(listApprovals(data), [])
  data.state.pendingPortfolio = request(source)
  const [open] = listApprovals(data)
  assert.equal(open.status, 'pending')
  assert.equal(open.pending, data.state.pendingPortfolio)
  assert.equal(open.id, source.id)
  assert.equal(pendingApprovalCount(data), 1)
  const decision = resolve(source, 164, true)
  const done = dashboard([decision])
  const archive = [...history, minute(110, 'b'), weekly(92, ['x'], 'held'), weekly(190, ['a'], 'pending')]
  const [closed] = listApprovals(done, [decision, ...archive, source])
  assert.equal(closed.id, open.id)
  assert.equal(closed.status, 'approved')
  assert.equal(closed.kind, 'weekly')
  assert.equal(closed.minute, decision)
  assert.equal(closed.source, source)
  assert.deepEqual(
    closed.history.map((m) => m.seq),
    [108, 135, 162],
  )
  assert.deepEqual(
    history.map((m) => m.seq),
    [162, 135, 108],
  )
  assert.equal(listApprovals(done)[0].source, undefined)
  assert.equal(pendingApprovalCount(done), 0)
})

test('再編処理中、失敗記録、古い提案と決裁の重複があっても再決裁しない', () => {
  const source = weekly(20, ['a', 'b'], 'pending')
  const data = dashboard([source])
  data.state.pendingPortfolio = request(source)
  data.state.active = {
    action: 'resolvePortfolio',
    decision: source.id,
    target: source.target,
    id: 'op',
    since: time(30),
    role: '最終判断の確認',
  }
  assert.equal(pendingApprovalCount(data), 0)
  assert.deepEqual(listApprovals(data), [])
  delete data.state.active
  const failed = resolve(source, 31, true)
  failed.portfolio!.status = 'failed'
  data.boardKnowledge!.minutes.unshift(failed)
  assert.equal(pendingApprovalCount(data), 0)
  const items = listApprovals(data)
  assert.equal(items.length, 1)
  assert.equal(items[0].pending, undefined)
  assert.equal(items[0].status, 'approved')
  assert.equal(items[0].minute?.portfolio?.status, 'failed')
  delete failed.portfolio!.meetingId
  assert.equal(listApprovals(data)[0].id, source.id)
  assert.equal(pendingApprovalCount(data), 0)
})

test('新規委託の再設計と日次改善を区別し、個別の再検討・見送りを決裁として履歴に残す', () => {
  const launch = minute(31, 'a', 'launch')
  launch.rounds.unshift({ ...launch.rounds[0], id: 'before', stage: 'pre' })
  const daily = minute(40, 'b')
  const a = job(launch)
  const b = job(daily)
  const data = dashboard([launch, daily], [a, b])
  assert.equal(pendingApprovalCount(data), 2)
  const [recent, first] = listApprovals(data)
  assert.equal(first.kind, 'launch')
  assert.equal(first.job, a)
  assert.equal(first.rounds.length, 2)
  assert.equal(recent.kind, 'daily')
  assert.equal(recent.job, b)
  const reconsider = resolve(launch, 45, true)
  const reject = resolve(daily, 47, false)
  data.boardKnowledge!.minutes.push(reconsider, reject)
  assert.equal(pendingApprovalCount(data), 0)
  assert.deepEqual(
    listApprovals(data).map((r) => [r.id, r.kind, r.status]),
    [
      [recent.id, 'daily', 'rejected'],
      [first.id, 'launch', 'reconsider'],
    ],
  )
  assert.equal(listApprovals(data)[1].minute?.rounds.at(-1)?.human?.reason, '確認済み')
  assert.equal(listApprovals(data)[1].rounds.length, 2)
})

test('旧例外や議事録未取得、再編済み・再審議中の業務を誤って未決裁にしない', () => {
  const m = minute(10, 'old', 'launch')
  delete m.rounds[0].stage
  const old = job(m)
  old.board = old.lastReview
  delete old.lastReview
  const superseded = { ...job(minute(11, 'gone')), supersededBy: ['replacement'] }
  const queued = job(minute(12, 'queued'))
  queued.boardQueue = 'monitor'
  const data = dashboard([m, resolve(m, 20, true)], [old, superseded, queued])
  assert.equal(pendingApprovalCount(data), 0)
  assert.deepEqual(
    listApprovals(data).map((a) => a.status),
    ['approved'],
  )
  delete data.boardKnowledge
  const current = job(minute(29, 'new'))
  data.state.assignments.push(current)
  assert.equal(pendingApprovalCount(data), 1)
  assert.equal(listApprovals(data)[0].rounds[0], current.lastReview)
})

import { approvedView } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { overview } from '../src/overview.ts'
import { scheduleLabel, scheduleTime } from '../src/scheduleInfo.ts'
import type { Assignment, Dashboard, Result } from './schema.ts'

const now = new Date('2026-12-17T14:59:59.999Z')

function assignment(id: string, changes: Partial<Assignment> = {}): Assignment {
  const job: Assignment = {
    id,
    brief: '資料を確認する',
    outcome: '確認結果',
    rules: '原文を残す',
    sources: [{ name: '資料', scope: '本文', route: 'manual', operation: '', endpoint: '' }],
    steps: [{ role: '確認担当', instruction: '結果をまとめる' }],
    discussion: [],
    approved: true,
    model: 'model',
    results: [],
    ...changes,
  }
  return job.approved ? approvedView(job) : job
}

function snapshot(...assignments: Assignment[]): Dashboard {
  return {
    state: { assignments, chat: [] },
    endpoints: [{ id: 'model', name: '検証用', protocol: 'LLM' }],
    events: [],
    seq: 0,
  }
}

test('繰り返し実行は指定した現地時刻を使い、入力待ちと実行保留を作戦室の要対応に区別して表示する', () => {
  const schedule: NonNullable<Assignment['schedule']> = {
    frequency: 'weekly',
    weekday: 0,
    time: '09:00',
    timeZone: 'Asia/Tokyo',
    enabled: true,
    nextAt: new Date(Date.UTC(2030, 0, 6)).toISOString(),
    status: 'scheduled',
    digest: 'weekly',
  }
  assert.equal(scheduleLabel(schedule), '毎週日曜 09:00（Asia/Tokyo）')
  assert.match(scheduleTime(schedule.nextAt, schedule.timeZone), /日曜日.*9:00/)
  const data = snapshot(
    assignment('a', { schedule }),
    assignment('b', { schedule: { ...schedule, status: 'waiting' } }),
    assignment('c', { schedule: { ...schedule, enabled: false, status: 'held' } }),
    assignment('d', { schedule: { ...schedule, enabled: false, status: 'paused' } }),
  )
  const result = overview(data, new Date(schedule.nextAt))
  assert.deepEqual(
    result.jobs.filter((job) => job.status === 'blocked').map((job) => job.label),
    ['入力待ち', '実行保留'],
  )
  const later = overview(data, new Date(Date.parse(schedule.nextAt) + 60_000))
  assert.equal(later.jobs[0].label, '開始遅延')
  assert.equal(later.jobs[3].status, 'ready')
  const job = data.state.assignments[0]
  delete job.schedule
  job.interruption = {
    reference: 'example',
    scheduledFor: schedule.nextAt,
    stage: '音声合成',
    completedSteps: 1,
  }
  const when = new Date(schedule.nextAt)
  assert.equal(overview(data, when).jobs[0].label, '照合待ち')
  job.interruption.acknowledgedAt = when.toISOString()
  assert.equal(overview(data, when).jobs[0].status, 'ready')
})

test('未委託時は架空の業務・活動を表示しない', () => {
  assert.deepEqual(overview(snapshot(), now), {
    jobs: [],
    agents: 0,
    hourly: Array(24).fill(0),
    today: 0,
    hour: 23,
    results: [],
  })
})

test('登録順を保ち、承認可能な案件と未確定の設計を区別する。承認後の接続切れも検出する', () => {
  const data = snapshot(
    assignment('a', { approved: false, steps: [] }),
    assignment('b', { approved: false }),
    assignment('c'),
    assignment('d', {
      sources: [{ name: '資料', scope: '本文', route: 'API', operation: '', endpoint: 'source' }],
    }),
  )
  const { jobs } = overview(data, now)
  assert.deepEqual(
    jobs.map(({ job, status, pending }) => [job.id, status, pending]),
    [
      ['a', 'draft', ['担当と工程']],
      ['b', 'review', []],
      ['c', 'ready', []],
      ['d', 'blocked', ['資料の接続先']],
    ],
  )
  assert.equal(jobs[0].label, '設計待ち')
  assert.ok(jobs.every((work) => work.activeStep === -1))
  data.endpoints = []
  const offline = overview(data, now)
  assert.equal(offline.jobs[1].status, 'draft')
  assert.equal(offline.jobs[2].status, 'blocked')
  assert.deepEqual(offline.jobs[2].pending, ['実行モデル'])
})

test('会話と資料準備は担当の生成に含めず、同じ職務を繰り返すときも今回の工程だけを示す', () => {
  const steps = ['照合する', '再確認する'].map((instruction) => ({ role: '確認担当', instruction }))
  const data = snapshot(assignment('a', { steps }), assignment('b'))
  const active = { id: 'request', target: 'a', action: 'chat', since: now.toISOString(), role: 'AI連絡官' }
  data.state.active = active
  assert.equal(overview(data, now).jobs[0].status, 'ready')
  data.state.active = { ...active, action: 'run', role: '資料の準備' }
  const reading = overview(data, now)
  assert.equal(reading.jobs[0].status, 'running')
  assert.equal(reading.jobs[0].activeStep, -1)
  assert.equal(reading.agents, 0)

  data.state.active = { ...active, action: 'run', role: '確認担当', agent: 'agent-id' }
  data.events = ['agent', 'agent', 'begin', 'run', 'agent'].map((action, index) => ({
    action,
    target: 'a',
    at: active.since,
    actor: 'Vivant',
    seq: 5 - index,
    label: '',
  }))
  const running = overview(data, now)
  assert.equal(running.agents, 1)
  assert.deepEqual(
    running.jobs.map((work) => work.activeStep),
    [1, -1],
  )
  assert.equal(running.jobs[1].status, 'ready')
  delete data.state.active
  assert.equal(overview(data, now).agents, 0)
})

test('日本時間の0時を境に当日の成果物を時間別に数え、全履歴を新しい順で返す。入力は変更しない', () => {
  const result = (at: string): Result => ({ at, model: 'model', steps: [] })
  const previous = result('2026-12-16T14:59:59.999Z')
  const first = result('2026-12-16T15:00:00.000Z')
  const second = result('2026-12-16T15:59:59.999Z')
  const last = result(now.toISOString())
  const data = snapshot(
    assignment('a', { results: [first, previous] }),
    assignment('b', { results: [last, second] }),
  )
  const original = structuredClone(data)
  const view = overview(data, now)
  assert.equal(view.today, 3)
  assert.deepEqual(view.hourly, [2, ...Array(22).fill(0), 1])
  assert.deepEqual(
    view.results.map(({ result }) => result),
    [last, second, first, previous],
  )
  assert.deepEqual(
    view.results.map(({ job }) => job.id),
    ['b', 'b', 'a', 'a'],
  )
  const next = overview(data, new Date('2026-12-17T15:00:00.000Z'))
  assert.equal(next.hour, 0)
  assert.equal(next.today, 0)
  assert.deepEqual(data, original)
  assert.equal(now.toISOString(), '2026-12-17T14:59:59.999Z')
})

test('同じ業務で兼務する職務をまとめ、待機・回収済みは稼働人数に含めない', () => {
  const steps = ['保全', '作成', '照合', '作成'].map((role) => ({ role, instruction: '内容を整理' }))
  const data = snapshot(assignment('a', { steps }), assignment('b', { steps }))
  const base = { model: 'model', turns: 2, limit: 4, tools: ['validate'], startedAt: now.toISOString() }
  data.state.active = {
    id: 'task',
    target: 'a',
    action: 'run',
    since: now.toISOString(),
    role: '照合',
    step: 2,
    agent: 'check',
    agents: [
      { ...base, role: '保全', id: 'input', state: 'released', outcome: 'completed' },
      { ...base, role: '作成', id: 'draft', state: 'waiting' },
      { ...base, role: '照合', id: 'check', state: 'checking' },
    ],
  }
  const checking = overview(data, now)
  assert.equal(checking.agents, 1)
  const [a, b] = checking.jobs
  assert.equal(a.activeStep, 2)
  assert.deepEqual(a.roles, [
    { role: '保全', indices: [0], state: 'released' },
    { role: '作成', indices: [1, 3], state: 'waiting' },
    { role: '照合', indices: [2], state: 'checking' },
  ])
  assert.equal(b.activeStep, -1)
  assert.ok(b.roles.every((r) => !r.state))
  data.state.active.agents![2].state = 'released'
  assert.equal(overview(data, now).agents, 0)
  assert.equal(overview(data, now).jobs[0].activeStep, -1)
  data.state.active.agents![1].state = 'working'
  Object.assign(data.state.active, { role: '作成', step: 3, agent: 'draft' })
  const resumed = overview(data, now)
  assert.equal(resumed.agents, 1)
  assert.equal(resumed.jobs[0].activeStep, 3)
  assert.equal(resumed.jobs[0].roles[1].state, 'working')
})

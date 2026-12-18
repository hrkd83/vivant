import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { boardNames, isBoardRole, type BoardRole } from './headquarters.ts'
import { initializeBoardMemory } from './boardMemory.ts'
import { minutes } from './boardMeeting.ts'
import { Conflict, openLedger } from './ledger.ts'
import type { Assignment, BoardDecision, BoardMinute, BoardPolicy, BoardVote, Session } from './schema.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
type Minute = Omit<BoardMinute, 'seq'>
const at = '2026-12-17T04:00:00.000Z'
const job: Assignment = {
  id: 'alpha',
  brief: '台帳照合',
  approved: false,
  model: '',
  outcome: '',
  rules: '',
  steps: [],
  sources: [],
  discussion: [],
  results: [],
}
const other = { ...job, id: 'beta', brief: '在庫報告' }
const event = { action: 'reviewBoard', label: '点検', actor: 'AI経営ボード', target: job.id }
const state = { assignments: [job, other], chat: [] }

async function roster(db: DB): Promise<BoardVote[]> {
  return (await db.directory.list()).flatMap(({ id, role, agent }) =>
    isBoardRole(role)
      ? [
          {
            role,
            name: boardNames[role],
            employeeId: id,
            revision: agent!.revision,
            approve: true,
            reason: '確認済み',
            directive: '',
            supportPolicy: true,
          },
        ]
      : [],
  )
}

function record(
  votes: BoardVote[],
  target = job,
  role?: BoardRole,
  previous: BoardPolicy[] = [],
  retire = false,
) {
  const existing = previous.find((p) => p.role === role)
  const round: BoardDecision = {
    at,
    id: crypto.randomUUID(),
    kind: 'health',
    status: 'approved',
    fingerprint: 'f',
    votes: structuredClone(votes),
    agents: [],
    metrics: { runs: 1, failed: 0, turns: 2, employees: 2 },
  }
  if (role)
    round.policyProposal = {
      role,
      action: retire ? 'retire' : existing?.active ? 'revise' : 'adopt',
      principle: retire ? existing!.principle : '検証手順 ' + ((existing?.version ?? 0) + 1),
      why: '手戻りを低減',
    }
  return minutes(crypto.randomUUID(), target, [round], previous, 'regular')
}

function commit(db: DB, seq: number, minute: Minute) {
  return db.change(minute.id, seq, (prev) => ({
    state: prev ?? state,
    event: { ...event, target: minute.target },
    minute,
  }))
}

test('業務別の3件・全体の20件ずつを復元し、撤回済みを含む最新方針を各役職で保持する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-board-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = await openLedger<Session>({ dir })
  const entries: BoardMinute[] = []
  try {
    assert.deepEqual(await db.boardKnowledge(), { policies: [], minutes: [], total: 0 })
    const votes = await roster(db)
    const save = async (minute: Minute) => {
      const { seq } = await commit(db, entries.length, minute)
      entries.unshift({ ...minute, seq })
    }
    await save(record(votes, job, 'CFO'))
    await save(record(votes, other, 'CTO', (await db.boardKnowledge()).policies))
    for (let i = 0; i < 20; i++) await save(record(votes, i % 2 === 0 ? job : other))
    await save(record(votes, job, 'CFO', (await db.boardKnowledge()).policies))
    await save(record(votes, job, 'CFO', (await db.boardKnowledge()).policies, true))
    const all = await db.boardKnowledge()
    assert.equal(all.total, 24)
    assert.deepEqual(all.minutes, entries.slice(0, 20))
    const older = await db.boardKnowledge(all.minutes.at(-1)!.seq)
    assert.equal(older.total, all.total)
    assert.deepEqual(older.minutes, entries.slice(20))
    assert.deepEqual(older.policies, all.policies)
    assert.deepEqual(all.policies, [entries.at(-2)!.policy, entries[0].policy])
    assert.equal(all.policies[1].version, 3)
    assert.equal(all.policies[1].active, false)
    assert.deepEqual((await db.boardKnowledge(1)).minutes, [])
    assert.deepEqual(await db.priorMinutes(job.id), entries.filter((m) => m.target === job.id).slice(0, 3))
    await db.change('trash', 24, () => ({
      state: { assignments: [other], chat: [], trash: [{ job, deletedAt: at }] },
      event: { ...event, action: 'trashJob' },
    }))
    const hidden = await db.boardKnowledge()
    assert.deepEqual(
      hidden.minutes,
      entries.filter((m) => m.target === other.id),
    )
    assert.equal(hidden.total, 11)
    assert.deepEqual(hidden.policies, all.policies)
    assert.deepEqual(await db.priorMinutes(job.id), [])
  } finally {
    await db.close()
  }
  // Simulate an older installation with a populated ledger but no ontology.
  const legacy = new PGlite(dir)
  await legacy.exec('DROP TABLE vivant_knowledge_links')
  await legacy.close()
  const restored = await openLedger<Session>({ dir })
  try {
    assert.equal((await restored.boardKnowledge()).total, 11)
    await restored.change('restore', 25, () => ({ state, event: { ...event, action: 'restoreJob' } }))
    const reread = await restored.boardKnowledge()
    const history = JSON.parse((await restored.organizationKnowledge(state, { query: '記録 #1 の根拠' }))!)
    assert.equal(history.関連する判断[0].出典, '記録 #1')
    assert.equal(history.有効な方針.length, 1)
    assert.equal(history.有効な方針[0].role, 'CTO')
    assert.deepEqual(reread.minutes, entries.slice(0, 20))
    assert.deepEqual(reread.policies, [entries.at(-2)!.policy, entries[0].policy])
  } finally {
    await restored.close()
  }
})

test('定例会議の最終ラウンドの本人5票と方針の版を検証し、違反時には台帳の更新も取り消す', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const votes = await roster(db)
  const before = await db.change('init', 0, () => ({ state, event }))
  const changes: ((minute: Minute, vote: BoardVote) => void)[] = [
    (m) => {
      m.kind = 'human'
    },
    (m) => {
      m.kind = 'launch'
    },
    (m) => {
      m.policy!.version = 2
    },
    (m) => {
      m.rounds.at(-1)!.votes.pop()
    },
    (m) => {
      m.rounds.at(-1)!.status = 'held'
    },
    (_, v) => {
      v.approve = false
    },
    (_, v) => {
      v.supportPolicy = false
    },
    (_, v) => {
      v.role = 'CRO'
    },
    (_, v) => {
      v.employeeId = crypto.randomUUID()
    },
    (_, v) => {
      v.revision++
    },
    (m) => {
      m.policy!.principle = '別の方針'
    },
    (m) => {
      m.policy!.meeting = '別の会議'
    },
  ]
  for (const change of changes) {
    const candidate = record(votes, job, 'CEO')
    candidate.rounds.unshift(structuredClone(candidate.rounds[0]))
    change(
      candidate,
      candidate.rounds[1].votes.find((v) => v.role === 'CEO')!,
    )
    await assert.rejects(commit(db, before.seq, candidate), Conflict)
  }
  assert.deepEqual(await db.read(), before)
  assert.deepEqual(await db.boardKnowledge(), { policies: [], minutes: [], total: 0 })
  const adopted = record(votes, job, 'CFO')
  const accepted = await commit(db, 1, adopted)
  assert.deepEqual(await commit(db, 1, adopted), accepted)
  await assert.rejects(commit(db, 2, record(votes, other, 'CFO')), Conflict)
  assert.equal((await db.read())!.seq, 2)
  const dissent = record(
    votes.map((v, i) => (i ? v : { ...v, supportPolicy: false })),
    job,
    'CTO',
  )
  assert.equal(dissent.policy, undefined)
  await commit(db, 2, dissent)
  assert.deepEqual(await db.boardKnowledge(), {
    total: 2,
    minutes: [
      { ...dissent, seq: 3 },
      { ...adopted, seq: 2 },
    ],
    policies: [adopted.policy],
  })
})

test('既存イベント表に追加し、SQLへの直接書込みも全会一致と前版への参照で保護する', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  await db.query('CREATE TABLE vivant_platform_events (seq integer PRIMARY KEY)')
  await db.query('INSERT INTO vivant_platform_events(seq) VALUES (1),(2)')
  await initializeBoardMemory((sql, args) => db.query(sql, args))
  await initializeBoardMemory((sql, args) => db.query(sql, args))
  const votes = Object.keys(boardNames)
    .filter(isBoardRole)
    .map((role) => ({
      role,
      name: boardNames[role],
      employeeId: crypto.randomUUID(),
      revision: 1,
      approve: true,
      reason: '確認',
      directive: '',
      supportPolicy: true,
    }))
  const insert = (seq: number, minute: Minute) =>
    db.query('INSERT INTO vivant_board_minutes(seq,minute) VALUES ($1,$2::jsonb)', [
      seq,
      JSON.stringify(minute),
    ])
  const first = record(votes, job, 'CFO')
  first.rounds[0].votes[0].supportPolicy = false
  await assert.rejects(insert(1, first), { code: '23514' })
  first.rounds[0].votes[0].supportPolicy = true
  await insert(1, first)
  const next = record(votes, job, 'CFO', [first.policy!])
  next.policy!.version = 3
  await assert.rejects(insert(2, next), { code: '23503' })
  next.policy!.version = 2
  await insert(2, next)
})

test('原則改訂による複数の業務の休止は全件を一緒に確定し、途中で失敗したら全員の在籍を保つ', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const assignments = [job, other].map((entry) => ({
    ...entry,
    approved: true,
    model: 'model',
    steps: [{ role: '集計担当', name: 'AIアオイ', instruction: '集計' }],
  }))
  const before = await db.change('init', 0, () => ({ state: { assignments, chat: [] }, event }))
  const staff = async () => (await db.directory.list()).filter((e) => e.scope !== 'platform')
  const original = await staff()
  assert.equal(original.length, 2)
  assert.ok(original.every((post) => post.status === 'active'))
  const teamChanges = assignments.map((entry) => ({ ...entry, approved: false }))
  const update = {
    state: { assignments: teamChanges, chat: [] },
    event: { ...event, action: 'principles' },
    teamChanges,
  }
  await assert.rejects(
    db.change('change', 1, () => ({
      ...update,
      teamChanges: [teamChanges[0], { ...teamChanges[1], id: 'platform' }],
    })),
    /所属先/,
  )
  assert.deepEqual(await db.read(), before)
  assert.deepEqual(await staff(), original)
  await db.change('change', 1, () => update)
  assert.deepEqual(
    await staff(),
    original.map((entry) => ({ ...entry, status: 'suspended' })),
  )
})

test('横断会議の議事録は元の各業務と採用済みの後継業務に限り共有し、関連業務を削除した際は非表示にする', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const votes = await roster(db)
  const successor = { ...job, id: 'successor', brief: '照合から報告まで' }
  const covered = { ...job, id: 'covered', brief: '対象だが配置を変えない業務' }
  const unrelated = { ...job, id: 'unrelated', brief: '別の業務' }
  const jobs = [job, other, successor, covered, unrelated]
  const view = (j: Assignment) => ({ id: j.id, title: j.brief, steps: j.steps })
  const joint = (status: 'held' | 'applied') => {
    const m = record(votes)
    m.portfolio = { status, before: [view(job), view(other)], after: [view(successor)], moves: [] }
    if (status === 'held') {
      m.rounds[0].status = 'held'
      m.rounds[0].votes[0].approve = false
    }
    m.rounds[0].portfolio = {
      design: '資料を照合',
      staffing: '作成・検証',
      plans: [view(covered), view(successor)],
    }
    return m
  }
  let seq = 0
  const save = async (minute: Minute) => {
    await db.change(minute.id, seq, () => ({
      state: { chat: [], assignments: jobs },
      minute,
      event: { ...event, target: minute.target },
    }))
    return { ...minute, seq: ++seq }
  }
  const prior = await save(record(votes, unrelated))
  const held = await save(joint('held'))
  assert.deepEqual(await db.priorMinutes(other.id), [held])
  assert.deepEqual(await db.priorMinutes(successor.id), [])
  const applied = await save(joint('applied'))
  async function hide(hidden?: Assignment) {
    const entries = jobs.filter((j) => j !== hidden)
    await db.change(crypto.randomUUID(), seq++, () => ({
      event: { ...event, action: hidden ? 'trashJob' : 'restoreJob' },
      state: { chat: [], assignments: entries, ...(hidden && { trash: [{ job: hidden, deletedAt: at }] }) },
    }))
  }
  for (const removed of [job, other, successor, covered]) {
    assert.deepEqual(await db.priorMinutes(job.id), [applied, held])
    assert.deepEqual(await db.priorMinutes(other.id), [applied, held])
    assert.deepEqual(await db.priorMinutes(successor.id), [applied])
    assert.deepEqual(await db.priorMinutes(unrelated.id), [prior])
    assert.deepEqual(await db.priorMinutes(covered.id), [])
    const recall = async () =>
      await db.organizationKnowledge((await db.read())!.state, {
        targets: [successor.id],
        query: '記録 #' + applied.seq,
      })
    assert.match((await recall())!, /記録 #3/)
    await hide(removed)
    assert.doesNotMatch((await recall())!, /記録 #[23]|資料を照合/)
    assert.deepEqual(await db.boardKnowledge(), { total: 1, minutes: [prior], policies: [] })
    assert.deepEqual((await db.boardKnowledge(applied.seq)).minutes, [prior])
    for (const id of [job.id, other.id, successor.id]) assert.deepEqual(await db.priorMinutes(id), [])
    await hide()
  }
  assert.deepEqual((await db.boardKnowledge()).minutes, [applied, held, prior])
})

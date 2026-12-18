import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { designDigest } from './boardPolicy.ts'
import { qualityPosts, type QualityRole } from './headquarters.ts'
import { proposalFor, reviewedVersion, candidatesForTrial, comparisonDigest } from './portfolioPlan.ts'
import { trialRoster } from './portfolioRoster.ts'
import type { ExecutionPlan, TrialReport } from './schema.ts'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import type { Transfer } from './directory.ts'
import { Conflict, openLedger } from './ledger.ts'
import type { Assignment, BoardMinute, PendingPortfolio, Session } from './schema.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
function assignment(title: string, people: [string, string][]): Assignment {
  return {
    id: crypto.randomUUID(),
    brief: title,
    model: 'work',
    outcome: '内容を正しく再現する',
    rules: '送信は人が確認する',
    sources: [{ name: '手順', scope: '本文', route: 'manual', endpoint: '', operation: '' }],
    discussion: [],
    results: [],
    approved: false,
    steps: people.map(([role, name]) => ({ role, name, instruction: role + 'を行う' })),
  }
}

async function setup(db: DB, single = false, branched?: ExecutionPlan) {
  const executives = await db.directory.list()
  const first = approvedFixture(
    {
      ...assignment('依頼の整理', [
        ['整理', 'AIユキ'],
        ['確認', 'AIツキ'],
      ]),
      ...(branched && { model: aiTextId }),
    },
    executives,
  )
  const second = approvedFixture(assignment('報告書の作成', [['下書き', 'AIタイガ']]), executives)
  const other = approvedFixture(assignment('別の業務', [['確認', 'AIツキ']]), executives)
  const now = new Date().toISOString()
  first.results.push({
    at: now,
    model: first.model,
    steps: [{ ...first.steps[0], id: '記録', output: '前回の成果' }],
  })
  const id = crypto.randomUUID()
  const event = { action: 'begin', actor: 'Vivant', label: '再編を検討', target: first.id }
  const baseline = await db.change('begin', 0, () => ({
    state: { chat: [], assignments: [first, second, other], narrative: fixtureNarrative },
    event,
  }))
  const draft = approvedFixture(
    assignment('依頼から報告書まで', [
      ['整理と作成', 'AIユキ'],
      ['事実照合', 'AIナギ'],
    ]),
    executives,
  )
  const desc = (j: Assignment) => ({ title: j.brief, id: j.id, steps: j.steps })
  const old = single ? [first] : [first, second]
  const weeklyId = crypto.randomUUID()
  const decision = draft.board!
  decision.kind = 'improvement'
  decision.stage = 'pre'
  decision.portfolio = { design: '業務設計', staffing: '配置案', plans: [desc(draft)] }
  const transfers: Transfer[] = [
    {
      employeeId: await db.directory.resolve(first.id, '整理'),
      name: 'AIユキ',
      from: { scope: first.id, role: '整理' },
      to: { scope: draft.id, role: '整理と作成' },
    },
  ]
  const pending: PendingPortfolio = {
    id: weeklyId,
    target: first.id,
    transfers,
    versions: old.map((j) => reviewedVersion(baseline.state, j)),
    rounds: [decision],
    references: [],
    groups: [old.map((j) => j.id)],
    portfolio: {
      meetingId: weeklyId,
      status: 'pending',
      before: old.map(desc),
      after: [desc(draft)],
      moves: [
        {
          name: 'AIユキ',
          status: '異動',
          employeeId: transfers[0].employeeId,
          from: first.brief,
          to: draft.brief,
        },
        { name: 'AIナギ', status: '新規', to: draft.brief },
      ],
    },
  }
  if (branched) {
    pending.portfolio.after[0].executionPlan = branched
    decision.portfolio.plans[0].executionPlan = branched
  }
  const [candidateJob] = candidatesForTrial(baseline.state, pending)
  assert.equal(candidateJob.approved, false)
  assert.equal(candidateJob.board, undefined)
  const trialBindings = trialRoster(pending, [candidateJob], await db.directory.list())
  const report: TrialReport = {
    id: crypto.randomUUID(),
    preId: decision.id,
    at: now,
    attempt: 1,
    passed: true,
    evidence: '全条件を確認',
    outputDigest: 'a'.repeat(64),
    digest: '',
    agents: await Promise.all(
      candidateJob.steps.slice(0, branched ? 1 : undefined).map(async ({ role, name }) => ({
        ...(await trialBindings.binding(candidateJob.id, role, candidateJob)),
        id: crypto.randomUUID(),
        role,
        name,
        state: 'released' as const,
        outcome: 'completed' as const,
        startedAt: now,
        endedAt: now,
        turns: 1,
        limit: 4,
        tools: [],
        model: candidateJob.model,
      })),
    ),
  }
  report.portfolioChecks = [
    { id: candidateJob.id, ...(branched && { path: [1], executionPlan: branched }) },
  ]
  report.quality = await Promise.all(
    (Object.keys(qualityPosts) as QualityRole[]).map(async (role) => ({
      role,
      status: 'pass' as const,
      reason: '受入条件と一致',
      agent: {
        ...report.agents[0],
        ...(await db.headquarters(role)),
        id: crypto.randomUUID(),
        role,
        name: qualityPosts[role],
        runtime: {
          name: 'Microsoft Agent Framework',
          version: 'test',
          sessionId: crypto.randomUUID(),
          pid: 1,
        },
      },
    })),
  )
  report.agents.push(...report.quality.map(({ agent }) => agent))
  report.digest = comparisonDigest(pending, decision, report)
  pending.portfolio.trialAgents = report.agents
  pending.portfolio.check = report.evidence
  pending.rounds.push({
    ...structuredClone(decision),
    id: crypto.randomUUID(),
    stage: 'post',
    trial: report,
  })
  const ballot: Omit<BoardMinute, 'seq'> = {
    id: weeklyId,
    kind: 'regular',
    target: first.id,
    title: '再編案',
    at: decision.at,
    rounds: pending.rounds,
    references: [],
    summary: '人の承認待ち',
    portfolio: pending.portfolio,
  }
  const submitted = await db.change('propose', baseline.seq, () => ({
    state: { ...baseline.state, pendingPortfolio: pending },
    minute: ballot,
    event: { ...event, action: 'portfolioReviewed' },
  }))
  const human = { accept: true, reason: '移行条件と担当を確認', at: new Date().toISOString() }
  const before = await db.change('decide', submitted.seq, () => ({
    state: {
      ...submitted.state,
      active: {
        id,
        decision: weeklyId,
        target: first.id,
        action: 'resolvePortfolio',
        since: human.at,
        role: '最終判断',
        human,
      },
    },
    event,
  }))
  const approved = structuredClone(pending)
  approved.rounds.at(-1)!.human = human
  const {
    teamChanges,
    next: [candidate],
  } = proposalFor(before.state, approved, id)
  const state = structuredClone(before.state)
  delete state.active
  delete state.pendingPortfolio
  state.assignments = single ? [other, second, ...teamChanges] : [other, ...teamChanges]
  const minute: Omit<BoardMinute, 'seq'> = {
    id,
    at: human.at,
    target: first.id,
    title: '再編の決議',
    kind: 'human',
    rounds: approved.rounds,
    references: [],
    summary: '2業務を統合',
    portfolio: { ...approved.portfolio, status: 'applied' },
  }
  const mutation = {
    state,
    teamChanges,
    transfers,
    minute,
    event: { ...event, action: 'portfolioApplied' },
  }
  return { submitted, before, first, second, other, candidate, mutation, ballot }
}

async function previewApproved(db: DB, mutation: Awaited<ReturnType<typeof setup>>['mutation']) {
  const projection = await db.previewPortfolio(mutation)
  const candidate = mutation.teamChanges.at(-1)!
  const hire = await projection.binding(candidate.id, '事実照合', candidate)
  mutation.minute.portfolio!.moves[1].employeeId = hire.employeeId
  return projection
}

test('週次の承認済み分岐では試行で通らなかった担当も配備し、経路の事後改変は拒否する', async (t) => {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const route = { resource: 'trial-test', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: 'gpt-6-luna' },
      voice: { ...route, deployment: 'gpt-live-1' },
      executionModels: ['gpt-6-luna'],
      decision: { ...route, deployment: 'decision-1-1' },
      organization: {
        text: 'trial-test/gpt-6-luna',
        voice: 'trial-test/gpt-live-1',
        sol: 'trial-test/gpt-6.1-sol',
      },
    }),
    'fake-trial-test-key-for-local-tests',
  )
  t.after(() => initAIConfig())
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const text = { name: 'GPT-6 Luna', model: 'gpt-6-luna', effort: 'low', reason: '精度を確認' } as const
  const { before, mutation, candidate } = await setup(db, true, {
    router: 'Microsoft Decision-1.1',
    quality: { ファクトチェッカー: text, 独立レビュー担当: text },
    steps: [
      {
        ...text,
        decision: {
          question: '資料は十分か',
          options: [
            { label: '十分', criterion: '完備' },
            { label: '不足', criterion: '添付欠落' },
          ],
        },
        branches: [
          { label: '十分', next: 'end' },
          { label: '不足', next: 2 },
          { label: '要確認', next: 'hold' },
        ],
      },
      text,
    ],
  })
  const tampered = structuredClone(mutation)
  tampered.teamChanges.at(-1)!.board!.trial!.portfolioChecks![0].path = [1, 2]
  await assert.rejects(db.previewPortfolio(tampered), Conflict)
  const preview = await previewApproved(db, mutation)
  const hire = await preview.binding(candidate.id, '事実照合', candidate)
  assert.ok(!candidate.board!.trial!.agents.some((a) => a.employeeId === hire.employeeId))
  await db.change('apply', before.seq, () => ({ ...mutation, portfolioPreview: preview }))
  assert.deepEqual(await db.directory.binding(candidate.id, '事実照合', candidate), hire)
})

test('本台帳に触れず異動と新規採用を試行し、承認後の配置・エージェント名・定義の版と議事録を一括確定する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-redeploy-'))
  let db = await openLedger<Session>({ dir })
  t.after(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const { submitted, before, first, second, other, candidate, mutation, ballot } = await setup(db)
  const roster = await db.directory.list()
  const source = await db.directory.binding(first.id, '整理', first)
  const outsider = await db.directory.binding(other.id, '確認', other)
  const preview = await previewApproved(db, mutation)
  const moved = await preview.binding(candidate.id, '整理と作成', candidate)
  const hired = await preview.binding(candidate.id, '事実照合', candidate)
  assert.equal(moved.employeeId, source.employeeId)
  assert.deepEqual(moved.agent, { ...source.agent, revision: source.agent.revision + 1 })
  assert.equal(hired.agent.revision, 1)
  assert.ok(!roster.some((e) => e.id === hired.employeeId))
  assert.deepEqual(await preview.steps(candidate), candidate.steps)
  await assert.rejects(preview.steps({ ...candidate, outcome: '未承認の編集' }), Conflict)
  await assert.rejects(preview.binding(other.id, '確認', other), Conflict)
  assert.deepEqual(await db.read(), before)
  assert.deepEqual(await db.directory.list(), roster)
  // A late event error rolls back live registrations, definitions and the minute.
  const apply = { ...mutation, portfolioPreview: preview }
  await assert.rejects(
    db.change('rollback', before.seq, () => ({ ...apply, event: { ...mutation.event, actor: null! } })),
    { code: '23502' },
  )
  assert.deepEqual(await db.directory.list(), roster)
  assert.deepEqual(await db.read(), before)
  assert.equal((await db.boardKnowledge()).total, 1)
  const committed = await db.change('apply', before.seq, () => apply)
  assert.deepEqual(await db.change('apply', before.seq, () => apply), committed)
  assert.deepEqual(await db.directory.binding(candidate.id, '事実照合', candidate), hired)
  assert.deepEqual(await db.directory.binding(candidate.id, '整理と作成', candidate), moved)
  assert.deepEqual(await db.directory.steps(candidate), candidate.steps)
  assert.deepEqual(await db.directory.binding(other.id, '確認', other), outsider)
  const all = await db.directory.list()
  assert.equal(all.length, roster.length + 1)
  const surplus = all.filter((e) => e.scope === first.id || e.scope === second.id)
  assert.equal(surplus.length, 2)
  assert.ok(surplus.every((e) => e.status === 'suspended' && e.agent?.revision === 1))
  await assert.rejects(db.directory.steps(first), Conflict)
  await db.close()
  db = await openLedger<Session>({ dir })
  assert.deepEqual(await db.directory.list(), all)
  assert.deepEqual(
    (await db.read())!.state.assignments.find((j) => j.id === first.id)?.results,
    first.results,
  )
  assert.deepEqual((await db.boardKnowledge()).minutes, [
    {
      ...mutation.minute,
      seq: committed.seq,
      related: [{ relation: 'proposal', seq: submitted.seq, title: ballot.title }],
    },
    {
      ...ballot,
      seq: submitted.seq,
      related: [{ relation: 'decision', seq: committed.seq, title: mutation.minute.title }],
    },
  ])
})

test('台帳外や二重の異動、異動者の同名採用、古い役員、未試行・試行後の改変を拒否する', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const { before, other, mutation } = await setup(db)
  const members = await db.directory.list()
  const outsider = await db.directory.resolve(other.id, '確認')
  const preview = await previewApproved(db, mutation)
  for (const invalidate of [
    (m: typeof mutation) => {
      m.transfers[0].employeeId = outsider
    },
    (m: typeof mutation) => {
      m.transfers.push({ ...m.transfers[0] })
    },
    (m: typeof mutation) => {
      m.transfers.length = 0
    },
    (m: typeof mutation) => {
      m.teamChanges[2].board!.votes[0].revision++
    },
    (m: typeof mutation) => {
      m.teamChanges[2].predecessors!.pop()
    },
    (m: typeof mutation) => {
      m.teamChanges[2].portfolioMeeting = crypto.randomUUID()
    },
    (m: typeof mutation) => {
      m.teamChanges[0].results.length = 0
    },
  ]) {
    const bad = structuredClone(mutation)
    invalidate(bad)
    await assert.rejects(db.previewPortfolio(bad), Conflict)
  }
  await assert.rejects(
    db.change('missing', before.seq, () => mutation),
    Conflict,
  )
  await assert.rejects(
    db.change('forged', before.seq, () => ({ ...mutation, portfolioPreview: { ...preview } })),
    Conflict,
  )
  const tampered = structuredClone(mutation)
  const job = tampered.teamChanges[2]
  job.steps[0].instruction = '試行後の書き換え'
  job.board!.fingerprint = designDigest(job)
  await assert.rejects(
    db.change('after', before.seq, () => ({ ...tampered, portfolioPreview: preview })),
    Conflict,
  )
  assert.deepEqual(await db.directory.list(), members)
  assert.deepEqual(await db.read(), before)
})

test('週次会議だけの適用、保留票の上書き、理由のない決裁、元の提案と異なる試行を拒否する', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const { before, mutation } = await setup(db)
  const rejected = structuredClone(mutation)
  rejected.teamChanges.at(-1)!.board!.human!.accept = false
  await assert.rejects(db.previewPortfolio(rejected), Conflict)
  const cases: ((state: Session) => void)[] = [
    (s) => {
      s.active!.action = 'reviewPortfolio'
    },
    (s) => {
      delete s.active!.human
    },
    (s) => {
      delete s.pendingPortfolio
    },
    (s) => {
      s.active!.decision = crypto.randomUUID()
    },
    (s) => {
      s.active!.human!.accept = false
    },
    (s) => {
      s.active!.human!.reason = '   '
    },
    (s) => {
      s.active!.human!.at = '不明'
    },
    (s) => {
      s.pendingPortfolio!.portfolio.status = 'held'
    },
    (s) => {
      s.pendingPortfolio!.rounds.pop()
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.trial!.passed = false
    },
    (s) => {
      delete s.pendingPortfolio!.rounds.at(-1)!.trial!.quality
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.trial!.quality![0].status = 'revise'
    },
    (s) => {
      const record = s.pendingPortfolio!.rounds.at(-1)!.trial!
      record.quality![1].agent.runtime!.sessionId = record.quality![0].agent.runtime!.sessionId
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.trial!.portfolioChecks![0].factCheck = {
        required: false,
        reason: '実施後の変更',
      }
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.trial!.evidence = '別案の検証'
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.trial!.outputDigest = 'b'.repeat(64)
    },
    (s) => {
      s.pendingPortfolio!.rounds.at(-1)!.votes[0].approve = false
    },
    (s) => {
      delete s.pendingPortfolio!.rounds.at(-1)!.trial
    },
    (s) => {
      s.pendingPortfolio!.rounds[0].votes[0].approve = false
    },
    (s) => {
      s.pendingPortfolio!.rounds[0].votes[0].reason = '元の票と違う'
    },
    (s) => {
      s.pendingPortfolio!.portfolio.after[0].title = '元の提案と違う'
    },
  ]
  for (const invalidate of cases) {
    const state = structuredClone(before.state)
    invalidate(state)
    await db.change(crypto.randomUUID(), (await db.read())!.seq, () => ({
      state,
      event: { ...mutation.event, action: 'begin' },
    }))
    await assert.rejects(db.previewPortfolio(mutation), Conflict)
  }
})

test('人の判断を議事録と社員配置から省略・改変した場合は承認済みの試行も確定しない', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const { before, mutation } = await setup(db)
  const preview = await previewApproved(db, mutation)
  const cases: ((m: typeof mutation) => void)[] = [
    (m) => {
      m.minute.kind = 'regular'
    },
    (m) => {
      delete m.minute.rounds.at(-1)!.human
    },
    (m) => {
      m.minute.rounds.at(-1)!.human!.reason = '別の理由'
    },
    (m) => {
      m.minute.rounds.at(-1)!.human!.accept = false
    },
    (m) => {
      m.minute.portfolio!.meetingId = crypto.randomUUID()
    },
    (m) => {
      m.minute.portfolio!.after[0].title = '別の案'
    },
    (m) => {
      m.minute.portfolio!.moves[1].employeeId = crypto.randomUUID()
    },
    (m) => {
      delete m.teamChanges.at(-1)!.board!.human
    },
    (m) => {
      m.teamChanges.at(-1)!.board!.human!.reason = '別の理由'
    },
  ]
  for (const invalidate of cases) {
    const bad = structuredClone(mutation)
    invalidate(bad)
    await assert.rejects(
      db.change(crypto.randomUUID(), before.seq, () => ({ ...bad, portfolioPreview: preview })),
      Conflict,
    )
  }
  assert.deepEqual(await db.read(), before)
  assert.equal((await db.boardKnowledge()).total, 1)
})

test('横断審議で変更対象が1業務のときは残りの配置・定義・実績を保持する', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const { before, second, mutation } = await setup(db, true)
  const unchanged = await db.directory.binding(second.id, '下書き', second)
  const extra = structuredClone(mutation)
  extra.teamChanges.at(-1)!.predecessors!.push(second.id)
  await assert.rejects(db.previewPortfolio(extra), Conflict)
  const preview = await previewApproved(db, mutation)
  const altered = structuredClone(mutation)
  altered.state.assignments[1].outcome = '審議対象外の変更'
  await assert.rejects(
    db.change('tamper', before.seq, () => ({ ...altered, portfolioPreview: preview })),
    Conflict,
  )
  await db.change('apply', before.seq, () => ({ ...mutation, portfolioPreview: preview }))
  assert.deepEqual(await db.directory.binding(second.id, '下書き', second), unchanged)
})

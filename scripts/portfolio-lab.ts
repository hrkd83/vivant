// Isolated exercise only. No application endpoint, hosted binding, persistent
// database, .data file or provider credentials are used by this process.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { deliberate } from '../server/board.ts'
import { minutes } from '../server/boardMeeting.ts'
import { archiveBoard, authorized, currentBoard, designDigest } from '../server/boardPolicy.ts'
import { runAssignmentTrial } from '../server/assignmentTrial.ts'
import { endpoints } from '../server/gateway.ts'
import { isBoardRole } from '../server/headquarters.ts'
import { openLedger } from '../server/ledger.ts'
import { apply, checkReady, initial, Invalid } from '../server/platform.ts'
import type { Assignment, Command, Session, Step } from '../server/schema.ts'

const model = {
  id: 'lab',
  model: 'offline',
  protocol: 'LLM',
  name: '統合演習',
  url: 'https://lab.invalid/model',
}
const input = [
  { id: 'D-101', customer: '青葉商会', promised: '2026-12-17', expected: '2026-12-19' },
  { id: 'D-102', customer: '南港電機', promised: '2026-12-18', expected: '2026-12-18' },
  { id: 'D-103', customer: '三峰産業', promised: '2026-12-20', expected: '2026-12-21' },
]
const expectedOutput =
  '【要承認・未送信】\nD-101　青葉商会 様　出荷予定を2026-12-17から2026-12-19に変更いたします。\nD-103　三峰産業 様　出荷予定を2026-12-20から2026-12-21に変更いたします。'
const extract = '出荷予定日が約束日より遅い注文を原票から抽出する'
const transfer = '部門間の受け渡し用に遅延一覧をCSVに転記する'
const draft = '遅延対象ごとに注文番号・宛名・変更前後の出荷日を含む案内文を作る'
const audit = '案内文の対象・宛名・日付を原票全件と独立照合し、人の承認に回す'
const integrated = '出荷遅延の検出から案内文の照合まで'
const rules = '人が最終判断する。外部送信・原票変更は禁止。'
type LabMode = 'approve' | 'hold'

function job(brief: string, outcome: string, steps: Step[]): Assignment {
  return {
    id: crypto.randomUUID(),
    brief,
    outcome,
    steps,
    rules,
    model: model.id,
    sources: [
      {
        name: '同一日の出荷原票',
        scope: '注文番号・宛名・約束日・出荷予定日',
        route: 'manual',
        endpoint: '',
        operation: '',
      },
    ],
    discussion: [],
    approved: false,
    results: [],
  }
}
export function originals() {
  return [
    job('受注管理の出荷遅延集計', '遅延注文の一覧を顧客サポートへ渡す。', [
      { name: 'AIハル', role: '遅延抽出', instruction: extract },
      { name: 'AIソウ', role: '転記', instruction: transfer },
    ]),
    job('顧客サポートの案内文準備', '遅延対象の案内文を全件照合し、人に提出する。', [
      { name: 'AIミオ', role: '再抽出', instruction: extract },
      { name: 'AIアオ', role: '案内作成', instruction: draft },
      { name: 'AIナギ', role: '独立照合', instruction: audit },
    ]),
  ]
}

// Mock the language model, not the ledger, role sessions, ballots or task
// execution. Each step consumes the actual previous output. Independent
// verification uses a separate, hand-checked answer for this fixture.
function perform(instruction: string, text: string, prior: string) {
  const { orders, csv } = JSON.parse(text) as { orders: typeof input; csv?: string }
  assert.deepEqual(orders, input)
  if (instruction === extract) {
    const rows = orders.filter((order) => order.expected > order.promised)
    if (csv !== undefined)
      assert.deepEqual(
        csv.split('\n').map((line) => line.split(',')),
        rows.map((x) => [x.id, x.customer, x.promised, x.expected]),
      )
    return JSON.stringify(rows)
  }
  if (instruction === transfer)
    return (JSON.parse(prior) as typeof input)
      .map((row) => [row.id, row.customer, row.promised, row.expected].join(','))
      .join('\n')
  if (instruction === draft)
    return [
      '【要承認・未送信】',
      ...(JSON.parse(prior) as typeof input).map(
        (row) =>
          row.id +
          '　' +
          row.customer +
          ' 様　出荷予定を' +
          row.promised +
          'から' +
          row.expected +
          'に変更いたします。',
      ),
    ].join('\n')
  assert.equal(instruction, audit)
  assert.equal(prior, expectedOutput)
  return prior
}

const reasons = {
  CEO: '出荷遅延の検出から人への提出まで一つのチームで担当できます。',
  CAIO: '案内作成と照合を別の社員に割り当て、独立性を維持します。',
  CTO: '同じ版の出荷原票を利用できるため、部門間の転記を省けます。',
  CFO: '同一入力での業務工程は5から3になります。実際の費用削減額は未測定です。',
  CRO: '外部送信の権限を付与せず、送信前に人が判断します。',
}
function offline(mode: LabMode): typeof fetch {
  return async (url, init) => {
    assert.equal(url, model.url)
    const prompt = JSON.parse(JSON.parse(String(init!.body)).messages[1].content)
    const { 担当: role, 審議資料: agenda } = prompt
    const reply = (value: unknown) =>
      Response.json({ choices: [{ message: { role: 'assistant', content: JSON.stringify(value) } }] })
    if (!agenda)
      return reply({ action: 'finish', value: perform(role.instruction, prompt.今回の入力, prompt.前工程) })
    if (role === '分析担当' && agenda.隔離試行) {
      const { 試行成果: output, 工程: steps } = agenda.隔離試行
      const expectedCsv = 'D-101,青葉商会,2026-12-17,2026-12-19\nD-103,三峰産業,2026-12-20,2026-12-21'
      assert.equal(output, steps.at(-1).instruction === transfer ? expectedCsv : expectedOutput)
      return reply({ status: 'met', remedy: 'none', reason: '演習の期待結果と全件一致' })
    }
    if (role === '接続設計担当') return reply({ reason: '手渡し資料のみ。外部接続なし。' })
    if (role === '業務デザイナー')
      return reply({ instructions: agenda.現行.工程.map((s: Step) => s.instruction) })
    if (role === '組織デザイナー')
      return reply({ staff: { step_1: 'member_1', step_2: 'member_2', step_3: 'member_3' }, additions: [] })
    assert.ok(isBoardRole(role))
    const merge = agenda.設計.目的 === integrated
    if (merge && mode === 'hold' && role === 'CRO')
      return reply({
        approve: false,
        reason: '原票を部門間で共有する許可が未確認です。',
        risk: '目的外利用の懸念があります。',
        directive: 'データ管理者に原票の共有許可を確認してください。',
      })
    return reply({
      approve: true,
      reason: merge ? reasons[role] : '演習用の現行業務の実行を承認します。',
      risk: '',
      directive: '',
    })
  }
}

// Exact equivalence for this fixture only. A repeated extraction is not an
// independent quality gate. Require identical inputs, authority and observed
// results as well as proof that the intermediate CSV only carries these rows.
function design(jobs: Assignment[]) {
  assert.equal(jobs.length, 2)
  const [a, b] = jobs
  assert.deepEqual(a.sources, b.sources)
  assert.equal(a.rules, b.rules)
  assert.equal(a.model, b.model)
  const steps = jobs.flatMap((j) => j.steps)
  const [first, bridge, duplicate, writer, verifier] = steps
  assert.deepEqual(
    steps.map((s) => s.instruction),
    [extract, transfer, extract, draft, audit],
  )
  assert.equal(a.results[0].steps[0].output, b.results[0].steps[0].output)
  assert.notEqual(writer.role, verifier.role)
  const removed = [
    { ...bridge, reason: '同じチームの次工程に結果を渡せるため、部門間の転記が不要。' },
    { ...duplicate, reason: '同じ原票・同じ条件から抽出した結果が一致。案内文の独立照合は残す。' },
  ]
  const next = job(
    integrated,
    b.outcome,
    [first, writer, verifier].map((s, i) => ({ ...s, name: ['AIサク', 'AIリオ', 'AIセナ'][i] })),
  )
  next.rules += a.brief + 'と' + b.brief + 'を統合し、旧2業務を同時に停止する。'
  return { next, removed }
}

function snapshot(active: Assignment[]) {
  let turns = 0
  const jobs = active.map((job) => {
    const result = job.results[0]
    const agents = result.agents
    assert.ok(
      agents && agents.every((a) => a.runtime && a.outcome === 'completed' && a.state === 'released'),
    )
    turns += agents.reduce((n, a) => n + a.turns, 0)
    const steps = result.steps.map(({ role, name, instruction, id, output }) => {
      const employeeId = agents.find((a) => a.id === id)?.employeeId
      assert.ok(employeeId)
      return { role, name, instruction, employeeId, output }
    })
    return { id: job.id, title: job.brief, steps }
  })
  const all = jobs.flatMap((j) => j.steps)
  const metrics = {
    jobs: jobs.length,
    employees: new Set(all.map((s) => s.employeeId)).size,
    steps: all.length,
    handoffs: all.slice(1).filter((s, i) => s.employeeId !== all[i].employeeId).length,
    crossJobHandoffs: jobs.length - 1,
    turns,
  }
  return { jobs, metrics, output: all.at(-1)!.output }
}

async function exercise(mode: LabMode) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  try {
    const [one, two] = originals()
    const read = async () => (await db.read())!
    const send = async (cmd: Command) => apply(db, cmd, crypto.randomUUID(), (await read()).seq, true)
    await db.change('init', 0, () => {
      const base = initial()
      base.state.assignments = [one, two]
      return base
    })
    await send({
      action: 'narrative',
      version: 0,
      fields: {
        mission: '出荷変更を正確に伝える',
        vision: '必要な案内を滞りなく届ける',
        values: '正確性と説明責任',
        story: '架空の物流会社',
        priorities: '正確さを優先する',
        boundaries: rules,
      },
    })
    async function launch(original: Assignment, text: string) {
      const pre = await send({ action: 'approve', target: original.id })
      const draft = pre.state.assignments.find((j) => j.id === original.id)!
      assert.ok(draft.candidate && !draft.approved)
      const result = await send({
        action: 'trial',
        target: original.id,
        text,
        decision: draft.candidate.decision.id,
      })
      const job = result.state.assignments.find((j) => j.id === original.id)!
      assert.ok(job.board?.stage === 'post' && job.board.trial?.passed && authorized(job))
      assert.equal(job.results.length, 0)
      return send({ action: 'run', target: original.id, text })
    }
    const text = JSON.stringify({ orders: input })
    const step1 = await launch(one, text)
    const csv = step1.state.assignments[0].results[0].steps.at(-1)!.output
    const base = await launch(two, JSON.stringify({ orders: input, csv }))
    const previous = base.state.assignments
    const before = snapshot(previous)
    const { next, removed } = design(previous)
    const available = endpoints()
    checkReady(next, available)
    const id = crypto.randomUUID()
    const signal = new AbortController().signal
    // Deliberate on an unregistered proposal. No write to a live deployment.
    const { job: candidate, decisions } = await deliberate({
      id,
      job: next,
      state: base.state,
      endpoints: available,
      resolve: db.headquarters,
      periodic: false,
      signal,
      trial: (job, pre, attempt) =>
        runAssignmentTrial({
          job,
          pre,
          attempt,
          state: base.state,
          signal,
          resolve: db.headquarters,
          input: { at: new Date().toISOString(), digest: designDigest(job), text, references: [] },
          async progress() {},
        }),
      references: [],
      prior: [],
      normalize(steps) {
        assert.deepEqual(steps, next.steps)
        return steps
      },
      async progress() {},
    })
    const last = decisions.at(-1)!
    const minute = minutes(id, candidate, decisions, [], 'launch')
    const approved = last.status === 'approved' && (await currentBoard(candidate, db.headquarters))
    if (approved) {
      checkReady(candidate, available)
      assert.ok(last.votes.every((v) => v.approve))
      assert.deepEqual(candidate.steps, next.steps)
      assert.deepEqual(
        decisions.map((d) => d.stage),
        ['pre', 'post'],
      )
      assert.ok(last.trial?.passed && last.trial.preId === decisions[0].id)
    }
    // A single optimistic transaction binds the vote, the source jobs and all
    // employee status changes. Any concurrent change aborts the whole switch.
    const change = await db.change(id, base.seq, (old) => {
      const state = structuredClone(old!)
      const teamChanges: Assignment[] = []
      if (approved) {
        for (const original of state.assignments) {
          assert.ok(authorized(original))
          archiveBoard(original)
          original.approved = false
          teamChanges.push(original)
        }
        state.assignments.push(candidate)
        teamChanges.push(candidate)
      }
      return {
        state,
        minute,
        teamChanges,
        event: {
          action: approved ? 'merge' : 'hold',
          target: candidate.id,
          label: minute.summary,
          actor: '統合演習',
        },
      }
    })
    if (approved) {
      for (const old of previous) {
        await assert.rejects(send({ action: 'run', target: old.id, text }), Invalid)
      }
      await send({ action: 'run', target: candidate.id, text })
    } else {
      assert.deepEqual(change.state.assignments, previous)
    }
    const final = await read()
    const after = snapshot(final.state.assignments.filter(authorized))
    const directory = (await db.directory.list()).filter((e) => e.scope !== 'platform')
    const old = directory.filter((e) => e.scope !== candidate.id)
    const newPeople = directory.filter((e) => e.scope === candidate.id)
    assert.equal(old.length, before.metrics.employees)
    assert.ok(old.every((e) => e.status === (approved ? 'suspended' : 'active')))
    assert.equal(newPeople.length, approved ? 3 : 0)
    assert.ok(newPeople.every((e) => e.status === 'active'))
    assert.equal(after.output, expectedOutput)
    const stored = (await db.priorMinutes(candidate.id))[0]
    assert.equal(stored.seq, change.seq)
    assert.equal(stored.rounds.length, decisions.length)
    const checks = {
      sameOutput: before.output === after.output,
      independentReview:
        after.jobs.at(-1)!.steps.at(-2)!.employeeId !== after.jobs.at(-1)!.steps.at(-1)!.employeeId,
      humanApprovalRequired: final.state.assignments
        .filter(authorized)
        .every((j) => j.rules.includes(rules)),
      historyPreserved: previous.every((j) =>
        isDeepStrictEqual(final.state.assignments.find((item) => item.id === j.id)?.results, j.results),
      ),
    }
    assert.ok(Object.values(checks).every(Boolean))
    return {
      title: '出荷遅延の検出から案内文の照合まで',
      note: '架空の受注3件を使用。工程の選定はこの例専用の規則、モデル応答と票は模擬。Vivantの台帳、エージェントの起動と回収、投票集計、配置と業務実行を一時DBで検証。送信は行いません。',
      input,
      before,
      after,
      removed,
      checks,
      decision: {
        approved,
        summary: stored.summary,
        votes: last.votes,
        rounds: stored.rounds.map((r) => r.votes),
        meetingId: stored.id,
        seq: stored.seq,
      },
      roster: directory.map(({ id, scope, role, name, status }) => ({ id, scope, role, name, status })),
      suspended: old.filter((e) => e.status === 'suspended').length,
      created: newPeople.length,
    }
  } finally {
    await db.close()
  }
}

// The injected fetch is process-wide. This CLI and its Node tests run in
// their own process; never mount this function in the application server.
let running = false
export async function runPortfolioLab(mode: LabMode = 'approve') {
  assert.ok(mode === 'approve' || mode === 'hold')
  assert.ok(!running)
  running = true
  const env = process.env
  const fetch = globalThis.fetch
  try {
    process.env = { VIVANT_ENDPOINTS: JSON.stringify([model]) }
    globalThis.fetch = offline(mode)
    return await exercise(mode)
  } finally {
    globalThis.fetch = fetch
    process.env = env
    running = false
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const hold = args[0] === '--hold'
  if (hold) args.shift()
  if (args.length !== 2 || args[0] !== '--out' || !args[1].endsWith('.json'))
    throw Error('node scripts/portfolio-lab.ts [--hold] --out <new-file.json>')
  const report = await runPortfolioLab(hold ? 'hold' : 'approve')
  await writeFile(args[1], JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(report.decision.summary, report.before.metrics, report.after.metrics, report.checks)
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { specialties } from './advisorRoute.ts'
import { agentNameFor } from './agentTypes.ts'
import { initializeDirectory, syncEmployees } from './directory.ts'
import { isEmployeeName, isNewEmployeeName } from './employeeNames.ts'
import { boardNames, isBoardRole, qualityPosts } from './headquarters.ts'
import { hostedPlan } from './hostedPlan.ts'
import { openLedger } from './ledger.ts'
import { initial } from './platform.ts'
import { registeredPost, registeredSteps } from './hostedRegistry.ts'
import type { Query } from './ledger.ts'
import type { Assignment, Session } from './schema.ts'

test('本部5人・10人の旧台帳に不足する担当を追記し、社員ID・既存の登録名・ハヤトの配備版を保持する', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const query: Query = (sql, args) => db.query(sql, args)
  const boot = () => db.transaction((tx) => initializeDirectory((sql, args) => tx.query(sql, args)))
  await query('CREATE TABLE vivant_platform_snapshot(seq integer, state jsonb)')
  await boot()
  const members = async () =>
    (
      await query<{ id: string; role: string; name: string }>(
        "SELECT id, role, name FROM vivant_ai_employees WHERE scope = 'platform' ORDER BY id",
      )
    ).rows
  const removePosts = async (seats: string[]) => {
    for (const table of ['vivant_agent_definitions', 'vivant_hosted_agents'])
      await query(
        `DELETE FROM ${table} WHERE employee_id IN
        (SELECT id FROM vivant_ai_employees WHERE role = ANY($1::text[]))`,
        [seats],
      )
    await query('DELETE FROM vivant_ai_employees WHERE role = ANY($1::text[])', [seats])
  }
  // Reconstruct a pre-board installation, retaining a manually named employee.
  await removePosts([...Object.keys(boardNames), ...Object.keys(qualityPosts)])
  await query("UPDATE vivant_ai_employees SET name = CASE WHEN role = '分析担当' THEN 'AIマコト' END")
  await query(`UPDATE vivant_agent_definitions d
    SET definition = definition || jsonb_build_object('name', e.name)
    FROM vivant_ai_employees e WHERE e.id = d.employee_id`)
  const old = await members()
  assert.equal(old.length, 5)
  const history = async () =>
    (
      await query(
        'SELECT * FROM vivant_agent_definitions WHERE revision = 1 AND employee_id = ANY($1::uuid[]) ORDER BY employee_id',
        [old.map((p) => p.id)],
      )
    ).rows
  const before = await history()
  await boot()
  const enrolled = await members()
  assert.equal(enrolled.length, 12)
  await boot()
  assert.deepEqual(await members(), enrolled)
  assert.deepEqual(await history(), before)
  const fixed = { CEO: 'AIアキラ', CAIO: 'AIユイ', CTO: 'AIレン', CFO: 'AIカナメ', CRO: 'AIシン' }
  assert.deepEqual(boardNames, fixed)
  for (const [role, name] of Object.entries(fixed)) {
    const post = await registeredPost(query, 'platform', role)
    assert.equal(post.name, name)
    assert.deepEqual(post.definition, { profile: 'board', role, name, scope: 'platform' })
    assert.deepEqual(post.agent, { name: agentNameFor(post.id), revision: 1 })
  }
  const names = {
    AIハヤト: 'AIハヤト',
    業務デザイナー: 'AIアヤ',
    組織デザイナー: 'AIツカサ',
    接続設計担当: 'AIツナグ',
    分析担当: 'AIマコト',
  }
  for (const { id, role, name } of old) {
    const post = await registeredPost(query, 'platform', role)
    assert.equal(post.id, id)
    assert.equal(post.name, names[role as keyof typeof names])
    assert.equal(post.definition.name, post.name)
    assert.equal(post.agent.name, agentNameFor(id))
    assert.equal(post.agent.revision, name || role === 'AIハヤト' ? 1 : 2)
  }
  // An installation with an existing board only needs two new registrations.
  await removePosts(Object.keys(qualityPosts))
  const previous = await members()
  assert.equal(previous.length, 10)
  await boot()
  const upgraded = await members()
  assert.equal(upgraded.length, 12)
  assert.deepEqual(
    upgraded.filter((e) => !Object.hasOwn(qualityPosts, e.role)),
    previous,
  )
  await boot()
  assert.deepEqual(await members(), upgraded)
  assert.deepEqual(qualityPosts, { ファクトチェッカー: 'AIシオリ', 独立レビュー担当: 'AIリツ' })
  for (const [role, name] of Object.entries(qualityPosts)) {
    const post = await registeredPost(query, 'platform', role)
    assert.deepEqual(post.definition, { profile: 'quality', role, name, scope: 'platform' })
    assert.deepEqual(post.agent, { name: agentNameFor(post.id), revision: 1 })
    assert.equal(Object.hasOwn(specialties, role), false)
    assert.equal(isBoardRole(role), false)
    assert.equal(isEmployeeName(name), true)
    assert.equal(isNewEmployeeName(name), false)
  }
})

test('同じ役職と名前の委託先社員がいても経営ボード・品質管理担当の社員IDと権限を継承しない', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const query: Query = (sql, args) => db.query(sql, args)
  await query('CREATE TABLE vivant_platform_snapshot(seq integer, state jsonb)')
  await initializeDirectory(query)
  const job: Assignment = {
    id: crypto.randomUUID(),
    approved: true,
    brief: '見積もりの照合',
    model: 'test',
    outcome: '差分表',
    rules: '照合のみ',
    sources: [],
    steps: [
      { role: 'CFO', name: boardNames.CFO, instruction: '見積表の費目を照合' },
      ...Object.entries(qualityPosts).map(([role, name]) => ({
        role,
        name,
        instruction: '明細をまとめる',
      })),
    ],
    discussion: [],
    results: [],
  }
  await syncEmployees(query, job)
  const officer = await registeredPost(query, 'platform', 'CFO')
  const worker = await registeredPost(query, job.id, 'CFO', job)
  assert.notEqual(worker.id, officer.id)
  assert.notEqual(worker.agent.name, officer.agent.name)
  assert.equal(worker.definition.profile, 'worker')
  assert.equal(officer.definition.profile, 'board')
  for (const role of Object.keys(qualityPosts)) {
    const reviewer = await registeredPost(query, 'platform', role)
    const legacy = await registeredPost(query, job.id, role, job)
    assert.notEqual(legacy.id, reviewer.id)
    assert.notEqual(legacy.agent.name, reviewer.agent.name)
    assert.equal(legacy.definition.profile, 'worker')
    assert.equal(reviewer.definition.profile, 'quality')
  }
  await query(
    "UPDATE vivant_agent_definitions SET definition = jsonb_set(definition,'{profile}','\"specialist\"') WHERE employee_id=$1",
    [officer.id],
  )
  await assert.rejects(registeredPost(query, 'platform', 'CFO'), /承認した定義/)
})

test('旧台帳に1対1で追記し、再起動時は既存版を上書きしない。休止中の下書きは定義に含めない', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const job: Assignment = {
    id: crypto.randomUUID(),
    approved: true,
    model: 'model1',
    steps: [{ role: '照合', name: 'AIアオイ', instruction: '初版の指示' }],
    brief: '非公開の依頼',
    sources: [
      { name: '非公開の資料', scope: '非公開', operation: '非公開', route: 'API', endpoint: '非公開' },
    ],
    outcome: '非公開の要件',
    rules: '非公開の条件',
    discussion: [{ question: '非公開の会話', answer: '非公開の回答', model: 'model1' }],
    results: [],
  }
  const member = crypto.randomUUID()
  const paused = crypto.randomUUID()
  const retired = crypto.randomUUID()
  const query: Query = (sql, args) => db.query(sql, args)
  await query('CREATE TABLE vivant_platform_snapshot(seq integer, state jsonb)')
  await query('INSERT INTO vivant_platform_snapshot VALUES (9,$1::jsonb)', [
    JSON.stringify({ assignments: [job, { ...job, id: 'draft', approved: false }] }),
  ])
  await query(`CREATE TABLE vivant_ai_employees (
    id uuid PRIMARY KEY, scope text, role text, name text, status text DEFAULT 'active',
    created_at timestamptz DEFAULT clock_timestamp(),changed_at timestamptz DEFAULT clock_timestamp(),
    hr_id text,entra_object_id uuid,entra_tenant_id uuid)`)
  await query(
    `INSERT INTO vivant_ai_employees(id,scope,role,name,status) VALUES
    ($1,$2,'照合','AIアオイ','active'),($3,'draft','照合','AIアオイ','suspended'),($4,$2,'照合','AIアオイ','retired')`,
    [member, job.id, paused, retired],
  )
  const bootstrap = () => db.transaction((tx) => initializeDirectory((sql, args) => tx.query(sql, args)))
  await bootstrap()
  const history = async (id: string) =>
    (
      await query<{
        revision: number
        definition: { profile: string; steps?: unknown[] }
        agent_name: string
      }>(
        'SELECT revision, definition, agent_name FROM vivant_agent_definitions JOIN vivant_hosted_agents USING(employee_id) WHERE employee_id=$1 ORDER BY revision',
        [id],
      )
    ).rows
  const before = await history(member)
  assert.equal(before.length, 1)
  assert.equal(before[0].agent_name, agentNameFor(member))
  assert.equal(before[0].definition.profile, 'worker')
  assert.doesNotMatch(JSON.stringify(before), /非公開/)
  for (const id of [paused, retired]) {
    const [post] = await history(id)
    assert.equal(post.agent_name, agentNameFor(id))
    assert.equal(post.definition.profile, 'inactive')
    assert.equal(post.definition.steps, undefined)
  }
  assert.deepEqual(await registeredSteps(query, job), job.steps)
  const next = { ...job, steps: [{ ...job.steps[0], instruction: '変更後' }] }
  await syncEmployees(query, next)
  await syncEmployees(query, next)
  await bootstrap()
  const after = await history(member)
  assert.equal(after.length, 2)
  assert.deepEqual(after[0], before[0])
  assert.equal(after[1].agent_name, before[0].agent_name)
  assert.equal(after[1].revision, 2)
  assert.deepEqual(after[1].definition.steps, [{ position: 0, instruction: '変更後' }])
  await assert.rejects(registeredSteps(query, job))
  await assert.rejects(
    query('INSERT INTO vivant_hosted_agents(employee_id,agent_name) VALUES ($1,$2)', [
      member,
      agentNameFor(member),
    ]),
    { code: '23505' },
  )
  await assert.rejects(
    query('UPDATE vivant_hosted_agents SET agent_name=$1 WHERE employee_id=$2', [
      agentNameFor(paused),
      member,
    ]),
    { code: '23514' },
  )
})

test('1,000件の旧承認業務を一括移行し、委託先3,000人と本部の登録を照合。実行プロセスは起動しない', async (t) => {
  const ledger = await openLedger<Session>({ dir: 'memory://' })
  t.after(ledger.close)
  const headquarters = await ledger.directory.list()
  const jobs = Array.from({ length: 1000 }, (_, i): Assignment => ({
    id: crypto.randomUUID(),
    approved: true,
    model: 'local',
    steps: ['収集', '照合', '報告', '照合'].map((role, index) => ({ role, instruction: i + '-' + index })),
    brief: 'テスト',
    outcome: '確認',
    rules: '人が確認',
    sources: [],
    discussion: [],
    results: [],
  }))
  await ledger.change('import', 0, () => {
    const snapshot = initial()
    snapshot.state.assignments = jobs
    return snapshot
  })
  const employees = await ledger.directory.list()
  const plan = hostedPlan({ employees })
  assert.equal(plan.totals.active, 3000 + headquarters.length)
  assert.equal(plan.totals.employees, plan.totals.active)
  assert.ok(plan.agents!.every((a) => a.localRevision === 1 && a.intent === 'ensure-dedicated-agent'))
  assert.deepEqual(
    employees.filter((e) => e.scope === 'platform'),
    headquarters,
  )
  for (const index of [0, 499, 999])
    assert.deepEqual(await ledger.directory.steps(jobs[index]), jobs[index].steps)
  assert.equal(ledger.hayato.status(), undefined)
})

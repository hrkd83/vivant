import { seedApproval } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Conflict, openLedger } from './ledger.ts'
import { apply, change, initial, Invalid } from './platform.ts'
import { createHandoffs, readHandoff } from './handoff.ts'
import {
  createSummarizer,
  handleMemory,
  InvalidMemory,
  liaisonScope,
  recallMemory,
  recallVoice,
} from './memory.ts'
import type { HandoffFields, MemoryRef, MemoryView } from './memoryTypes.ts'
import { missing, type Command, type Session } from './schema.ts'
import type { Designers, ReadKnowledge } from './teamPlanning.ts'
import { resolveThread, threadIdFor } from './threads.ts'
import { threadTitle } from '../src/threadList.ts'

// A full design starts separate Python processes for the procedure and the team.
const designWait = { timeout: 15_000 }
const ref = { model: 'llm', epoch: 0 }
const scope = liaisonScope(ref)
const draft: HandoffFields = {
  brief: '不足品の報告',
  outcome: '一覧',
  sources: ['入庫表'],
  timing: '月曜',
  process: ['不足品だけ抽出'],
  rules: ['本人が確認'],
  open: ['送信条件'],
  next: 'どこに報告しますか？',
}
const update = (changes: Partial<HandoffFields> = {}) =>
  JSON.stringify({ action: 'update', draft: { ...draft, ...changes } })
const keep = JSON.stringify({ action: 'keep', draft: null })
const cancel = JSON.stringify({ action: 'cancel', draft: null })
function deferred() {
  let resolve!: (value: string) => void
  const promise = new Promise<string>((done) => (resolve = done))
  return { resolve, promise }
}
const intake = (through: number, target?: string) =>
  ({ action: 'intake', model: ref.model, memoryEpoch: 0, handoffThrough: through, target }) as const
async function fixture(
  t: TestContext,
  responses: (string | Promise<string>)[],
  quietMs = 1,
  api?: Designers,
  readKnowledge?: ReadKnowledge,
) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  const session = crypto.randomUUID()
  const summaries = createSummarizer(db.memory, async () =>
    JSON.stringify({ facts: [], open: [], next: '' }),
  )
  const calls: { id: string; system: string; payload: Record<string, any>; signal: AbortSignal }[] = []
  const service = createHandoffs(
    db.memory,
    async (id, system, prompt, schema, signal) => {
      calls.push({ id, system, payload: JSON.parse(prompt), signal })
      assert.equal(schema.additionalProperties, false)
      return (await responses.shift()) ?? ''
    },
    quietMs,
    api,
    undefined,
    undefined,
    readKnowledge,
  )
  t.after(async () => {
    service.close()
    summaries.close()
    await db.close()
  })
  t.mock.property(process, 'env', {
    VIVANT_ENDPOINTS: JSON.stringify(
      ['llm', 'other'].map((id) => ({
        id,
        name: id,
        protocol: 'LLM',
        model: 'mock',
        url: 'https://llm.invalid/chat',
      })),
    ),
  })
  await db.change('init', 0, initial)
  const state = async () => (await db.read())!
  const request = (body: unknown, consent = true) => handleMemory(db, summaries, body, consent, service)
  const view = async (key: MemoryRef = ref) =>
    (await request({ action: 'read', ...key }, false)) as MemoryView
  const settled = async (key: MemoryRef = ref) => {
    await t.waitFor(() => assert.equal(service.updating(liaisonScope(key)), false), { timeout: 3500 })
    return view(key)
  }
  const voice = (index: number, text: string, role = 'user', key: MemoryRef = ref) =>
    request({ action: 'append', session, ...key, entries: [{ index, text, role }] })
  const send = async (cmd: Command, id: string = crypto.randomUUID()) =>
    apply(db, cmd, id, (await state()).seq, cmd.action === 'chat', (key) => service.schedule(key, true))
  return { db, summaries, service, calls, state, request, view, settled, voice, send }
}

test('長い引き継ぎの業務定義を各項目と全体の末尾まで保持し、不正な末尾は拒否する', () => {
  const long = '資料の利用条件。'.repeat(320) + '未確認の場合は処理を止める'
  const fields = { ...draft, brief: long, outcome: long, timing: long, process: [long], rules: [long] }
  const previous = { draft, through: 4 }
  assert.deepEqual(readHandoff(update(fields), previous, 5).draft, fields)
  assert.throws(() => readHandoff(update({ ...fields, rules: [long + 'token=secret'] }), previous, 5))
  assert.throws(() => readHandoff(update({ ...fields, outcome: long + '\0' }), previous, 5))
})

test('引き継ぎには許可された項目だけを採用し、注入された操作・承認・件数超過を拒否する', () => {
  const previous = { draft, through: 4 }
  for (const invalid of [
    { action: 'run', draft: null },
    { action: 'keep', draft },
    { action: 'cancel', draft: null, approved: true },
    { action: 'update', draft: { ...draft, approved: true } },
    { action: 'update', draft: { ...draft, brief: '  ' } },
    { action: 'update', draft: { ...draft, sources: [{ endpoint: 'foreign' }] } },
    { action: 'update', draft: { ...draft, sources: ['https://invalid.test'] } },
    { action: 'update', draft: { ...draft, rules: ['password=do-not-copy'] } },
    { action: 'update', draft: { ...draft, process: Array(9).fill('X') } },
  ])
    assert.throws(() => readHandoff(JSON.stringify(invalid), previous, 5))
  assert.deepEqual(readHandoff(keep, previous, 5), { draft, through: 5 })
  assert.deepEqual(readHandoff(cancel, previous, 5), { through: 5, boundary: 5 })
})

test('会話中の要件はテキスト回答を待たず表示し、実際に尋ねた質問を優先する。重複送信しない', async (t) => {
  const { db, send, view, voice, state, calls } = await fixture(t, [update(), keep])
  const delayed = deferred()
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const input = JSON.parse(JSON.parse(String(init.body)).messages[1].content)
    assert.deepEqual(input.記憶.直近の発言, [])
    return Response.json({ choices: [{ message: { role: 'assistant', content: await delayed.promise } }] })
  })
  const cmd = {
    action: 'chat',
    model: ref.model,
    text: '倉庫の不足品を毎週調べてほしい',
    memoryEpoch: 0,
  } as const
  const id = crypto.randomUUID()
  const reply = send(cmd, id)
  try {
    await t.waitFor(async () => assert.equal((await view()).handoff?.timing, '月曜'))
    assert.equal((await state()).state.active?.action, 'chat')
    assert.match(await recallVoice(db, ref), /整理中の要件.*入庫表/)
  } finally {
    delayed.resolve('わかりました。入庫表で確認しますか？ それとも別の台帳ですか？')
  }
  await reply
  await send(cmd, id)
  const current = await view()
  assert.equal(current.handoff?.next, '入庫表で確認しますか？ それとも別の台帳ですか？')
  assert.equal(current.entries.length, 2)
  assert.equal(calls.length, 1)
  assert.deepEqual((await state()).state.assignments, [])
  await voice(0, 'それは今度考えます。')
  await t.waitFor(() => assert.equal(calls.length, 2))
  assert.equal(calls[1].payload.現在の案.brief, draft.brief)
  assert.equal(calls[1].payload.直近の発言[0].今回, false)
  assert.equal(calls[1].payload.直近の発言.at(-1).今回, true)
})

test('通話の途中で字幕をまとめ、応答中の訂正は一度だけ取り込み、AI単独の発言で開始しない', async (t) => {
  const delayed = deferred()
  const { calls, view, voice, state, settled, db } = await fixture(
    t,
    [delayed.promise, update({ timing: '金曜' }), cancel, keep],
    25,
  )
  await voice(0, '新しい仕事を作りますか？', 'assistant')
  assert.equal((await view()).handoff, undefined)
  assert.equal(calls.length, 0)
  await voice(1, '不足品を')
  await voice(2, '確認してほしい。')
  await t.waitFor(() => assert.equal(calls.length, 1))
  assert.equal(calls[0].payload.直近の発言.at(-1).text, '不足品を確認してほしい。')
  assert.equal((await view()).handoffStatus, 'updating')
  await voice(3, '金曜に訂正')
  await voice(3, '金曜に訂正')
  delayed.resolve(update())
  const after = await settled()
  assert.equal(after.handoff?.timing, '金曜')
  assert.equal(calls.length, 2)
  assert.equal(calls[1].payload.現在の案.timing, '月曜')
  assert.equal((await recallMemory(db.memory, scope, 0)).整理中の要件?.timing, '金曜')
  await voice(4, 'この件を取り消します')
  assert.equal((await settled()).handoff, undefined)
  await voice(5, 'おはよう')
  assert.equal((await settled()).handoff, undefined)
  assert.equal(calls[3].payload.現在の案, undefined)
  assert.doesNotMatch(JSON.stringify(calls[3].payload), /不足品|金曜/)
  assert.equal((await state()).seq, 1)
})

test('要件整理が失敗しても前の案を維持。未処理分の明示再試行と古い版の転記拒否', async (t) => {
  const { calls, voice, settled, send, request, state, view } = await fixture(t, [
    update(),
    'broken',
    update({ timing: '金曜' }),
  ])
  await voice(0, '月曜の報告')
  const first = (await settled()).handoff!
  await voice(1, '訂正、金曜')
  const failed = await settled()
  assert.equal(failed.handoffStatus, 'failed')
  assert.deepEqual(failed.handoff, first)
  await assert.rejects(send(intake(first.through)), Conflict)
  assert.equal((await state()).seq, 1)
  await assert.rejects(request({ action: 'handoff', ...ref }, false), InvalidMemory)
  await request({ action: 'handoff', ...ref })
  const latest = (await settled()).handoff!
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[1].payload, calls[2].payload)
  await assert.rejects(send(intake(first.through)), Conflict)
  const id = crypto.randomUUID()
  const result = await send(intake(latest.through), id)
  assert.deepEqual(await send(intake(latest.through), id), result)
  const job = result.state.assignments[0]
  assert.match(job.rules, /金曜/)
  assert.deepEqual(job.intakeQuestions, draft.open)
  assert.doesNotMatch(job.rules, /送信条件/)
  assert.equal(job.sources[0].route, 'unknown')
  assert.equal(job.sources[0].endpoint, '')
  assert.equal(job.approved, false)
  assert.equal(job.model, '')
  assert.deepEqual(job.steps, [])
  assert.equal((await view()).handoff, undefined)
  await assert.rejects(send(intake(latest.through)), Conflict)
  assert.equal((await state()).state.assignments.length, 1)
})

test('業務と接続ごとに分離し、保存した成果を上書きせず、承認済みの編集を拒否する', async (t) => {
  const { db, voice, send, settled, view, calls, state } = await fixture(t, [update(), update()])
  const target = (await send({ action: 'commission', text: '既存業務' })).state.assignments[0].id
  await send({ action: 'outcome', text: '手入力の成果', target })
  const key = { ...ref, target }
  await voice(0, 'この業務の手順を追加', 'user', key)
  const first = (await settled(key)).handoff!
  assert.equal((await view()).handoff, undefined)
  assert.equal((await view({ ...key, model: 'other' })).handoff, undefined)
  await assert.rejects(send(intake(first.through)), Conflict)
  const job = (await send(intake(first.through, target))).state.assignments[0]
  assert.equal(job.brief, '既存業務')
  assert.equal(job.outcome, '手入力の成果')
  assert.match(job.rules, /不足品/)
  await send({ action: 'source', target, source: { ...job.sources[0], route: 'manual' }, index: 0 })
  await send({ action: 'plan', model: 'llm', target, steps: [{ role: '担当', instruction: '確認' }] })
  await voice(1, '追加を検討して', 'user', key)
  const second = (await settled(key)).handoff!
  await seedApproval(db, target)
  await assert.rejects(send(intake(second.through, target)), Invalid)
  await voice(2, 'こんにちは', 'user', key)
  assert.equal((await settled(key)).handoff, undefined)
  assert.equal(calls.length, 2)
  assert.equal((await state()).state.assignments[0].approved, true)
})

test('消去によって進行中の整理も中断し、遅れて届いた案を復活させない', async (t) => {
  const delayed = deferred()
  const { service, summaries, calls, send, voice, view, db } = await fixture(t, [delayed.promise])
  await voice(0, 'テスト')
  await t.waitFor(() => assert.equal(calls.length, 1))
  await send({ action: 'forget', model: ref.model, memoryEpoch: 0 })
  service.cancel(scope)
  summaries.cancel(scope)
  assert.equal(calls[0].signal.aborted, true)
  delayed.resolve(update())
  await assert.rejects(db.memory.saveHandoff(scope, 0, { through: 0 }, { through: 1, draft }), Conflict)
  assert.deepEqual(await view(), { epoch: 1, entries: [], hasMore: false, status: 'idle' })
})

const roster = { primary: 'Luna', sol: 'Sol' }
const select = { process: { model: 'primary', effort: 'medium' }, team: { model: 'sol', effort: 'high' } }
const planned = (changes: Partial<HandoffFields> = {}) =>
  JSON.stringify({ ...JSON.parse(update(changes)), design: select })
const aside = JSON.stringify({ ...JSON.parse(keep), design: null })
const procedure = {
  title: '入庫表の不足品照合',
  factCheck: { required: true, reason: '入庫表の数量を原文と照合する。' },
  steps: [
    { name: '台帳の整理', instruction: '不足数を求める', output: '一覧', independent: false },
    { name: '原文照合', instruction: '原文と比較する', output: '検証済み一覧', independent: true },
  ],
  connections: [{ name: '入庫表', scope: '入力された数値のみ', route: 'manual' as const }],
  review: '本人が検収',
  questions: ['異常値の判断は？'],
}
const team = {
  roles: [
    { role: '集計担当', name: 'AIカズ', mission: '数量の算出' },
    { role: '照合担当', name: 'AIレン', mission: '独立検証' },
  ],
  assignment: [0, 1],
}
const api: Designers = { roster: () => roster, process: async () => procedure, team: async () => team }

test('純粋な創作の省略案を会話と業務に残す。要件・工程を手で変更した場合や旧式の再設計には引き継がない', async (t) => {
  const fields = {
    brief: '入力したお題で架空の童話を創作する',
    outcome: '短い物語',
    sources: ['お題'],
    process: [],
    rules: ['架空の世界だけを描く'],
    open: [],
    next: '',
  }
  const factCheck = { required: false, reason: '架空の物語の創作だけで、事実を主張しないため。' }
  const { db, voice, view, send, state } = await fixture(t, [planned(fields)], 1, {
    ...api,
    process: async () => ({
      title: '童話の創作',
      factCheck,
      steps: [{ name: '創作', instruction: '童話を書く', output: fields.outcome, independent: false }],
      connections: [{ name: 'お題', scope: 'テーマのみ', route: 'manual' }],
      review: '本人が確認',
      questions: [],
    }),
    team: async () => ({ roles: [{ role: '作家', name: 'AIナギ', mission: '創作' }], assignment: [0] }),
  })
  await voice(0, fields.brief)
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'ready'), designWait)
  const ready = await view()
  const memory = (await recallMemory(db.memory, scope, 0)).設計案
  assert.equal(memory?.事実照合, '省略の提案・未承認')
  assert.equal(memory?.事実照合の判断理由, factCheck.reason)
  assert.equal(memory?.独立レビュー, '必須')
  const registered = await send({
    ...intake(ready.handoff!.through),
    designRevision: ready.design!.revision,
  })
  const job = registered.state.assignments[0]
  assert.deepEqual(job.factCheck, factCheck)
  assert.equal(job.approved, false)
  const target = job.id
  const save = { action: 'plan', target, steps: job.steps, model: ref.model } as const
  const edit = (cmd: Command) => change(registered.state, cmd).state.assignments[0]
  assert.deepEqual(edit(save).factCheck, factCheck)
  assert.deepEqual(
    edit({ action: 'source', target, source: job.sources[0], index: 0 }).factCheck,
    factCheck,
  )
  const edits: Command[] = [
    { ...save, steps: [{ ...job.steps[0], instruction: '原文を要約' }] },
    { action: 'rules', target, text: '史実に忠実に' },
    { action: 'outcome', target, text: '架空の会議の議事録' },
    { action: 'source', target, source: { ...job.sources[0], name: '会議メモ' }, index: 0 },
    { action: 'remove', target, index: 0 },
  ]
  for (const cmd of edits) assert.equal(edit(cmd).factCheck, undefined)
  // A legacy planner only has an organization designer. Neither its output
  // nor an old exemption may bypass the two checks after a redesign.
  const oldPlans = [{ title: '旧形式の設計', steps: job.steps, factCheck }, job.steps]
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: JSON.stringify(oldPlans.shift()) } }] }),
  )
  for (let i = 0; i < 2; i++) {
    const cmd = { action: 'design', target, model: ref.model } as const
    const redesigned = await apply(db, cmd, crypto.randomUUID(), (await state()).seq, true)
    assert.equal(redesigned.state.assignments[0].factCheck, undefined)
  }
})

test('引き継ぎと両デザイナーはスレッドごとに組織ナレッジを参照し、再試行では再取得する', async (t) => {
  const reads: { key: MemoryRef; query: string }[] = []
  const tasks: Record<string, unknown>[] = []
  const { voice, send, request, view, calls } = await fixture(
    t,
    [planned()],
    1,
    {
      ...api,
      roster: (key) => (key.target ? undefined : roster),
      async turn(kind, _selection, input) {
        if (input.draft !== undefined) return { action: 'accept' }
        tasks.push(input.task)
        if (tasks.length === 2) throw Error('interrupted')
        return { action: 'propose', value: kind === 'process' ? procedure : team }
      },
    },
    async (key, query) => {
      reads.push({ key, query })
      // Access can be revoked between the initial design and an explicit retry.
      if (reads.length < 4) return '別件の引用' + reads.length
    },
  )
  const key = { ...ref, target: (await send({ action: 'newThread' })).events[0].target }
  await voice(0, '参考にしましょうか？', 'assistant', key)
  await voice(1, '入庫表の不足品を調べて', 'user', key)
  await t.waitFor(async () => assert.equal((await view(key)).design?.stage, 'failed'), designWait)
  await request({ action: 'design', ...key, revision: (await view(key)).design!.revision })
  await t.waitFor(async () => assert.equal((await view(key)).design?.stage, 'ready'), designWait)
  assert.deepEqual(
    reads.map((r) => r.key),
    [key, key, key, key],
  )
  assert.equal(reads[0].query, '入庫表の不足品を調べて')
  for (const { query } of reads.slice(1)) assert.match(query, /不足品の報告/)
  assert.match(calls[0].system, /組織ナレッジ.*参考情報/)
  assert.equal(calls[0].payload.組織ナレッジ, '別件の引用1')
  assert.deepEqual(tasks, [
    { 要件: draft, 組織ナレッジ: '別件の引用2' },
    { 要件: draft, 工程案: procedure, 組織ナレッジ: '別件の引用3' },
    { 要件: draft, 工程案: procedure },
  ])
  assert.doesNotMatch(JSON.stringify(await view(key)), /別件の引用/)
})

test('設計の可否と推論強度は許可された接続でだけ採用し、未登録モデルや余分な操作を拒否', () => {
  const before = { through: 0 }
  assert.throws(() => readHandoff(planned(), before, 1))
  for (const item of [
    { model: 'astra', effort: 'low' },
    { model: 'sol', effort: 'extreme' },
    { ...select.team, endpoint: 'x' },
  ])
    assert.throws(() =>
      readHandoff(
        JSON.stringify({ action: 'update', draft, design: { ...select, team: item } }),
        before,
        1,
        1,
        roster,
      ),
    )
  const waiting = readHandoff(
    JSON.stringify({ action: 'update', draft, design: null }),
    before,
    1,
    1,
    roster,
  )
  assert.equal(waiting.design, undefined)
  const accepted = readHandoff(
    JSON.stringify({ action: 'keep', draft: null, design: select }),
    waiting,
    2,
    2,
    roster,
  )
  assert.equal(accepted.design?.revision, 2)
  assert.equal(readHandoff(aside, accepted, 3, 3, roster).design?.revision, 2)
  assert.equal(
    readHandoff(JSON.stringify({ action: 'cancel', draft: null, design: select }), accepted, 4, 4, roster)
      .design,
    undefined,
  )
})

test('音声から業務→組織の順に進み、会話の処理と競合しても最新の設計をそのまま未承認で転記', async (t) => {
  const processGate = deferred(),
    teamGate = deferred(),
    keepGate = deferred()
  const seen: unknown[] = []
  const { voice, view, send, calls, state, settled, db } = await fixture(
    t,
    [planned(), keepGate.promise],
    1,
    {
      ...api,
      async process(fields, choice) {
        seen.push([fields, choice])
        await processGate.promise
        return procedure
      },
      async team(fields, plan, choice) {
        seen.push([fields, plan, choice])
        await teamGate.promise
        return team
      },
    },
  )
  await voice(0, '手渡しの入庫表を照合してほしい')
  const first = await settled()
  assert.equal(first.design?.stage, 'process')
  await t.waitFor(() => assert.deepEqual(seen, [[draft, select.process]]), { timeout: 6000 })
  await assert.rejects(send(intake(first.handoff!.through)), Conflict)
  processGate.resolve('')
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'team'), designWait)
  assert.deepEqual((await view()).design?.process, procedure)
  await t.waitFor(() => assert.deepEqual(seen[1], [draft, procedure, select.team]), { timeout: 6000 })
  const roster = (await view()).design?.agents
  assert.deepEqual(
    roster?.map((a) => a.state),
    ['released', 'working'],
  )
  await voice(1, 'ありがとう')
  await t.waitFor(() => assert.equal(calls.length, 2))
  teamGate.resolve('')
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'ready'), designWait)
  keepGate.resolve(aside)
  const result = await settled()
  const revision = result.design!.revision
  assert.equal(result.design?.designers[1].model, 'Sol')
  assert.deepEqual(result.design?.team, team)
  assert.deepEqual(
    result.design?.agents?.map((a) => a.outcome),
    ['completed', 'completed'],
  )
  assert.equal(result.design?.revision, first.design?.revision)
  assert.equal((await state()).state.assignments.length, 0)
  assert.match(JSON.stringify((await recallMemory(db.memory, scope, 0)).設計案), /照合担当/)
  assert.match(JSON.stringify((await recallMemory(db.memory, scope, 0)).設計案), /AIレン/)
  const transfer = intake(result.handoff!.through)
  await assert.rejects(send(transfer), Conflict)
  await assert.rejects(send({ ...transfer, designRevision: revision + 1 }), Conflict)
  const saved = (await send({ ...transfer, designRevision: revision })).state
  const job = saved.assignments[0]
  const linked = threadIdFor(saved, job)
  assert.ok(linked.startsWith('t-'))
  assert.equal(resolveThread(saved)?.job, undefined)
  assert.equal(threadTitle(resolveThread(saved)!), '全体相談')
  assert.equal(threadTitle(resolveThread(saved, linked)!), procedure.title)
  assert.deepEqual((await view({ ...ref, target: linked })).entries, [])
  assert.equal((await view()).entries.length, result.entries.length)
  assert.equal(job.title, procedure.title)
  assert.deepEqual(job.factCheck, procedure.factCheck)
  assert.equal(job.brief, draft.brief)
  assert.deepEqual(
    job.steps.map((s) => s.role),
    ['集計担当', '照合担当'],
  )
  assert.match(job.steps[1].instruction, /原文照合.*独立検証.*原文と比較する.*検証済み一覧/s)
  assert.deepEqual(
    job.steps.map((step) => step.name),
    ['AIカズ', 'AIレン'],
  )
  assert.equal(job.sources[0].route, 'manual')
  assert.equal(job.sources[0].endpoint, '')
  assert.equal(job.approved, false)
  assert.equal(job.model, ref.model)
  assert.deepEqual(missing(job, [{ id: ref.model, name: 'LLM', protocol: 'LLM', format: 'chat' }]), [])
  assert.match(job.rules, /本人が検収/)
  assert.deepEqual(job.intakeQuestions, [...draft.open, ...procedure.questions])
  assert.equal((await view()).design, undefined)
  await assert.rejects(
    apply(
      db,
      { action: 'run', target: job.id, text: '入庫表' },
      crypto.randomUUID(),
      (await state()).seq,
      true,
    ),
    Invalid,
  )
})

test('訂正で旧依頼を中断し外部接続は未設定の候補で保存、無断実行・承認を拒否', async (t) => {
  const slow = deferred()
  let stale: AbortSignal | undefined
  const { voice, view, send } = await fixture(t, [planned(), planned({ timing: '金曜' })], 1, {
    ...api,
    async process(fields, _, signal) {
      if (fields.timing === '月曜') {
        stale = signal
        await slow.promise
        return procedure
      }
      return { ...procedure, connections: [{ route: 'MCP', name: '候補', scope: '入庫表のみ' }] }
    },
  })
  await voice(0, '月曜の在庫確認')
  await t.waitFor(() => assert.ok(stale), { timeout: 6000 })
  const before = (await view()).design!
  await voice(1, '金曜に変更、MCPで取得')
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'ready'), designWait)
  assert.ok(stale?.aborted)
  slow.resolve('')
  const latest = await view()
  assert.notEqual(latest.design?.revision, before.revision)
  const job = (await send({ ...intake(latest.handoff!.through), designRevision: latest.design!.revision }))
    .state.assignments[0]
  assert.deepEqual(job.sources, [
    { route: 'MCP', name: '候補', scope: '入庫表のみ', operation: '', endpoint: '' },
  ])
  await assert.rejects(send({ action: 'approve', target: job.id }), Invalid)
})

test('設計の失敗や中断で勝手に再送せず、明示の再試行は完了した工程案を再利用', async (t) => {
  let first = 0,
    second = 0
  const { voice, view, request, db } = await fixture(t, [planned()], 1, {
    ...api,
    async process() {
      first++
      return procedure
    },
    async team() {
      if (++second === 1) throw Error('interrupted')
      return team
    },
  })
  await voice(0, 'この要件で進めて')
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'failed'), designWait)
  const failed = (await view()).design!
  assert.deepEqual(failed.process, procedure)
  const retry = { action: 'design', ...ref, revision: failed.revision }
  await assert.rejects(request(retry, false), InvalidMemory)
  await assert.rejects(request({ ...retry, revision: 0 }), InvalidMemory)
  assert.ok(await db.memory.saveDesign(scope, 0, 'failed', { ...failed, stage: 'team' }))
  await db.memory.recoverDesigns()
  assert.equal((await view()).design?.stage, 'failed')
  assert.deepEqual([first, second], [1, 1])
  await request(retry)
  await t.waitFor(async () => assert.equal((await view()).design?.stage, 'ready'), designWait)
  await assert.rejects(request(retry), InvalidMemory)
  assert.deepEqual([first, second], [1, 2])
})

test('設計中に引き継ぎを取り消しても遅れて届いた組織案が復活しない', async (t) => {
  const gate = deferred()
  let signal: AbortSignal | undefined
  const { voice, view, settled } = await fixture(
    t,
    [planned(), JSON.stringify({ ...JSON.parse(cancel), design: null })],
    1,
    {
      ...api,
      async team(_fields, _plan, _choice, s) {
        signal = s
        await gate.promise
        return team
      },
    },
  )
  await voice(0, '引き継ぎをお願い')
  try {
    // Cancel only once the organization designer is actually awaiting a reply.
    await t.waitFor(() => assert.ok(signal), { timeout: 6000 })
    await voice(1, '取り消して')
    assert.equal((await settled()).design, undefined)
    assert.ok(signal?.aborted)
  } finally {
    gate.resolve('')
  }
  assert.equal((await view()).design, undefined)
})

test('音声で始めた新しいスレッドから設計・転記し、同じ履歴と業務を保持。重複や別キーからの参照を拒む', async (t) => {
  const { db, voice, send, view, state, calls } = await fixture(t, [planned(), update()], 1, api)
  const target = (await send({ action: 'newThread' })).events[0].target
  const key = { ...ref, target }
  const other = (await send({ action: 'newThread' })).events[0].target
  await voice(0, '不足品をこの会話で整理したい', 'user', key)
  await t.waitFor(async () => assert.equal((await view(key)).design?.stage, 'ready'), designWait)
  const ready = await view(key)
  assert.equal((await db.memory.threadActivity())[target].draft, procedure.title)
  assert.equal(calls[0].payload.個別業務の相談, false)
  assert.equal((await view()).handoff, undefined)
  assert.equal((await view({ ...ref, target: other })).handoff, undefined)
  assert.equal((await state()).state.assignments.length, 0)
  const transfer = { ...intake(ready.handoff!.through, target), designRevision: ready.design!.revision }
  await assert.rejects(send({ ...transfer, target: other }), Conflict)
  const registered = await send(transfer)
  const job = registered.state.assignments[0]
  assert.equal(registered.state.threads?.find((t) => t.id === target)?.jobId, job.id)
  assert.equal(registered.state.threads?.find((t) => t.id === target)?.title, procedure.title)
  assert.equal(threadTitle(resolveThread(registered.state, target)!), job.title)
  assert.deepEqual((await view(key)).entries, ready.entries)
  assert.equal((await view(key)).design, undefined)
  assert.match(await recallVoice(db, key), /この会話で整理/)
  await assert.rejects(view({ ...ref, target: job.id }), InvalidMemory)
  await assert.rejects(send(transfer), Conflict)
  await voice(1, 'すでに登録した業務の相談です', 'user', key)
  await t.waitFor(async () => assert.ok((await view(key)).handoff))
  assert.equal(calls[1].payload.個別業務の相談, true)
  await assert.rejects(send(intake((await view(key)).handoff!.through, target)), Invalid)
  assert.equal((await state()).state.assignments.length, 1)
})

test('新しく聞き取った長い発言は冒頭の条件から末尾まで判定に使う', async (t) => {
  const { send, settled, calls } = await fixture(t, [keep])
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '承知しました' } }] }),
  )
  const text = '外部送信は禁止。' + '試行'.repeat(1100) + '要確認'
  await send({ action: 'chat', model: ref.model, text, memoryEpoch: 0 })
  await settled()
  assert.equal(calls[0].payload.直近の発言[0].text, text)
})

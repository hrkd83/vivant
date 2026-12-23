import { approvedFixture } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { thinkingEvent } from '../src/voiceMemory.ts'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { callKnowledge, knowledgeFor, liveKnowledge } from './knowledge.ts'
import { Conflict, openLedger } from './ledger.ts'
import { InvalidMemory, liaisonScope, recallVoice } from './memory.ts'
import { apply, Invalid } from './platform.ts'
import type { Assignment, Session } from './schema.ts'

const text = { resource: 'test-text', deployment: 'gpt-6-luna' }
const voice = { resource: 'test-voice', deployment: 'gpt-live-1' }
const grant = { text: 'test-text/gpt-6-luna', voice: 'test-voice/gpt-live-1' }
const ref = { model: aiTextId, target: 'stock', epoch: 0 }
const inquiry = { ...ref, query: '納品照合の報告が遅れた理由は？' }
const turn = { model: aiTextId, question: '非公開の相談', answer: '非公開の返答' }
const at = '2025-01-15T02:30:00Z'

function job(id: string, brief: string, role: string): Assignment {
  return {
    id,
    brief,
    outcome: '一覧',
    rules: '要確認',
    model: aiTextId,
    approved: false,
    sources: [{ route: 'manual', name: '帳票', scope: '当日分', endpoint: '', operation: '' }],
    steps: [{ role, instruction: '照合する' }],
    discussion: [turn],
    results: [],
  }
}

async function fixture(t: TestContext) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const path = '/virtual/knowledge-test.json'
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: path, PATH: '' })
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('外部通信'))
  const cli = t.mock.method(childProcess, 'execFile', () => assert.fail('認証情報の取得'))
  t.after(() => {
    process.env.VIVANT_AI_CONFIG = ''
    initAIConfig()
    assert.equal(network.mock.callCount() + cli.mock.callCount(), 0)
  })
  function configure(organization?: Partial<typeof grant>) {
    const read = t.mock.method(fs, 'readFileSync', (file: string) => {
      assert.equal(file, path)
      return JSON.stringify({ text, voice, organization })
    })
    try {
      initAIConfig()
    } finally {
      read.mock.restore()
    }
  }
  configure(grant)
  const employees = await db.directory.list()
  const stock = approvedFixture(job(ref.target, '棚卸', '在庫担当'), employees)
  const delivery = approvedFixture(job('delivery', '納品照合', '検品担当'), employees)
  const output = '梱包待ちで遅延' + '「製品」🔎"'.repeat(100)
  delivery.results.push({
    at,
    model: aiTextId,
    steps: [{ ...delivery.steps[0], id: 'old', output }],
  })
  const snapshot = await db.change('init', 0, () => ({
    event: { action: 'agent', target: delivery.id, label: '検品担当を生成', actor: 'VIVANT' },
    state: {
      assignments: [stock, delivery],
      chat: [turn],
      active: {
        action: 'run',
        id: 'run',
        agent: 'agent',
        target: delivery.id,
        role: delivery.steps[0].role,
        since: at,
        step: 0,
      },
    },
  }))
  await db.memory.append(liaisonScope({ ...ref, target: delivery.id }), 0, [
    { session: 'other', index: 0, source: 'voice', role: 'user', text: '非公開の字幕' },
  ])
  return { db, snapshot, configure }
}

test('個別相談でも両モデルに全体の件数と他業務の根拠を渡し、会話は共有しない', async (t) => {
  const { db, snapshot } = await fixture(t)
  for (const channel of ['text', 'voice'] as const) {
    const facts = knowledgeFor(snapshot, inquiry, channel)
    assert.ok(facts)
    assert.equal(facts.相談中の業務, '棚卸')
    assert.equal(facts.台帳.集計.委託業務, 2)
    assert.equal(facts.台帳.集計.稼働中のAI社員, 1)
    assert.equal(facts.台帳.実行中.職務, '検品担当')
    assert.match(facts.根拠.join(''), /納品照合.*成果物.*梱包待ちで遅延/)
    assert.doesNotMatch(JSON.stringify(facts), /非公開/)
  }
  const start = await callKnowledge(db, ref)
  assert.ok(start)
  assert.match(start, /"委託業務":2/)
  assert.match(start, /"本部在籍":7/)
  assert.match(start, /"経営ボード在籍":5/)
  for (const employee of await db.directory.list()) assert.ok(!start.includes(employee.id))
  assert.doesNotMatch(start, /非公開|梱包待ち/)
})

test('ごみ箱への移動中は業務・成果物・担当が全体の知識から外れ、復元時に承認・社員ID・記憶が戻る', async (t) => {
  const { db, snapshot } = await fixture(t)
  const target = 'delivery'
  const removedRef = { ...inquiry, target }
  const trash = { action: 'trashJob', target } as const
  const restore = { action: 'restoreJob', target } as const
  const previousStaff = await db.directory.list()
  const memory = await db.memory.read(liaisonScope(removedRef))
  await assert.rejects(apply(db, trash, 'busy', snapshot.seq, false), Invalid)
  const finished = await db.change('finish', snapshot.seq, (state) => ({
    event: { action: 'run', target, label: '担当を回収', actor: 'VIVANT' },
    state: { ...state!, active: undefined },
  }))
  const original = finished.state.assignments.find((job) => job.id === target)!
  const move = () => apply(db, trash, 'move', finished.seq, false)
  const [moved, replay] = await Promise.all([move(), move()])
  assert.deepEqual(moved, replay)
  assert.equal(moved.seq, finished.seq + 1)
  assert.equal(moved.events[0].action, 'trashJob')
  assert.deepEqual(moved.state.trash?.[0].job, original)
  assert.ok(Number.isFinite(Date.parse(moved.state.trash![0].deletedAt)))
  assert.deepEqual(moved.state.assignments, [finished.state.assignments[0]])
  assert.deepEqual(
    await db.directory.list(),
    previousStaff.map((e) => (e.scope === target ? { ...e, status: 'suspended' } : e)),
  )
  await assert.rejects(db.directory.resolve(target, original.steps[0].role))
  const directory = await db.directory.list()
  for (const channel of ['text', 'voice'] as const) {
    const facts = knowledgeFor({ ...moved, directory }, inquiry, channel)
    assert.equal(facts?.台帳.集計.委託業務, 1)
    assert.equal(facts?.台帳.集計.完了回数, 0)
    assert.equal(facts?.台帳.AI社員名簿.業務在籍, 1)
    assert.equal(facts?.台帳.AI社員名簿.休止, 0)
    assert.doesNotMatch(JSON.stringify(facts), /納品照合|梱包待ち|検品担当/)
    assert.equal(knowledgeFor(moved, removedRef, channel), undefined)
  }
  assert.equal(await liveKnowledge(db, removedRef), undefined)
  await assert.rejects(recallVoice(db, removedRef), InvalidMemory)
  await assert.rejects(apply(db, { action: 'run', target, text: '記録' }, 'run', moved.seq, true), Invalid)
  await assert.rejects(apply(db, restore, 'stale', finished.seq, false), Conflict)
  const restored = await apply(db, restore, 'restore', moved.seq, false)
  assert.equal(restored.events[0].action, 'restoreJob')
  assert.deepEqual(
    restored.state.assignments.find((job) => job.id === target),
    original,
  )
  assert.equal(restored.state.trash, undefined)
  assert.deepEqual(await db.directory.list(), previousStaff)
  assert.deepEqual(await db.memory.read(liaisonScope(removedRef)), memory)
  assert.match(await recallVoice(db, removedRef), /非公開の字幕/)
  assert.match((await liveKnowledge(db, inquiry))!.messages.join(''), /納品照合.*梱包待ち/)
  assert.deepEqual(await move(), restored)
  await assert.rejects(apply(db, restore, 'again', restored.seq, false), Invalid)
})

test('通話中に他業務を尋ねると、出典つきの引用を音声イベントの上限内に分けて返す', async (t) => {
  const { db, snapshot } = await fixture(t)
  const reply = await liveKnowledge(db, inquiry)
  assert.ok(reply)
  assert.equal(reply.seq, snapshot.seq)
  assert.match(reply.messages[0], /"委託業務":2/)
  assert.match(reply.messages[0], /"本部在籍":7/)
  assert.match(reply.messages[0], /"経営ボード在籍":5/)
  const quotes = reply.messages.filter((line) => line.startsWith('台帳' + snapshot.seq + ' 引用'))
  assert.ok(quotes.length > 1 && quotes.length <= 4)
  assert.match(quotes[0], /納品照合.*成果物.*梱包待ちで遅延/)
  assert.doesNotMatch(reply.messages.join(''), /非公開|�/)
  for (const message of reply.messages) {
    const event = thinkingEvent(message)
    assert.ok(event && Buffer.byteLength(event) <= 450)
    assert.equal(JSON.parse(event).content, message)
  }
  const next = await db.change('finish', snapshot.seq, (state) => ({
    event: { action: 'run', target: 'delivery', label: '担当を回収', actor: 'VIVANT' },
    state: { ...state!, active: undefined },
  }))
  const refreshed = await liveKnowledge(db, { ...ref, query: '今何人動いている？' })
  assert.equal(refreshed?.seq, next.seq)
  assert.match(refreshed.messages[0], /"稼働中のAI社員":0/)
  assert.doesNotMatch(refreshed.messages.join(''), /梱包待ち|非公開/)
})

test('未許可の接続先、存在しない業務、記憶の消去前の通話には組織情報を返さない', async (t) => {
  const { db, snapshot, configure } = await fixture(t)
  configure()
  assert.equal(knowledgeFor(snapshot, inquiry, 'text'), undefined)
  assert.equal(await callKnowledge(db, ref), undefined)
  assert.equal(await liveKnowledge(db, inquiry), undefined)
  configure({ text: grant.text })
  assert.ok(knowledgeFor(snapshot, inquiry, 'text'))
  assert.equal(knowledgeFor(snapshot, inquiry, 'voice'), undefined)
  assert.equal(await liveKnowledge(db, inquiry), undefined)
  configure(grant)
  for (const invalid of [
    { ...inquiry, model: 'other' },
    { ...inquiry, target: 'missing' },
  ]) {
    assert.equal(knowledgeFor(snapshot, invalid, 'text'), undefined)
    assert.equal(await callKnowledge(db, invalid), undefined)
    assert.equal(await liveKnowledge(db, invalid), undefined)
  }
  await db.memory.clear(liaisonScope(ref), ref.epoch)
  assert.equal(await liveKnowledge(db, inquiry), undefined)
  assert.ok(await liveKnowledge(db, { ...inquiry, epoch: ref.epoch + 1 }))
})

test('通話中の工程と担当は全体相談の最新版だけ。設計案の取り消しや権限・世代の変更に追従する', async (t) => {
  const { db, configure, snapshot } = await fixture(t)
  const general = { model: ref.model, epoch: 0, query: '' }
  const scope = liaisonScope(general)
  await db.memory.append(scope, 0, [
    { session: 'new', index: 0, source: 'voice', role: 'user', text: '業務を引き継ぎたい' },
  ])
  const through = (await db.memory.read(scope)).entries.at(-1)!.id
  const draft = {
    brief: '引き継ぎ',
    outcome: '非公開の内容',
    timing: '',
    sources: [],
    rules: [],
    open: [],
    next: '',
    process: [],
  }
  const start = { revision: through, stage: 'process' as const, designers: [] }
  const cursor = { through, draft, design: start }
  assert.ok(await db.memory.saveHandoff(scope, 0, { through: through - 1 }, cursor))
  const current = () => liveKnowledge(db, general)
  assert.match((await current())!.design!.join(''), /業務デザイナーが工程を設計中/)
  const step = {
    name: '内容を整理',
    instruction: '非公開の命令',
    output: '非公開の成果物',
    independent: false,
  }
  const pending = {
    ...start,
    stage: 'team' as const,
    process: {
      steps: [
        step,
        { ...step, name: '原文と照合' },
        { ...step, name: '「製品」🔎"'.repeat(8) },
        { ...step, name: 'secret.example.com' },
      ],
      connections: [{ route: 'manual' as const, name: '非公開の入力', scope: '全文' }],
      review: '非公開の承認条件',
      questions: [],
    },
  }
  assert.ok(await db.memory.saveDesign(scope, 0, 'process', pending))
  const process = (await current())!.design!.join('')
  assert.match(process, /組織デザイナーが担当を検討中/)
  assert.match(process, /事実照合は必要。独立レビューは必須/)
  assert.match(process, /業務ツールへの接続不要/)
  assert.match(process, /工程1「内容を整理」/)
  assert.doesNotMatch(process, /非公開|secret|担当「/)
  const ready = {
    ...pending,
    stage: 'ready' as const,
    team: {
      roles: ['確認係', '整理係', '要点を検証'.repeat(10)].map((role, index) => ({
        role,
        name: ['AIカイ', 'AIミナト', 'AIハル'][index],
        mission: '非公開の役割',
      })),
      assignment: [1, 0, 2, 0],
    },
  }
  assert.ok(await db.memory.saveDesign(scope, 0, 'team', ready))
  const result = await current()
  assert.equal(result?.seq, snapshot.seq)
  assert.ok(result?.design && result.design.length > 1)
  const lines = result.design.join('')
  assert.match(lines, /提案中.*未承認・未稼働/)
  assert.match(lines, /工程1「内容を整理」担当「整理係」AIミナト/)
  assert.match(lines, /工程2「原文と照合」担当「確認係」/)
  assert.doesNotMatch(lines, /非公開|secret|�/)
  for (const text of result.design) {
    const event = thinkingEvent(text)
    assert.ok(event && Buffer.byteLength(event) <= 450)
    assert.equal(JSON.parse(event).type, 'session.thinking.append')
  }
  assert.equal((await liveKnowledge(db, inquiry))!.design, undefined)
  configure({ text: grant.text })
  assert.equal(await current(), undefined)
  configure(grant)
  await db.memory.append(scope, 0, [
    { session: 'new', index: 1, source: 'voice', role: 'user', text: 'この案を取り消して' },
  ])
  const end = (await db.memory.read(scope)).entries.at(-1)!.id
  assert.ok(await db.memory.saveHandoff(scope, 0, cursor, { through: end, boundary: end }))
  assert.deepEqual((await current())!.design, [])
  await db.memory.clear(scope, 0)
  assert.equal(await current(), undefined)
})

test('会話のIDと業務のIDを分け、登録前後の音声とテキストで同じ台帳に接続する', async (t) => {
  const { snapshot } = await fixture(t)
  snapshot.state.threads = [
    { id: 't-one', discussion: [] },
    { id: 't-two', discussion: [], jobId: ref.target },
  ]
  for (const channel of ['text', 'voice'] as const) {
    const open = knowledgeFor(snapshot, { ...inquiry, target: 't-one' }, channel)
    assert.ok(open)
    assert.equal(open.相談中の業務, undefined)
    const linked = knowledgeFor(snapshot, { ...inquiry, target: 't-two' }, channel)
    assert.equal(linked?.相談中の業務, '棚卸')
    assert.doesNotMatch(JSON.stringify(linked), /非公開の相談/)
    assert.equal(knowledgeFor(snapshot, inquiry, channel), undefined)
  }
})

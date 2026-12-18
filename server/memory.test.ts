import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Conflict, openLedger } from './ledger.ts'
import {
  createSummarizer,
  handleMemory,
  InvalidMemory,
  liaisonScope,
  memoryScope,
  recallVoice,
} from './memory.ts'
import { apply, initial, Invalid } from './platform.ts'
import type { Command, Session } from './schema.ts'

const ref = { model: 'writer', epoch: 0 }
const chat = { action: 'chat', model: ref.model, memoryEpoch: 0, text: '月末の集計を相談します' } as const
const fragment = (index: number, text: string, role = 'user') => ({ index, role, text })
const voice = () => ({
  action: 'append',
  ...ref,
  session: crypto.randomUUID(),
  entries: [fragment(0, '締切は金曜です')],
})

async function fixture(t: TestContext, replies: (string | Promise<string>)[]) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  const summaries = createSummarizer(db.memory)
  t.after(async () => {
    summaries.close()
    await db.close()
  })
  t.mock.property(process, 'env', {
    VIVANT_ENDPOINTS: JSON.stringify(
      ['writer', 'other'].map((id) => ({
        id,
        name: id,
        protocol: 'LLM',
        model: 'test',
        url: `https://${id}.invalid/chat`,
      })),
    ),
  })
  const inputs: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    inputs.push(JSON.parse(String(init.body)).messages[1].content)
    const content = await replies.shift()
    return content
      ? Response.json({ choices: [{ message: { role: 'assistant', content } }] })
      : Response.error()
  })
  await db.change('init', 0, initial)
  async function send(cmd: Command, consent = false) {
    return apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, consent)
  }
  const memory = (body: unknown, consent = false) => handleMemory(db, summaries, body, consent)
  const view = async () => {
    const page = await memory({ action: 'read', model: ref.model })
    assert.ok('entries' in page)
    return page
  }
  return { db, inputs, send, memory, view }
}

test('テキスト相談を音声に渡し、その後の字幕を話者別にまとめて次のテキスト相談に渡す', async (t) => {
  const { db, send, memory, inputs, view } = await fixture(t, ['締切はいつですか', '承知しました'])
  await send(chat, true)
  const context = await recallVoice(db, ref)
  assert.match(context, /月末の集計/)
  assert.match(context, /締切はいつですか/)
  const batch = {
    ...voice(),
    entries: [fragment(0, '締切は'), fragment(1, '金曜です'), fragment(2, '何時ですか', 'assistant')],
  }
  await memory(batch, true)
  await memory(batch, true)
  assert.equal((await view()).entries.length, 5)
  await send({ ...chat, text: '午後です' }, true)
  const input = JSON.parse(inputs[1])
  assert.deepEqual(input.会話, [])
  assert.deepEqual(input.記憶.直近の発言, [
    { role: 'user', source: 'text', text: chat.text },
    { role: 'assistant', source: 'text', text: '締切はいつですか' },
    { role: 'user', source: 'voice', text: '締切は金曜です' },
    { role: 'assistant', source: 'voice', text: '何時ですか' },
  ])
  assert.equal((await view()).entries.length, 7)
})

test('非同期の要約が壊れても前のメモと最新の発言を残し、未処理分だけ再試行する', async (t) => {
  const memo = { facts: ['週末締切'], open: ['時刻'], next: '何時ですか' }
  let answer!: (content: string) => void
  const pending = new Promise<string>((resolve) => {
    answer = resolve
  })
  const { db, memory, view, inputs } = await fixture(t, [
    pending,
    JSON.stringify({ ...memo, facts: '不正' }),
    JSON.stringify({ ...memo, next: '完了' }),
  ])
  const batch = voice()
  await memory({ ...batch, final: true }, true)
  await t.waitFor(() => assert.equal(inputs.length, 1))
  assert.equal((await view()).status, 'summarizing')
  answer(JSON.stringify(memo))
  await t.waitFor(async () => assert.equal((await view()).status, 'idle'))
  const first = await view()
  assert.deepEqual(first.summary, { ...memo, through: first.entries[0].id })
  await memory({ ...batch, entries: [fragment(1, '15時です')], final: true }, true)
  await t.waitFor(async () => assert.equal((await view()).status, 'failed'))
  assert.deepEqual((await view()).summary, first.summary)
  const fallback = await recallVoice(db, ref)
  assert.match(fallback, /週末締切/)
  assert.match(fallback, /15時です/)
  await memory({ ...ref, action: 'summarize' }, true)
  await t.waitFor(async () => assert.equal((await view()).status, 'idle'))
  assert.equal(inputs.length, 3)
  assert.deepEqual(JSON.parse(inputs[2]).発言, [{ role: 'user', source: 'voice', text: '15時です' }])
  const retried = await view()
  assert.equal(retried.summary?.through, retried.entries[1].id)
  assert.equal(retried.summary?.next, '完了')
  assert.equal((await db.read())?.seq, 1)
})

test('消去は該当モデルと業務に限定し、旧形式の会話も消去して遅延した音声・テキストを拒否する', async (t) => {
  const { db, send, memory, view, inputs } = await fixture(t, [
    '旧回答',
    '新回答',
    '別モデル用',
    '案件限定',
  ])
  await send({ ...chat, memoryEpoch: undefined, text: '旧相談' }, true)
  await send(chat, true)
  await send({ ...chat, model: 'other', text: '別件' }, true)
  const target = (await send({ action: 'commission', text: '案件A' })).state.assignments[0].id
  const saved = await send({ ...chat, target, text: '個別相談' }, true)
  assert.deepEqual(saved.state.assignments[0].discussion, [])
  assert.deepEqual(saved.state.chat, [{ model: ref.model, question: '旧相談', answer: '旧回答' }])
  await assert.rejects(send({ ...chat, target: ' ' + target }, true), Invalid)
  await assert.rejects(
    send({ action: 'forget', model: ref.model, target: target + ' ', memoryEpoch: 0 }),
    Invalid,
  )
  assert.notEqual(liaisonScope(ref), memoryScope('planner', ref))
  assert.match(await recallVoice(db, ref), /旧相談/)
  assert.doesNotMatch(await recallVoice(db, ref), /別件|個別相談/)
  const cleared = await send({ action: 'forget', model: ref.model, memoryEpoch: 0 })
  assert.deepEqual(cleared.state.chat, [])
  assert.deepEqual(await view(), { epoch: 1, entries: [], hasMore: false, status: 'idle' })
  await assert.rejects(recallVoice(db, ref), Conflict)
  await assert.rejects(memory(voice(), true), Conflict)
  await assert.rejects(memory({ ...ref, action: 'summarize' }, true), Conflict)
  await assert.rejects(send(chat, true), Conflict)
  assert.equal(inputs.length, 4)
  assert.doesNotMatch(await recallVoice(db, { ...ref, epoch: 1 }), /旧相談|月末の集計/)
  assert.match(await recallVoice(db, { ...ref, model: 'other' }), /別モデル用/)
  assert.match(await recallVoice(db, { ...ref, target }), /案件限定/)
})

test('送信には明示的な確認が必要で、承諾後は音声相談だけからも要件を下書きできる', async (t) => {
  const { memory, send, view, inputs } = await fixture(t, [
    JSON.stringify({ brief: '集計', outcome: '一覧', rules: '金曜まで', sources: [] }),
  ])
  const batch = voice()
  await assert.rejects(memory(batch), InvalidMemory)
  await assert.rejects(memory({ ...ref, action: 'summarize' }), InvalidMemory)
  await assert.rejects(memory({ ...batch, target: 'unknown' }, true), InvalidMemory)
  await assert.rejects(memory({ ...batch, model: 'unknown' }, true), InvalidMemory)
  await assert.rejects(memory({ ...batch, entries: [fragment(0, '指示', 'system')] }, true), InvalidMemory)
  await assert.rejects(send(chat), Invalid)
  assert.equal((await view()).entries.length, 0)
  await memory(batch, true)
  const intake = { action: 'intake', model: ref.model, memoryEpoch: 0 } as const
  await assert.rejects(send(intake), Invalid)
  assert.equal(inputs.length, 0)
  const result = await send(intake, true)
  assert.match(inputs[0], /締切は金曜です/)
  assert.equal(result.state.assignments[0].rules, '金曜まで')
  assert.equal(result.state.assignments[0].approved, false)
})

test('要約を作成中の字幕は次回分にまとめ、通話終了時に繰り上げて処理する', async (t) => {
  let answer!: (value: string) => void
  const first = new Promise<string>((resolve) => {
    answer = resolve
  })
  const result = JSON.stringify({ facts: ['合意事項'], open: [], next: '' })
  const { memory, view, inputs } = await fixture(t, [first, result])
  const batch = voice()
  await memory({ ...batch, final: true }, true)
  await t.waitFor(() => assert.equal(inputs.length, 1))
  await memory({ ...batch, entries: [fragment(1, '二つ目の確認です')] }, true)
  answer(result)
  await t.waitFor(async () => assert.ok((await view()).summary))
  assert.equal(inputs.length, 1)
  await memory({ ...batch, entries: [], final: true }, true)
  await t.waitFor(async () => assert.equal((await view()).status, 'idle'))
  assert.equal(inputs.length, 2)
  assert.equal(JSON.parse(inputs[1]).発言[0].text, '二つ目の確認です')
})

test('独立したスレッドの通話字幕とテキストは混ざらず、改名・アーカイブ・復元で同じ履歴に戻る', async (t) => {
  const { db, send, memory, inputs } = await fixture(t, ['回答A', '回答B', '続き'])
  const target = (await send({ action: 'newThread' })).events[0].target
  const second = (await send({ action: 'newThread' })).events[0].target
  const key = { ...ref, target }
  await memory({ ...voice(), target }, true)
  const descriptor = await db.memory.threadActivity()
  assert.equal(descriptor[target].model, ref.model)
  assert.equal(descriptor[target].firstText, undefined)
  assert.doesNotMatch(JSON.stringify(descriptor), /締切|金曜/)
  await send({ ...chat, target, text: '一つ目の相談' }, true)
  await send({ ...chat, target: second, text: '二つ目の相談' }, true)
  assert.match(inputs[0], /締切は金曜/)
  assert.doesNotMatch(inputs[1], /締切は金曜|一つ目の相談|回答A/)
  assert.doesNotMatch(await recallVoice(db, key), /二つ目|回答B/)
  assert.doesNotMatch(await recallVoice(db, ref), /締切|相談A|二つ目/)
  const rename = await send({ action: 'renameThread', target, title: '週報' })
  assert.equal(rename.state.assignments.length, 0)
  assert.equal(rename.state.chat.length, 0)
  assert.ok(rename.state.threads?.every((t) => !t.discussion?.length))
  assert.doesNotMatch(JSON.stringify(rename.state), /一つ目の相談|二つ目の相談|回答A|回答B/)
  assert.equal(rename.state.threads?.find((t) => t.id === target)?.title, '週報')
  await send({ action: 'archiveThread', target, archived: true })
  await assert.rejects(send({ ...chat, target }, true), Invalid)
  await assert.rejects(memory({ ...voice(), target }, true), InvalidMemory)
  await assert.rejects(recallVoice(db, key), InvalidMemory)
  await send({ action: 'archiveThread', target, archived: false })
  await send({ ...chat, target, text: '続きです' }, true)
  assert.match(inputs[2], /一つ目の相談/)
  assert.equal((await db.memory.threadActivity())[target].firstText, '一つ目の相談')
  await send({ action: 'forget', model: ref.model, target, memoryEpoch: 0 })
  assert.equal((await db.memory.threadActivity())[target], undefined)
  assert.match(await recallVoice(db, { ...ref, target: second }), /二つ目の相談/)
  await assert.rejects(memory({ ...voice(), target }, true), Conflict)
  await assert.rejects(send({ action: 'renameThread', target: 'general', title: '別名' }), Invalid)
  await assert.rejects(send({ action: 'renameThread', target, title: '  ' }), Invalid)
})

test('会話名の候補はモデルを変えても最初のテキスト40文字。音声や回答は含めず、消去後に再計算する', async (t) => {
  const { db, send, memory } = await fixture(t, ['最初の回答', '別の回答'])
  const target = (await send({ action: 'newThread' })).events[0].target
  await memory({ ...voice(), target }, true)
  const opening = '確認\n　したいこと　' + '🐦'.repeat(40) + '末尾の詳細'
  await send({ ...chat, target, text: opening }, true)
  await send({ ...chat, target, model: 'other', text: '別モデルの相談' }, true)
  const activity = (await db.memory.threadActivity())[target]
  assert.equal(activity.model, 'other')
  assert.equal(
    activity.firstText,
    Array.from('確認 したいこと ' + '🐦'.repeat(40))
      .slice(0, 40)
      .join(''),
  )
  assert.doesNotMatch(JSON.stringify(activity), /末尾|金曜|回答|別モデルの相談/)
  await send({ action: 'forget', model: ref.model, target, memoryEpoch: 0 })
  assert.equal((await db.memory.threadActivity())[target].firstText, '別モデルの相談')
})

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Conflict, openLedger } from './ledger.ts'
import type { MemoryEntry } from './memoryTypes.ts'

const scope = "連絡官/案件'1/model"
const other = '連絡官/案件2/model'
const event = { action: 'chat', target: '連絡官', label: '相談', actor: '本人' }
const pair: MemoryEntry[] = [
  { source: 'text', session: 'a', index: 0, role: 'user', text: '依頼です' },
  { source: 'text', session: 'a', index: 1, role: 'assistant', text: '確認します' },
]
const voice: MemoryEntry = { ...pair[0], session: 'b', source: 'voice', text: '続きです' }
const summary = (through: number) => ({ facts: ['依頼'], open: ['日付'], next: '確認', through })

test('台帳と会話を再開し、別の案件を混ぜずに両方向のページを取得する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-memory-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = await openLedger<number>({ dir })
  try {
    assert.deepEqual(await first.memory.read(scope), { epoch: 0, entries: [], hasMore: false })
    await first.change('a', 0, () => ({ state: 1, event, memory: { scope, epoch: 0, entry: pair } }))
    await first.memory.append(other, 0, pair)
    await first.memory.append(scope, 0, [voice])
    const all = await first.memory.read(scope)
    const [a, b, c] = all.entries
    assert.ok(a.id < b.id && b.id < c.id)
    for (const entry of all.entries) assert.equal(new Date(entry.at).toISOString(), entry.at)
    assert.deepEqual(
      all.entries.map(({ id, at, ...e }) => e),
      [...pair, voice],
    )
    assert.equal(await first.memory.saveSummary(scope, 0, 0, summary(b.id)), true)
  } finally {
    await first.close()
  }
  const db = await openLedger<number>({ dir })
  try {
    const { memory } = db
    const recent = await memory.read(scope, 2)
    const [b, c] = recent.entries
    assert.equal(recent.hasMore, true)
    assert.deepEqual(recent.summary, summary(b.id))
    const earlier = await memory.read(scope, 2, b.id)
    assert.equal(earlier.hasMore, false)
    assert.deepEqual(
      earlier.entries.map((e) => e.text),
      [pair[0].text],
    )
    assert.deepEqual(await memory.after(scope, 0, 0, 2), [...earlier.entries, b])
    assert.deepEqual(await memory.after(scope, 0, b.id, 2), [c])
    assert.equal((await memory.read(other)).summary, undefined)
    assert.equal((await db.read())?.seq, 1)
    assert.equal(await memory.clear(scope, 0), 1)
    assert.equal((await memory.read(other)).entries.length, 2)
    assert.equal((await db.read())?.seq, 1)
  } finally {
    await db.close()
  }
})

test('同一発言の同時再送は一度だけ保存し、異なる内容への置換はバッチ全体を取り消す', async (t) => {
  const db = await openLedger({ dir: 'memory://' })
  t.after(db.close)
  const { memory } = db
  await Promise.all([memory.append(scope, 0, pair), memory.append(scope, 0, pair)])
  const saved = await memory.read(scope)
  assert.equal(saved.entries.length, 2)
  await assert.rejects(memory.append(scope, 0, [voice, { ...pair[1], text: '別の内容' }]), Conflict)
  await assert.rejects(memory.append(scope, 0, [{ ...pair[1], advice: '後から変更' }]), Conflict)
  await assert.rejects(memory.append(scope, 0, [{ ...pair[1], source: 'voice' }]), Conflict)
  await assert.rejects(memory.append(scope, 0, [{ ...pair[1], role: 'user' }]), Conflict)
  assert.deepEqual(await memory.read(scope), saved)
  const race = await Promise.allSettled(
    ['甲', '乙'].map((text) => memory.append(scope, 0, [{ ...voice, text }])),
  )
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(race.some((r) => r.status === 'rejected' && r.reason instanceof Conflict))
  assert.equal((await memory.read(scope)).entries.length, 3)
  assert.equal(await db.read(), null)
})

test('要約は同世代で前の位置が一致する場合だけ進め、消去後の遅延書き込みを拒否する', async (t) => {
  const db = await openLedger({ dir: 'memory://' })
  t.after(db.close)
  const { memory } = db
  await memory.append(scope, 0, pair)
  const [a, b] = (await memory.read(scope)).entries
  const race = await Promise.all(
    ['甲', '乙'].map((next) => memory.saveSummary(scope, 0, 0, { ...summary(a.id), next })),
  )
  assert.equal(race.filter(Boolean).length, 1)
  assert.equal(await memory.saveSummary(scope, 0, 0, summary(b.id)), false)
  assert.equal(await memory.saveSummary(scope, 0, a.id, summary(a.id)), false)
  assert.equal(await memory.saveSummary(scope, 0, a.id, summary(b.id + 1)), false)
  assert.equal(await memory.saveSummary(scope, 0, a.id, summary(b.id)), true)
  const clears = await Promise.allSettled([memory.clear(scope, 0), memory.clear(scope, 0)])
  assert.equal(clears.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(clears.some((r) => r.status === 'rejected' && r.reason instanceof Conflict))
  await assert.rejects(memory.append(scope, 0, [voice]), Conflict)
  await assert.rejects(memory.saveSummary(scope, 0, 0, summary(a.id)), Conflict)
  await assert.rejects(memory.after(scope, 0, 0, 1), Conflict)
  assert.deepEqual(await memory.read(scope), { epoch: 1, entries: [], hasMore: false })
  await memory.append(scope, 1, pair)
  assert.ok((await memory.read(scope)).entries[0].id > b.id)
  assert.equal(await memory.clear(other, 0), 1)
  await assert.rejects(memory.append(other, 0, [voice]), Conflict)
})

test('会話の保存・消去を台帳と同時に確定し、失敗や再送で片方だけ変更しない', async (t) => {
  const db = await openLedger<number>({ dir: 'memory://' })
  t.after(db.close)
  const write = { state: 1, event, memory: { scope, epoch: 0, entry: pair } }
  const clear = { state: 2, event, clearMemory: { scope, epoch: 0 } }
  const broken = { ...event, actor: null! }
  await assert.rejects(
    db.change('a', 0, () => ({ ...write, event: broken })),
    { code: '23502' },
  )
  assert.equal((await db.memory.read(scope)).entries.length, 0)
  const saved = await db.change('a', 0, () => write)
  assert.equal(saved.seq, 1)
  assert.equal('memory' in saved, false)
  await assert.rejects(
    db.change('b', 1, () => ({ ...clear, event: broken })),
    { code: '23502' },
  )
  await assert.rejects(
    db.change('b', 1, () => ({ ...write, ...clear })),
    Conflict,
  )
  assert.equal((await db.memory.read(scope)).entries.length, 2)
  assert.deepEqual(await db.read(), saved)
  const cleared = await db.change('b', 1, () => clear)
  assert.equal(cleared.seq, 2)
  assert.deepEqual(await db.change('b', 1, () => clear), cleared)
  assert.deepEqual(await db.change('a', 0, () => write), cleared)
  await assert.rejects(
    db.change('c', 2, () => write),
    Conflict,
  )
  assert.deepEqual(await db.memory.read(scope), { epoch: 1, entries: [], hasMore: false })
  assert.deepEqual(await db.read(), cleared)
})

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Conflict, openLedger } from './ledger.ts'

type State = { count: number }
const event = { action: 'approve', target: '原稿', label: '承認しました', actor: '本人' }
const increment = (previous: State | null) => ({
  state: { count: (previous?.count ?? 0) + 1 },
  event,
})
const unexpected = (): never => assert.fail('更新処理が再実行されました')

test('再起動後も状態、履歴、確定済みのリクエストを復元する', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-ledger-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const before = await openLedger<State>({ dir })
  const saved = await before.change('初回', 0, increment).finally(before.close)
  const after = await openLedger<State>({ dir })
  try {
    assert.deepEqual(await after.read(), saved)
    assert.deepEqual(await after.change('初回', 0, unexpected), saved)
    assert.equal((await after.change('次回', 1, increment)).state.count, 2)
  } finally {
    await after.close()
  }
})

test('異なる台帳や呼び出し元による変更が他の状態に影響しない', async (t) => {
  const a = await openLedger<State>({ dir: 'memory://' })
  t.after(a.close)
  const b = await openLedger<State>({ dir: 'memory://' })
  t.after(b.close)
  const saved = await a.change('同じID', 0, increment)
  saved.state.count = 9
  saved.events[0].label = '変更'
  const reread = await a.read()
  assert.equal(reread?.state.count, 1)
  assert.equal(reread?.events[0].label, event.label)
  assert.equal(await b.read(), null)
  assert.equal((await b.change('同じID', 0, increment)).seq, 1)
})

test('同時に届いた異なる操作の片方を競合とし、同じ操作の再送は一度だけ実行する', async (t) => {
  const db = await openLedger<State>({ dir: 'memory://' })
  t.after(db.close)
  let calls = 0
  const count = (previous: State | null) => {
    calls++
    return increment(previous)
  }
  const race = await Promise.allSettled(['A', 'B'].map((id) => db.change(id, 0, count)))
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.ok(race.some((r) => r.status === 'rejected' && r.reason instanceof Conflict))
  assert.equal(calls, 1)

  const [first, replay] = await Promise.all([db.change('C', 1, count), db.change('C', 1, count)])
  assert.deepEqual(first, replay)
  assert.equal(calls, 2)
  assert.equal(first.state.count, 2)
  assert.deepEqual(
    first.events.map((e) => e.seq),
    [2, 1],
  )
  assert.deepEqual(await db.read(), first)
})

test('処理や履歴の書き込みが失敗しても連番と状態を進めずに再試行できる', async (t) => {
  const db = await openLedger<State>({ dir: 'memory://' })
  t.after(db.close)
  const saved = await db.change('A', 0, increment)
  await assert.rejects(
    db.change('B', 1, () => {
      throw new Error('権限なし')
    }),
    /権限なし/,
  )
  await assert.rejects(
    db.change('B', 1, () => ({
      state: { count: 99 },
      event: { ...event, actor: null! }, // 履歴テーブルの NOT NULL 制約に違反させる。
    })),
    { code: '23502' },
  )
  assert.deepEqual(await db.read(), saved)
  assert.equal((await db.change('B', 1, increment)).state.count, 2)
})

test('新しい順に80件を返し、表示外の操作の再送でも最新の状態を返す', async (t) => {
  const db = await openLedger<State>({ dir: 'memory://' })
  t.after(db.close)
  for (let i = 0; i < 81; i++) await db.change(String(i), i, increment)
  const result = await db.change('0', 0, unexpected)
  assert.equal(result.seq, 81)
  assert.deepEqual(
    result.events.map((e) => e.seq),
    Array.from({ length: 80 }, (_, i) => 81 - i),
  )
  const { at, ...latest } = result.events[0]
  assert.equal(new Date(at).toISOString(), at)
  assert.deepEqual(latest, { seq: 81, ...event })
  assert.deepEqual(await db.read(), result)
  const day = new Date(Date.parse(at) + 9 * 3600000).toISOString().slice(0, 10)
  const earlier = await db.earlierOperations(result.events.at(-1)!.seq, '')
  assert.equal(earlier.length, 1)
  assert.equal(earlier[0].seq, 1)
  assert.deepEqual((await db.earlierOperations(82, day))[0], result.events[0])
  assert.deepEqual(await db.earlierOperations(82, '1900-01-01'), [])
})

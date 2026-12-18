import { PGlite } from '@electric-sql/pglite'
import assert from 'node:assert/strict'
import test from 'node:test'
import { openLedger, type Query } from './ledger.ts'
import { initial, change } from './platform.ts'
import { Conflict, initializeMemory, appendInTx } from './memoryStore.ts'
import { initializeThreads, restoreThreads } from './threadStore.ts'
import type { Session } from './schema.ts'
import { liaisonScope } from './memory.ts'

const entry = { source: 'voice', session: 'call', index: 0, role: 'user', text: '音声記録' } as const

test('旧スレッド・名前・業務リンク・消去世代・既存発言を再移行時も保ち、スナップショットから分離する', async (t) => {
  const db = new PGlite('memory://')
  t.after(() => db.close())
  const run: Query = (sql, args) => db.query(sql, args)
  const thread = {
    id: 't-legacy',
    title: '業務引継ぎ',
    createdAt: '2026-01-01T01:02:03.000Z',
    archived: false,
    jobId: 'j1',
    discussion: [{ model: 'before', question: '旧質問', answer: '旧回答' }],
  }
  const scope = liaisonScope({ target: thread.id, model: 'text1' })
  const state = { chat: [], assignments: [{ id: 'j1' }], threads: [thread] }
  await run('CREATE TABLE vivant_platform_snapshot (seq int,state jsonb)')
  await run('INSERT INTO vivant_platform_snapshot VALUES (17,$1::jsonb)', [JSON.stringify(state)])
  await initializeMemory(run)
  await run('INSERT INTO vivant_platform_memory(scope,epoch) VALUES($1,2)', [scope])
  await run(
    `INSERT INTO vivant_platform_messages(scope,source,session_id,position,role,body)
    VALUES ($1,'voice','call',0,'user',$2)`,
    [scope, entry.text],
  )
  for (let pass = 0; pass < 2; pass++) {
    await db.transaction((tx) => initializeThreads((sql, args) => tx.query(sql, args)))
    const {
      rows: [snapshot],
    } = await run<{ seq: number; state: Session }>('SELECT seq,state FROM vivant_platform_snapshot')
    assert.equal(snapshot.seq, 17)
    assert.equal(snapshot.state.threads, undefined)
    await restoreThreads(run, snapshot.state)
    assert.deepEqual(snapshot.state, state)
    assert.deepEqual(
      (
        await run(`SELECT thread_id,assignment_id,model_id,epoch,body FROM vivant_thread_streams
      JOIN vivant_threads USING(thread_id) JOIN vivant_platform_memory USING(scope)
      JOIN vivant_platform_messages USING(scope)`)
      ).rows,
      [{ thread_id: thread.id, assignment_id: 'j1', model_id: 'text1', epoch: 2, body: entry.text }],
    )
  }
  await assert.rejects(appendInTx(run, scope, 1, [entry]), Conflict)
  await assert.rejects(
    run("INSERT INTO vivant_threads(thread_id,assignment_id,trashed) VALUES ('wrong','j1',false)"),
    { code: '23505' },
  )
})

test('アーカイブとごみ箱の後に遅延した字幕を拒否し、復元後は同じ発言から継続する', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await db.change('init', 0, initial)
  const mutate = async (command: Parameters<typeof change>[1]) =>
    db.change(crypto.randomUUID(), (await db.read())!.seq, (prev) => change(prev!, command))
  const target = (await mutate({ action: 'commission', text: '照合' })).events[0].target
  const scope = liaisonScope({ target, model: 'm' })
  const append = (index: number) => db.memory.append(scope, 0, [{ ...entry, index }])
  await append(0)
  await mutate({ action: 'archiveThread', target, archived: true })
  await assert.rejects(append(1), Conflict)
  await mutate({ action: 'archiveThread', target, archived: false })
  await mutate({ action: 'trashJob', target })
  assert.equal((await db.memory.threadActivity())[target], undefined)
  await assert.rejects(append(2), Conflict)
  await mutate({ action: 'restoreJob', target })
  await append(3)
  assert.deepEqual(
    (await db.memory.read(scope)).entries.map((r) => r.index),
    [0, 3],
  )
  assert.equal((await db.memory.threadActivity())[target].model, 'm')
})

import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { openLedger } from './ledger.ts'
import { liaisonScope } from './memory.ts'
import { apply, initial, Invalid } from './platform.ts'
import type { Session } from './schema.ts'

// Hold each model call at the HTTP boundary so both completion orders are deterministic.
function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

for (const chatFirst of [true, false]) {
  const order = chatFirst ? '相談の回答が先' : '業務の完了が先'
  test('業務の実行中に連絡官に相談しても、工程・成果物・相談履歴が残る（' + order + '）', async (t) => {
    const model = 'writer'
    const endpoint = { id: model, name: '試験', protocol: 'LLM', model, url: 'https://test.invalid/chat' }
    t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([endpoint]) })
    const db = await openLedger<Session>({ dir: 'memory://' })
    const target = crypto.randomUUID()
    const employees = await db.directory.list()
    const start = await db.change('init', 0, () => {
      const record = initial()
      record.state.narrative = fixtureNarrative
      record.state.assignments.push(
        approvedFixture(
          {
            id: target,
            brief: '差分の報告',
            outcome: '一覧',
            sources: [{ route: 'manual', name: '台帳', scope: '当日分', operation: '', endpoint: '' }],
            rules: '例外は保留',
            steps: [
              { role: '照合担当', instruction: '照合する' },
              { role: '報告担当', instruction: '一覧を作る' },
            ],
            approved: false,
            model,
            discussion: [],
            results: [],
          },
          employees,
        ),
      )
      return record
    })
    const work = gate()
    const reply = gate()
    const working = gate()
    const replying = gate()
    const pending: Promise<unknown>[] = []
    t.after(async () => {
      work.release()
      reply.release()
      await Promise.allSettled(pending)
      await db.close()
    })
    const outputs = ['照合済み', '報告書']
    const answer = '例外が保留になっているか確認しましょう。'
    const fetch = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body)).messages[1].content
      const payload = JSON.parse(input)
      const chat = !!payload.相談
      if (chat) {
        replying.release()
        await reply.wait
      } else {
        working.release()
        await work.wait
      }
      const content = payload.品質確認
        ? JSON.stringify({ status: 'pass', reason: '原資料と一致' })
        : chat
          ? answer
          : outputs.shift()
      return Response.json({ choices: [{ message: { role: 'assistant', content } }] })
    })

    const run = { action: 'run', target, text: '入力' } as const
    const runId = crypto.randomUUID()
    const running = apply(db, run, runId, start.seq, true)
    pending.push(running)
    await Promise.race([working.wait, running])
    const current = (await db.read())!
    const active = current.state.active
    assert.equal(active?.id, runId)
    assert.equal(active.role, '照合担当')
    assert.ok(active.agent)

    const chat = { action: 'chat', model, memoryEpoch: 0, text: '報告書の確認のコツは？' } as const
    const chatId = crypto.randomUUID()
    const chatting = apply(db, chat, chatId, current.seq, true)
    pending.push(chatting)
    await Promise.race([replying.wait, chatting])
    assert.equal(fetch.mock.callCount(), 2)
    const during = (await db.read())!
    assert.deepEqual(during.state.active, active)
    await assert.rejects(apply(db, chat, chatId, current.seq, true), Invalid)
    await assert.rejects(
      apply(db, { action: 'reopen', target }, crypto.randomUUID(), during.seq, false),
      Invalid,
    )
    if (chatFirst) {
      reply.release()
      assert.deepEqual((await chatting).state.active, active)
      work.release()
    } else {
      work.release()
      assert.equal((await running).state.active, undefined)
      reply.release()
    }
    await Promise.all(pending)
    const done = (await db.read())!
    assert.equal(done.state.active, undefined)
    assert.deepEqual(done.state.chat, [])
    const { entries } = await db.memory.read(liaisonScope(chat))
    assert.deepEqual(
      entries.map((e) => [e.role, e.text]),
      [
        ['user', chat.text],
        ['assistant', answer],
      ],
    )
    const results = done.state.assignments[0].results
    assert.equal(results.length, 1)
    assert.equal(results[0].steps[0].id, active.agent)
    assert.deepEqual(
      results[0].steps.map((step) => step.output),
      ['照合済み', '報告書'],
    )
    assert.deepEqual(await apply(db, chat, chatId, current.seq, true), done)
    assert.deepEqual(await apply(db, run, runId, start.seq, true), done)
    assert.equal(results[0].quality?.length, 2)
    assert.equal(fetch.mock.callCount(), 5)
  })
}

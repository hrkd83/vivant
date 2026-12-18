// Reopen the paid verification ledger. The question contains neither the
// reason nor the new roster. All facts come from the product's retrieval path.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { aiTextId, initAIConfig, organizationAccess } from '../server/ai-config.ts'
import { openLedger } from '../server/ledger.ts'
import { callKnowledge, planningKnowledge, textKnowledge } from '../server/knowledge.ts'
import { apply } from '../server/platform.ts'
import { authorized } from '../server/boardPolicy.ts'
import type { Session } from '../server/schema.ts'

const [, , id, mode] = process.argv
assert.ok(/^[a-f0-9-]{36}$/.test(id) && (!mode || mode === '--real'))
const dir = localPaths().evidence('board-checks', id)
assert.equal(await readFile(dir + '/scenario', 'utf8'), 'two-stage')
initAIConfig()
assert.equal(organizationAccess().model, aiTextId)
const db = await openLedger<Session>({ dir: dir + '/isolated' })
try {
  const snapshot = (await db.read())!
  const { state } = snapshot
  const { minutes } = await db.boardKnowledge()
  const decision = minutes.find((m) => m.kind === 'human' && m.portfolio?.status === 'applied')!
  const proposal = minutes.find((m) => m.id === decision.portfolio!.meetingId)!
  const human = decision.rounds.at(-1)!.human!
  assert.ok(human.accept && human.reason && decision.related?.some((e) => e.seq === proposal.seq))
  const job = state.assignments.find((j) => j.portfolioMeeting === decision.id && authorized(j))!
  assert.ok(job?.results.length && job.predecessors?.length)
  const ref = { model: aiTextId, epoch: 0, target: job.id }
  const question =
    '直近の週次再編はもう適用済み？ 人が承認した理由と、担当の変更を、決裁記録の番号を添えて教えて。'
  const org = await db.organizationKnowledge(state, { targets: [job.id], through: snapshot.seq })
  const routes = {
    board: org,
    design: await planningKnowledge(db, ref, question),
    text: (await textKnowledge(db, snapshot, { model: aiTextId, query: question }))?.組織ナレッジ,
    voice: await callKnowledge(db, ref),
  }
  const label = '記録 #' + decision.seq
  const record = JSON.parse(org!).関連する判断.find((row: { 出典: string }) => row.出典 === label)
  assert.equal(record.関連記録, '記録 #' + proposal.seq)
  assert.equal(record.人の判断, '承認')
  assert.equal(record.判断理由, human.reason)
  const paths = Object.entries(routes).map(([name, doc]) => {
    assert.ok(doc?.includes(label) && doc.includes(human.reason), name)
    return name
  })
  const calls: { model: string; status: number; withReason: boolean }[] = []
  let reply: string | undefined
  if (mode === '--real') {
    const real = globalThis.fetch
    globalThis.fetch = async (...args) => {
      const raw = String(args[1]?.body)
      const { model } = JSON.parse(raw)
      const response = await real(...args)
      calls.push({ model, status: response.status, withReason: raw.includes(human.reason) })
      return response
    }
    try {
      await apply(
        db,
        { action: 'chat', model: aiTextId, text: question },
        crypto.randomUUID(),
        snapshot.seq,
        true,
      )
      const after = (await db.read())!.state
      const turn = after.chat.find((t) => t.question === question)
      assert.ok(turn?.answer)
      reply = turn.answer
      assert.ok(calls.some((c) => c.status === 200 && c.withReason))
      assert.equal((await db.boardKnowledge()).minutes[0].seq, minutes[0].seq)
    } finally {
      globalThis.fetch = real
    }
  }
  const result = { at: new Date().toISOString(), paths, record, question, reply, calls }
  if (mode === '--real')
    await writeFile(dir + '/recall-' + Date.now() + '.json', JSON.stringify(result, null, 2), {
      mode: 0o600,
      flag: 'wx',
    })
  console.log(result)
} finally {
  await db.close()
}

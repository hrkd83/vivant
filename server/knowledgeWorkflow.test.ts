import assert from 'node:assert/strict'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { askLiaison } from './consultation.ts'
import { textKnowledge } from './knowledge.ts'
import { approvedKnowledgeDocument } from './knowledgeIndex.ts'
import { knowledgeService } from './knowledgeSettings.ts'
import { openLedger } from './ledger.ts'
import { createLiveAdvice } from './liveAdvice.ts'
import { RuntimeShutdown } from './operations.ts'
import { apply, initial, Invalid } from './platform.ts'
import { routeHash, setBindings } from './pluginBindings.ts'
import { nextDue } from './recurring.ts'
import { workKnowledgeDocuments } from './workKnowledge.ts'
import type { ModelRoute, Session } from './schema.ts'

const source = { id: 'daily', name: '返品一覧', protocol: 'API', url: 'https://data.example.org/report' }
const model = {
  id: 'summary',
  name: '報告用',
  protocol: 'LLM',
  url: 'https://model.invalid/chat',
  model: 'test',
}
const plan = { frequency: 'daily', time: '09:00', timeZone: 'Asia/Tokyo' } as const
const target = 'returns'
const command = { action: 'run', target, text: '' } as const

// Use the actual ledger, MAF processes, reservation, checkpoint and review code.
// Only the network transports are simulated.
async function fixture(t: TestContext) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const connection: ModelRoute = {
    endpoint: 'https://sample.search.windows.net',
    deployment: knowledgeService,
    auth: 'key',
    keyEnv: 'VIVANT_MODEL_KEY_TEST',
    serviceOptions: { knowledgeBase: 'decisions' },
  }
  const binding = routeHash(knowledgeService, connection)
  const grant = { id: knowledgeService, enabled: true, binding, connection }
  const settings = {
    mode: 'required',
    binding,
    source: 'decisions-source',
    index: 'decisions-index',
    organization: 'company',
    scopes: [target],
    allow: [2],
    consultation: true,
    workflow: true,
  }
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '/virtual/iq-workflow.json',
    VIVANT_MODEL_KEY_TEST: crypto.randomUUID(),
    VIVANT_KNOWLEDGE_RETRIEVAL: JSON.stringify(settings),
    VIVANT_ENDPOINTS: JSON.stringify([source, model]),
  })
  const read = t.mock.method(fs, 'readFileSync', () =>
    JSON.stringify({
      text: { resource: 'approved', deployment: 'gpt-6-luna' },
      voice: { resource: 'approved', deployment: 'gpt-live-1' },
      organization: { text: 'approved/gpt-6-luna', voice: 'approved/gpt-live-1' },
    }),
  )
  try {
    initAIConfig()
  } finally {
    read.mock.restore()
  }
  const restore = setBindings([grant])
  t.after(() => {
    restore()
    process.env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
  const job = approvedFixture(
    {
      id: target,
      brief: '返品を集計',
      outcome: '報告',
      rules: '内容を照合',
      model: model.id,
      approved: false,
      results: [],
      discussion: [],
      steps: [
        { role: '集計', instruction: '集計する' },
        { role: '報告', instruction: '一覧にする' },
      ],
      sources: [
        { name: source.name, scope: '公開分', route: 'API', operation: 'GET /report', endpoint: source.id },
      ],
    },
    await db.directory.list(),
  )
  delete job.nextReviewAt
  job.board!.proposal = { steps: structuredClone(job.steps), sources: structuredClone(job.sources) }
  const opened = await db.change('init', 0, () => {
    const entry = initial()
    entry.state.narrative = fixtureNarrative
    entry.state.assignments.push(job)
    entry.state.modelGrants = [grant]
    return entry
  })
  const saved = await db.change('decision', opened.seq, (state) => ({
    state: state!,
    event: { action: 'reviewBoard', target, label: '記録', actor: 'VIVANT' },
    minute: {
      id: 'minute',
      at: new Date().toISOString(),
      target,
      title: '返品の確認',
      kind: 'regular',
      summary: '受領日で集計',
      references: [],
      rounds: [{ ...job.board!, kind: 'health', stage: 'monitor' }],
    },
  }))
  const doc = approvedKnowledgeDocument(
    settings.organization,
    target,
    (await db.boardKnowledge()).minutes[0],
  )!
  assert.equal(doc.seq, '2')
  const counts = { source: 0, search: 0, model: 0 }
  type References = { source: string; text: string }[]
  const materials: References[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === source.url) {
      counts.source++
      return Response.json({ updates: '手渡し用の内部資料' })
    }
    if (url.startsWith(connection.endpoint + '/knowledgebases')) {
      counts.search++
      assert.doesNotMatch(String(init.body), /内部資料/)
      const text = JSON.stringify([{ ...doc, content: '索引中の古い本文' }])
      return Response.json({ response: [{ role: 'assistant', content: [{ type: 'text', text }] }] })
    }
    assert.equal(url, model.url)
    counts.model++
    const payload = JSON.parse(JSON.parse(String(init.body)).messages[1].content)
    materials.push((payload.品質確認 ?? payload).参照資料)
    const content = payload.品質確認
      ? JSON.stringify({ status: 'pass', reason: '照合済み' })
      : '集計しました'
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })
  })
  return { db, saved, counts, materials, settings, doc }
}

test('決裁の語彙は上限付きで読み、過去の出典は連番・業務・台帳時点を直接照合する', async (t) => {
  const { db, saved } = await fixture(t)
  const [original] = await db.knowledgeMinutes({ scopes: [target], through: saved.seq })
  assert.equal(original.seq, saved.seq)
  const { seq, ...minute } = original
  let through = seq
  for (let i = 1; i <= 26; i++) {
    const persisted = await db.change('test-decision-' + i, through, (state) => ({
      state: state!,
      event: saved.events[0],
      minute: {
        ...minute,
        id: 'meeting-' + i,
        rounds: [{ ...minute.rounds[0], id: 'decision-' + i }],
      },
    }))
    through = persisted.seq
  }
  const sample = await db.knowledgeMinutes({ scopes: [target], through })
  assert.equal(sample.length, 24)
  assert.equal(sample[0].seq, through)
  assert.ok(sample.every((row) => row.seq > seq))
  const lookup = await db.knowledgeMinutes({
    scopes: [target],
    through: through - 1,
    allow: [seq, through],
  })
  assert.deepEqual(lookup, [original])
  assert.deepEqual(await db.knowledgeMinutes({ scopes: ['other'], through, allow: [seq] }), [])
  assert.deepEqual(await db.knowledgeMinutes({ scopes: [target], through, allow: [] }), [])
  const removed = await apply(db, { action: 'trashJob', target }, crypto.randomUUID(), through, false)
  assert.deepEqual(await db.knowledgeMinutes({ scopes: [target], through: removed.seq, allow: [seq] }), [])
})

test('通常実行は検索結果を全工程・品質確認に渡し、出典のみ表示し、隔離試行の資料に混ぜない', async (t) => {
  const { db, saved, counts, materials } = await fixture(t)
  const { state } = await apply(db, command, crypto.randomUUID(), saved.seq, true)
  assert.deepEqual(counts, { source: 1, search: 1, model: 4 })
  for (const refs of materials) {
    assert.equal(refs.length, 2)
    assert.deepEqual(refs, materials[0])
    assert.equal(refs[1].source, 'Foundry IQ・決裁記録#2')
    assert.match(refs[1].text, /受領日で集計/)
    assert.doesNotMatch(refs[1].text, /索引中/)
  }
  assert.deepEqual(state.assignments[0].results[0].knowledgeSources, [materials[0][1].source])
  assert.deepEqual(state.portfolioInputs?.[target].references, [materials[0][0]])
  // Check the committed form of a real run, including the final quality
  // history and released sessions, before it can feed the next run.
  const persisted = (await db.read())!.state.assignments[0]
  const indexed = workKnowledgeDocuments('company', persisted)
  assert.equal(indexed.length, 2)
  assert.equal(indexed[0].seq, 'procedure')
  assert.match(indexed[1].seq, /^result-/)
  assert.match(indexed[1].content, /集計/)
  assert.doesNotMatch(JSON.stringify(indexed), /手渡し用の内部資料|集計しました|受領日で集計/)
})

for (const revoke of [false, true]) {
  test(
    '定期再開は検索済み資料を' +
      (revoke ? '許可撤回後に使わず保留する' : '再照合し、取得も確定工程も繰り返さない'),
    async (t) => {
      const { db, saved, settings, counts, materials } = await fixture(t)
      const scheduled = await apply(
        db,
        { action: 'schedule', mode: 'save', plan, target },
        crypto.randomUUID(),
        saved.seq,
        true,
      )
      const at = Date.parse(scheduled.state.assignments[0].schedule!.nextAt)
      const { id, due } = nextDue(scheduled.state, at)!
      const stop = new AbortController()
      const persist = db.change
      const writes = t.mock.method(db, 'change', async (...args: Parameters<typeof persist>) => {
        const result = await persist(...args)
        const work = result.state.scheduledWork
        if (work?.phase === 'ready' && work.steps.length === 1) stop.abort(new RuntimeShutdown())
        return result
      })
      await assert.rejects(
        apply(db, command, id, scheduled.seq, true, undefined, stop.signal, due),
        Invalid,
      )
      writes.mock.restore()
      const paused = (await db.read())!
      assert.equal(paused.state.assignments[0].schedule?.status, 'recovering')
      assert.deepEqual(paused.state.scheduledWork?.input?.knowledge, [materials[0][1]])
      assert.deepEqual(paused.state.scheduledWork?.input?.references, [materials[0][0]])
      const next = nextDue(paused.state, at)!
      assert.equal(next.id, id)
      assert.equal(next.due.resume, true)
      if (revoke) process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify({ ...settings, allow: [] })
      const resume = apply(db, command, id, paused.seq, true, undefined, t.signal, next.due)
      if (revoke) await assert.rejects(resume, /Foundry IQ/)
      else await resume
      const { state } = (await db.read())!
      const job = state.assignments[0]
      assert.equal(state.scheduledWork, undefined)
      assert.deepEqual(counts, { source: 1, search: 1, model: revoke ? 1 : 4 })
      if (revoke) {
        assert.equal(job.schedule?.status, 'held')
        assert.match(job.schedule?.reason ?? '', /Foundry IQ/)
        assert.equal(job.results.length, 0)
      } else {
        assert.equal(job.schedule?.status, 'completed')
        assert.equal(job.results[0].reference, id)
        assert.deepEqual(job.results[0].knowledgeSources, [materials[0][1].source])
        for (const refs of materials) assert.deepEqual(refs, materials[0])
      }
    },
  )
}

test('音声の訂正で進行中の Foundry IQ 検索を取り消し、新しい発話だけに回答する', async (t) => {
  const { db, counts } = await fixture(t)
  const ref = { model: aiTextId, epoch: 0 }
  const queries: string[] = []
  const live = createLiveAdvice(
    db,
    async (_plan, input) => {
      queries.push(input.相談)
      return { answer: '訂正後の回答です。' }
    },
    async () => ({ lead: { model: 'primary', effort: 'low' }, specialists: [] }),
  )
  t.after(live.close)
  const token = live.issue(ref)
  assert.ok(token)
  let pending: AbortSignal | undefined
  const firstSearch = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(url, /\/knowledgebases/)
    const signal = init.signal!
    pending = signal
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const lookup = (turn: number, query: string) =>
    live.lookup(token, { ...ref, query, turn, requestId: crypto.randomUUID() }, t.signal)
  const first = lookup(1, '返品の確認方法は？')
  await t.waitFor(() => assert.ok(pending), { timeout: 5000 })
  firstSearch.mock.restore()
  const corrected = '訂正です。返品の集計方法は？'
  const [cancelled, latest] = await Promise.all([first, lookup(2, corrected)])
  assert.ok(pending?.aborted)
  assert.equal(cancelled, undefined)
  assert.ok(latest && 'answer' in latest && latest.answer?.includes('訂正後の回答'))
  assert.deepEqual(queries, [corrected])
  assert.equal(counts.search, 1)
})

test('ハヤトは文字・音声で出典を付け、必須検索に失敗した通話には確認できない旨を返す', async (t) => {
  const { db, saved, counts } = await fixture(t)
  const ref = { model: aiTextId, epoch: 0 }
  const query = '返品の確認方法は？'
  const knowledge = await textKnowledge(db, saved, { ...ref, query, signal: t.signal })
  assert.match(knowledge!.根拠[0], /決裁記録#2.*引用/)
  const text = await askLiaison({
    db,
    model: ref.model,
    signal: t.signal,
    channel: 'text',
    input: { 相談: query, 会話: [], 組織情報: knowledge },
    decide: async () => undefined,
    direct: async () => '受領日です。',
  })
  assert.match(text?.answer ?? '', /検索資料.*決裁記録#2/)
  const live = createLiveAdvice(
    db,
    async (_plan, input) => {
      assert.match(input.組織情報!.根拠[0], /決裁記録#2/)
      return { answer: '確認'.repeat(150) }
    },
    async () => ({ lead: { model: 'primary', effort: 'low' }, specialists: [] }),
  )
  t.after(live.close)
  const token = live.issue(ref)
  const lookup = (turn: number) =>
    live.lookup(token, { ...ref, query, turn, requestId: crypto.randomUUID() }, t.signal)
  const spoken = await lookup(1)
  assert.ok(spoken && 'answer' in spoken && spoken.answer)
  assert.ok(spoken.answer.length <= 300)
  assert.match(spoken.answer, /検索資料.*決裁記録#2/)
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = '{"mode":"required"}'
  const failed = await lookup(2)
  assert.ok(failed && 'answer' in failed && failed.answer)
  assert.match(failed.answer, /Foundry IQ.*確認/)
  assert.deepEqual(counts, { source: 0, search: 2, model: 0 })
})

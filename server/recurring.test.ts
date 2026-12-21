import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { approvedFixture, fixtureNarrative } from '../scripts/fixtures/board.ts'
import { currentRates, pricedAt, publishRates } from './modelRegistry.ts'
import { openLedger } from './ledger.ts'
import { apply, initial, recoverActive, Invalid } from './platform.ts'
import { boardScheduler } from './boardScheduler.ts'
import { createOperations, RuntimeShutdown } from './operations.ts'
import { nextOccurrence } from './schedule.ts'
import { nextDue, reserveOccurrence, hashFields } from './recurring.ts'
import { recordCharges, flushCharges } from './usage.ts'
import type { SchedulePlan, Session } from './schema.ts'

const plan: SchedulePlan = { frequency: 'daily', time: '09:00', timeZone: 'Asia/Tokyo' }
test('時刻は対象地域で評価。平日・週次・夏時間の欠落と重複、無効な予定を区別', () => {
  const after = Date.UTC(2026, 0, 9, 0, 0) // Friday at 09:00 in Tokyo
  assert.equal(Date.parse(nextOccurrence(plan, after)), after + 86400000)
  assert.equal(Date.parse(nextOccurrence({ ...plan, frequency: 'weekdays' }, after)), after + 3 * 86400000)
  assert.equal(
    Date.parse(nextOccurrence({ ...plan, frequency: 'weekly', weekday: 5 }, after)),
    after + 7 * 86400000,
  )
  const ny = { ...plan, timeZone: 'America/New_York', time: '02:30' }
  assert.equal(Date.parse(nextOccurrence(ny, Date.UTC(2026, 2, 8, 0))), Date.UTC(2026, 2, 9, 6, 30))
  ny.time = '01:30'
  const first = Date.UTC(2026, 10, 1, 5, 30)
  assert.equal(Date.parse(nextOccurrence(ny, first - 100)), first)
  assert.equal(Date.parse(nextOccurrence(ny, first)), Date.UTC(2026, 10, 2, 6, 30))
  for (const invalid of [
    { weekday: 3 },
    { frequency: 'weekly' },
    { time: '24:00' },
    { timeZone: 'Bad/Zone' },
    { budgetYen: -1 },
    { budgetYen: 1.5 },
    { frequency: 'any' },
  ])
    assert.throws(() => nextOccurrence({ ...plan, ...invalid } as SchedulePlan, after))
})

const source = {
  id: 'daily-source',
  name: '公開一覧',
  protocol: 'API',
  url: 'https://data.example.org/report',
}
const text = {
  id: 'summary',
  name: '試験用',
  protocol: 'LLM',
  url: 'https://model.invalid/chat',
  model: 'test',
}
async function fixture(
  t: TestContext,
  options: { manual?: boolean; budgetYen?: number; fail?: boolean; revise?: boolean } = {},
) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  const ops = createOperations()
  const clock = boardScheduler(db, ops)
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([source, text]) })
  const target = crypto.randomUUID()
  const directory = await db.directory.list()
  const opened = await db.change('init', 0, () => {
    const entry = initial()
    entry.state.narrative = fixtureNarrative
    const job = approvedFixture(
      {
        id: target,
        brief: '集計',
        outcome: '報告',
        rules: '内容を照合',
        model: text.id,
        approved: false,
        results: [],
        discussion: [],
        steps: [
          { role: '集計', instruction: '集計する' },
          { role: '報告', instruction: '一覧にする' },
        ],
        sources: [
          options.manual
            ? { name: '資料', scope: '原文', route: 'manual', operation: '', endpoint: '' }
            : {
                name: source.name,
                scope: '公開分',
                route: 'API',
                operation: 'GET /report',
                endpoint: source.id,
              },
        ],
      },
      directory,
    )
    delete job.nextReviewAt
    entry.state.assignments.push(job)
    return entry
  })
  if (options.budgetYen) recordCharges(db.usage.write)
  t.after(async () => {
    await clock.close()
    await ops.close()
    await flushCharges()
    recordCharges(undefined)
    await db.close()
  })
  const command = {
    action: 'schedule',
    target,
    mode: 'save',
    plan: { ...plan, budgetYen: options.budgetYen },
  } as const
  await assert.rejects(apply(db, command, crypto.randomUUID(), opened.seq, false), Invalid)
  const saved = await apply(db, command, crypto.randomUUID(), opened.seq, true)
  const at = Date.parse(saved.state.assignments[0].schedule!.nextAt)
  const calls: string[] = []
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const work = (await db.read())!.state.scheduledWork
    assert.equal(work?.phase, 'sending')
    if (url === source.url) {
      reads++
      return options.fail ? new Response('untrusted', { status: 503 }) : Response.json({ updates: reads })
    }
    assert.equal(url, text.url)
    const task = JSON.parse(JSON.parse(String(init.body)).messages[1].content)
    calls.push(JSON.stringify(task))
    const revise =
      options.revise && task.担当 === '独立レビュー担当' && task.品質確認?.確認対象 === '集計しました'
    const content = task.品質確認
      ? JSON.stringify(
          revise
            ? { status: 'revise', reason: '更新の件数を明記してください' }
            : { status: 'pass', reason: '一覧と一致' },
        )
      : task.補足?.品質指摘への対応
        ? '更新は1件です'
        : '集計しました'
    const usage = options.revise ? { input_tokens: 500, output_tokens: 500 } : undefined
    return Response.json({
      usage,
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    })
  })
  return {
    db,
    clock,
    at,
    target,
    calls,
    reads: () => reads,
    job: async () => (await db.read())!.state.assignments[0],
    edit: async (mode: 'pause' | 'resume' | 'cancel') =>
      apply(db, { action: 'schedule', mode, target }, crypto.randomUUID(), (await db.read())!.seq, true),
  }
}

test('同一の予定を重複送信せず、翌日は情報源と成果を更新する', async (t) => {
  const f = await fixture(t)
  await f.clock.check(f.at - 1)
  assert.equal(f.reads(), 0)
  await Promise.all([f.clock.check(f.at), f.clock.check(f.at)])
  await f.clock.check(f.at)
  const first = await f.job()
  assert.equal(first.schedule?.status, 'completed')
  assert.equal(f.reads(), 1)
  assert.equal(first.results.length, 1)
  assert.equal(first.results[0].scheduledFor, new Date(f.at).toISOString())
  await f.clock.check(Date.parse(first.schedule!.nextAt))
  const job = await f.job()
  assert.equal(f.reads(), 2)
  assert.equal(job.results.length, 2)
  assert.notEqual(job.results[0].reference, job.results[1].reference)
  assert.notEqual(job.results[0].inputDigest, job.results[1].inputDigest)
  assert.equal(job.schedule?.completedSteps, 2)
  assert.equal((await f.db.read())!.state.scheduledWork, undefined)
})

test('停止・取消で古い予定を無効化。再開後に接続が変われば停止する', async (t) => {
  const f = await fixture(t)
  await f.edit('pause')
  await f.clock.check(f.at)
  assert.equal((await f.job()).schedule?.status, 'paused')
  await f.edit('resume')
  process.env.VIVANT_ENDPOINTS = JSON.stringify([
    { ...source, url: 'https://other.example.org/report' },
    text,
  ])
  await f.clock.check(f.at)
  assert.equal((await f.job()).schedule?.status, 'held')
  assert.equal(f.reads(), 0)
  await f.edit('cancel')
  assert.equal((await f.job()).schedule, undefined)
})

test('手渡しなら入力待ちを保ち、過去資料を自動送信しない', async (t) => {
  const f = await fixture(t, { manual: true })
  await f.clock.check(f.at)
  await f.clock.check(f.at + 30000)
  assert.equal((await f.job()).schedule?.status, 'waiting')
  assert.equal(f.calls.length, 0)
  const saved = await f.db.read()
  await f.db.change('elapse', saved!.seq, (prev) => {
    const state = structuredClone(prev!)
    state.assignments[0].schedule!.nextAt = new Date(Date.now() - 1000).toISOString()
    return { state, event: { action: 'tick', target: f.target, label: '時刻', actor: 'Vivant' } }
  })
  await apply(
    f.db,
    { action: 'run', target: f.target, text: '今回の資料' },
    crypto.randomUUID(),
    (await f.db.read())!.seq,
    true,
  )
  assert.equal((await f.job()).schedule?.status, 'completed')
  assert.match(f.calls[0], /今回の資料/)
})

test('情報源の失敗は更新なしと区別して成果を確定せず保留', async (t) => {
  const f = await fixture(t, { fail: true })
  await f.clock.check(f.at)
  await f.clock.check(f.at)
  const job = await f.job()
  assert.equal(job.schedule?.status, 'held')
  assert.equal(f.reads(), 1)
  assert.equal(f.calls.length, 0)
  assert.equal(job.results.length, 0)
  assert.doesNotMatch(job.schedule?.reason ?? '', /untrusted/)
})

test('上限ありで使用料不明の応答を受けたら次の呼び出し前に中断', async (t) => {
  const f = await fixture(t, { budgetYen: 10 })
  await f.clock.check(f.at)
  const job = await f.job()
  assert.equal(f.calls.length, 1)
  assert.equal(job.schedule?.status, 'held')
  assert.match(job.schedule?.reason ?? '', /上限/)
  assert.equal(job.results.length, 0)
})

test('定期実行の差し戻しでは資料を一度だけ取得し、同じ予定と実行IDで修正版だけを納品する', async (t) => {
  const f = await fixture(t, { revise: true })
  const { id, due } = nextDue((await f.db.read())!.state, f.at)!
  await f.clock.check(f.at)
  await f.clock.check(f.at)
  const job = await f.job()
  assert.equal(f.reads(), 1)
  assert.equal(f.calls.length, 7)
  const [first, initial, , , edit, fact, review] = f.calls.map((call) => JSON.parse(call))
  assert.deepEqual(edit.担当, initial.担当)
  assert.deepEqual(edit.参照資料, first.参照資料)
  assert.equal(edit.補足.品質指摘への対応.修正回, 1)
  assert.match(edit.補足.品質指摘への対応.指摘, /件数を明記/)
  for (const check of [fact.品質確認, review.品質確認]) {
    assert.equal(check.確認対象, '更新は1件です')
    assert.deepEqual(check.参照資料, first.参照資料)
  }
  assert.equal(job.schedule?.status, 'completed')
  assert.equal(job.schedule?.completedSteps, 2)
  assert.equal(job.lastQualityHold, undefined)
  assert.equal(job.results.length, 1)
  const [result] = job.results
  assert.equal(result.reference, id)
  assert.equal(result.scheduledFor, due.scheduledFor)
  assert.equal(result.steps[1].output, '更新は1件です')
  assert.equal(result.qualityHistory?.stop, 'passed')
  assert.equal(result.qualityHistory?.rounds.length, 2)
  assert.equal((await f.db.read())!.state.scheduledWork, undefined)
})

test('定期実行の修正応答で費用上限に達したら再検査や再送を止め、直近の指摘と予算停止を残す', async (t) => {
  const f = await fixture(t, { revise: true, budgetYen: 5 })
  const prior = currentRates()
  const asOf = pricedAt()
  t.after(() => publishRates(prior, asOf))
  // Each response costs one yen. Two work steps and both inspections consume four yen.
  const effective = new Date(0).toISOString()
  publishRates(
    (['input', 'output'] as const).map((kind) => ({
      model: text.model,
      kind,
      meterId: kind,
      meter: kind,
      region: 'test',
      unit: '1M',
      yen: 1000,
      perMillion: 1000,
      effective,
    })),
    effective,
  )
  const { id } = nextDue((await f.db.read())!.state, f.at)!
  await f.clock.check(f.at)
  await f.clock.check(f.at)
  const { state } = (await f.db.read())!
  const job = state.assignments[0]
  assert.equal(f.reads(), 1)
  assert.equal(f.calls.length, 5)
  assert.equal(JSON.parse(f.calls[4]).補足.品質指摘への対応.修正回, 1)
  const usage = await f.db.usage.forReference(id)
  assert.equal(usage.calls, 5)
  assert.equal(usage.unpriced, 0)
  assert.equal(usage.yen, 5)
  assert.equal(job.schedule?.status, 'held')
  assert.equal(job.schedule?.enabled, false)
  assert.match(job.schedule?.reason ?? '', /上限/)
  assert.equal(job.lastQualityHold?.qualityHistory?.stop, 'budget')
  assert.equal(job.lastQualityHold?.qualityHistory?.rounds.length, 1)
  assert.equal(job.lastQualityHold?.quality[1].status, 'revise')
  assert.match(job.lastQualityHold?.quality[1].reason ?? '', /件数を明記/)
  assert.equal(job.results.length, 0)
  assert.equal(state.portfolioInputs?.[f.target], undefined)
  assert.equal(state.active, undefined)
  assert.equal(state.scheduledWork, undefined)
})

test('プロセス停止後は確定した工程を繰り返さず同じ実行IDで続ける', async (t) => {
  const f = await fixture(t)
  const current = (await f.db.read())!
  const { id, due } = nextDue(current.state, f.at)!
  const stop = new AbortController()
  const persist = f.db.change
  const writes = t.mock.method(f.db, 'change', async (...args: Parameters<typeof persist>) => {
    const entry = await persist(...args)
    const work = entry.state.scheduledWork
    if (work?.phase === 'ready' && work.steps.length === 1) stop.abort(new RuntimeShutdown())
    return entry
  })
  await assert.rejects(
    apply(
      f.db,
      { action: 'run', target: f.target, text: '' },
      id,
      current.seq,
      true,
      undefined,
      stop.signal,
      due,
    ),
    Invalid,
  )
  writes.mock.restore()
  assert.equal((await f.job()).schedule?.status, 'recovering')
  assert.equal(f.reads(), 1)
  assert.equal(f.calls.length, 1)
  await f.clock.check(f.at)
  const job = await f.job()
  assert.equal(job.results[0].reference, id)
  assert.equal(job.schedule?.status, 'completed')
  assert.equal(f.reads(), 1)
  assert.equal(f.calls.length, 4)
})

for (const phase of ['ready', 'sending'] as const) {
  test('再起動時の照合 ' + phase, async (t) => {
    const f = await fixture(t)
    const current = (await f.db.read())!
    const { id, due } = nextDue(current.state, f.at)!
    const partial = await f.db.change(id, current.seq, (prev) => {
      const state = structuredClone(prev!)
      const job = state.assignments[0]
      reserveOccurrence(state, job, id, due)
      state.active = { action: 'run', id, target: job.id, role: '集計', since: due.scheduledFor }
      const work = state.scheduledWork!
      const references = [{ source: source.name, text: '今回取得した原文' }]
      work.input = {
        references,
        webSources: [],
        digest: hashFields(
          '',
          undefined,
          references.map((r) => [r.source, r.text]),
        ),
      }
      work.phase = phase
      work.steps = [{ ...job.steps[0], id: 'first', output: '確定済み' }]
      return { state, event: { action: 'checkpoint', target: job.id, label: '確定', actor: 'Vivant' } }
    })
    await recoverActive(f.db, partial)
    if (phase === 'ready') {
      const before = (await f.db.read())!
      const repeated = await f.db.change('resume:' + id + ':' + before.seq, before.seq, (prev) => {
        const state = structuredClone(prev!)
        reserveOccurrence(state, state.assignments[0], id, { ...due, resume: true })
        state.active = partial.state.active
        return { state, event: partial.events[0] }
      })
      await recoverActive(f.db, repeated)
      await recoverActive(f.db, repeated)
      assert.equal((await f.db.read())!.state.active, undefined)
    }
    await f.clock.check(f.at)
    const job = await f.job()
    assert.equal(f.reads(), 0)
    if (phase === 'ready') {
      assert.equal(job.schedule?.status, 'completed')
      assert.equal(job.results[0].reference, id)
      assert.equal(job.results[0].steps[0].output, '確定済み')
      assert.equal(job.results[0].steps.length, 2)
      assert.match(f.calls[0], /確定済み/)
      assert.equal(f.calls.length, 3)
    } else {
      assert.equal(f.calls.length, 0)
      assert.equal(job.schedule?.status, 'held')
      assert.match(job.schedule?.reason ?? '', /照合/)
      assert.equal(job.interruption?.inputDigest, partial.state.scheduledWork?.input?.digest)
      assert.equal(job.interruption?.completedSteps, 1)
      await assert.rejects(f.edit('resume'), Invalid)
      const acknowledge = {
        action: 'schedule',
        mode: 'acknowledge',
        target: f.target,
        reference: id,
      } as const
      const seq = (await f.db.read())!.seq
      await assert.rejects(apply(f.db, acknowledge, crypto.randomUUID(), seq, false), Invalid)
      await assert.rejects(
        apply(f.db, { ...acknowledge, reference: 'other' }, crypto.randomUUID(), seq, true),
        Invalid,
      )
      await apply(f.db, acknowledge, crypto.randomUUID(), seq, true)
      await f.edit('resume')
      assert.equal((await f.job()).schedule?.enabled, true)
    }
  })
}

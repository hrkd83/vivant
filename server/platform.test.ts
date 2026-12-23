import { approvalEntry, seedApproval, approvedView } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import { canSubmit } from './boardPolicy.ts'
import { endpoints } from './gateway.ts'
import { hayatoInstructions } from './hayato.ts'
import { qualityPosts } from './headquarters.ts'
import { Conflict, openLedger } from './ledger.ts'
import { liaisonScope } from './memory.ts'
import { apply, change, initial, Invalid, recover } from './platform.ts'
import { missing, phase, pluginRequest, type Command, type Session, type Source } from './schema.ts'
import { conversations, generalId, resolveThread } from './threads.ts'

const model = {
  id: 'writer',
  name: '検証用モデル',
  protocol: 'LLM',
  url: 'https://model.invalid/chat',
  model: 'test',
}
const api = { id: 'source', name: '資料', protocol: 'API', url: 'https://data.invalid/current' }
const manual: Source = {
  route: 'manual',
  name: '当日の連絡',
  scope: '変更点のみ',
  operation: '',
  endpoint: '',
}
const connected: Source = {
  route: 'API',
  name: '一覧',
  scope: '最新版のみ',
  operation: 'GET /current',
  endpoint: api.id,
}
const steps = [
  { role: '確認担当', instruction: '資料を照合する' },
  { role: '整理担当', instruction: '差分をまとめる' },
]
const designed = steps.map((s, i) => ({ ...s, name: i ? 'AIミナト' : 'AIレイ' }))
const commission = { action: 'commission', text: '前回から変わった点を知りたい' } as const

function configure(t: TestContext) {
  t.mock.property(process, 'env', {
    VIVANT_ENDPOINTS: JSON.stringify([
      api,
      model,
      { ...model, id: 'other', url: 'https://other.invalid/chat' },
    ]),
  })
}

function answer(content: string) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })
}

const pass = { status: 'pass', reason: '原資料と一致' }

async function fixture(t: TestContext, replies: Response[], checks?: (typeof pass)[]) {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  configure(t)
  const calls: {
    url: string
    method: string
    input?: string
    instructions?: string
    active: Session['active']
  }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const active = (await db.read())!.state.active
    const input = init.body ? JSON.parse(String(init.body)).messages[1].content : undefined
    const instructions = init.body ? JSON.parse(String(init.body)).messages[0].content : undefined
    calls.push({ url, method: init.method!, input, instructions, active })
    if (input && JSON.parse(input).品質確認) {
      const verdict = checks ? checks.shift() : pass
      assert.ok(verdict, '想定外の品質確認です')
      return answer(JSON.stringify(verdict))
    }
    return replies.shift() ?? Response.error()
  })
  await db.change('init', 0, initial)
  async function send(cmd: Command, consent = false, id: string = crypto.randomUUID()) {
    return apply(db, cmd, id, (await db.read())!.seq, consent)
  }
  return { db, calls, send }
}

async function commissionWithInput(send: Awaited<ReturnType<typeof fixture>>['send']) {
  const target = (await send(commission)).state.assignments[0].id
  await send({ action: 'outcome', target, text: '変更点を一覧にする' })
  await send({ action: 'rules', target, text: '不明な点は保留する' })
  await send({ action: 'source', target, index: 0, source: manual })
  return target
}

test('承認した部分抽出だけを担当と両検査に渡し、納品時に取得したURLと時刻を紐付ける', async (t) => {
  const url = 'https://press.demo.com/news/'
  const { db, calls, send } = await fixture(t, [
    new Response('User-agent: *\nAllow: /'),
    new Response(
      '<title>公式の告知</title><p>非対象部分</p><main><h1 id="update">新しい受付時間</h1></main>',
      { headers: { 'Content-Type': 'text/html' } },
    ),
    answer('受付時間の変更です。https://another.example.org/'),
  ])
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  const target = await commissionWithInput(send)
  await send({
    action: 'source',
    target,
    index: 1,
    source: {
      name: '告知',
      scope: '見出しだけ',
      route: 'WEB',
      endpoint: 'vivant-web-scrape',
      operation: JSON.stringify({ url, selector: '#update' }),
    },
  })
  await send({ action: 'plan', target, steps: [steps[0]], model: model.id })
  const run = () => send({ action: 'run', target, text: '利用者の非公開メモ' }, true)
  await assert.rejects(run(), /承認/)
  assert.equal(calls.length, 0)
  await seedApproval(db, target)
  const { state } = await run()
  assert.deepEqual(
    calls.map((c) => c.url),
    ['https://press.demo.com/robots.txt', url, model.url, model.url, model.url],
  )
  assert.ok(calls.slice(0, 2).every((c) => !c.input))
  for (const call of calls.slice(2)) {
    assert.match(call.input!, /新しい受付時間/)
    assert.doesNotMatch(call.input!, /非対象部分/)
  }
  const result = state.assignments[0].results[0]
  assert.equal(result.quality?.length, 2)
  const refs = result.webSources!
  assert.equal(refs.length, 1)
  assert.ok(Number.isFinite(Date.parse(refs[0].fetchedAt)))
  assert.deepEqual(refs[0], { source: '告知', url, title: '公式の告知', fetchedAt: refs[0].fetchedAt })
  assert.deepEqual((await db.read())!.state.assignments[0].results[0].webSources, refs)
})

test('巡回の制限で業務を停止した理由を返し、取得先の本文や低レベルの例外は履歴に残さない', async (t) => {
  const { db, calls, send } = await fixture(t, [
    new Response('非公開応答', { status: 403, statusText: 'private status' }),
  ])
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  const target = await commissionWithInput(send)
  await send({
    action: 'source',
    target,
    index: 1,
    source: {
      name: '公表情報',
      scope: '本文',
      route: 'WEB',
      endpoint: 'vivant-web-page',
      operation: JSON.stringify({ url: 'https://public-site.demo.com/news' }),
    },
  })
  await send({ action: 'plan', target, steps: [steps[0]], model: model.id })
  await seedApproval(db, target)
  const run = () => send({ action: 'run', target, text: '手渡し本文' }, true)
  await assert.rejects(run(), /HTTP 403.*自動再送していません/)
  const first = (await db.read())!
  assert.match(first.events[0].label, /HTTP 403/)
  assert.equal(first.state.active, undefined)
  assert.equal(first.state.assignments[0].results.length, 0)
  assert.equal(calls.length, 1)
  lookup.mock.mockImplementation(async () => {
    throw Error('private credential')
  })
  const queries = lookup.mock.callCount()
  await assert.rejects(run(), /Web取得先の再試行待ち/)
  assert.equal(lookup.mock.callCount(), queries)
  const next = (await db.read())!
  assert.doesNotMatch(JSON.stringify(next.events), /非公開応答|private|public-site|手渡し本文/)
  assert.equal(next.state.assignments[0].failedRuns, 2)
  assert.equal(calls.length, 1)
})

test('全体相談の名称と表示は固定し、過去にアーカイブした窓口の復元は許可する', () => {
  const state = initial().state
  assert.throws(() => change(state, { action: 'renameThread', title: '別名' }), /全体相談/)
  assert.throws(() => change(state, { action: 'archiveThread', archived: true }), /全体相談/)
  state.threads = [{ id: generalId, archived: true }]
  const restored = change(state, { action: 'archiveThread', archived: false }).state
  assert.equal(resolveThread(restored)?.meta?.archived, false)
})

test('未承認の業務と紐付く全体相談・個別・旧形式の各スレッドを同時に隠し、元の状態で復元する', (t) => {
  configure(t)
  for (const kind of ['general', 'thread', 'legacy'] as const) {
    const state = change(initial().state, commission).state
    const job = state.assignments[0]
    const target = kind === 'legacy' ? job.id : kind === 'thread' ? 't-abc' : undefined
    const turns = [{ model: model.id, question: '前回の会話', answer: '相談内容' }]
    if (kind === 'legacy') job.discussion = turns
    else {
      if (kind === 'general') state.chat = turns
      state.threads = [
        {
          id: target ?? generalId,
          title: '引き継ぎ',
          jobId: job.id,
          archived: kind === 'thread',
          ...(target && { discussion: turns }),
        },
      ]
    }
    const move = { action: 'trashJob', target: job.id } as const
    const restore = { action: 'restoreJob', target: job.id } as const
    assert.throws(() => change({ ...state, concurrentChat: { id: 'chat', target: job.id } }, move), Invalid)
    const trashed = change(state, move).state
    assert.equal(trashed.assignments.length, 0)
    assert.deepEqual(
      conversations(trashed).map(({ id }) => id),
      kind === 'general' ? [] : [generalId],
    )
    assert.equal(resolveThread(trashed, target), undefined)
    assert.equal(resolveThread(trashed, job.id), undefined)
    assert.throws(() => change(trashed, move), Invalid)
    assert.throws(() => change(trashed, { action: 'renameThread', target, title: '別の会話' }), Invalid)
    assert.throws(() => change(trashed, { action: 'archiveThread', target, archived: false }), Invalid)
    assert.throws(
      () => change(trashed, { action: 'forget', target, model: model.id, memoryEpoch: 0 }),
      Invalid,
    )
    const restored = change(trashed, restore)
    assert.deepEqual(restored.state, state)
    assert.equal(restored.teamChange, undefined)
    assert.deepEqual(resolveThread(restored.state, target)?.turns, turns)
    assert.equal(resolveThread(restored.state, target)?.job?.id, job.id)
    assert.deepEqual(
      conversations(restored.state).filter((t) => t.job),
      [resolveThread(state, target)],
    )
  }
})

test('全体相談を含む全業務をごみ箱に移して新しく話し始めても、個別に元の会話を復元できる', (t) => {
  configure(t)
  let state = initial().state
  for (let i = 0; i < 3; i++) state = change(state, commission).state
  const [general, thread, legacy] = state.assignments
  state.threads = [
    { id: generalId, jobId: general.id },
    { id: 't-abc', jobId: thread.id, archived: true, discussion: [] },
  ]
  for (const job of [general, legacy, thread])
    state = change(state, { action: 'trashJob', target: job.id }).state
  assert.deepEqual(conversations(state), [])
  const next = change(state, { action: 'newThread' })
  const fresh = next.event.target
  assert.deepEqual(
    conversations(next.state).map((t) => t.id),
    [fresh],
  )
  const restored = change(next.state, { action: 'restoreJob', target: general.id }).state
  assert.equal(resolveThread(restored)?.job?.id, general.id)
  assert.equal(resolveThread(restored, fresh)?.job, undefined)
  assert.deepEqual(
    restored.trash?.map(({ job }) => job.id),
    [thread.id, legacy.id],
  )
  assert.deepEqual(
    conversations(restored).map((t) => t.id),
    [generalId, fresh],
  )
})

test('未定の情報源と専用プラグインの要件は保存できる。接続が決まるまで承認を止める', (t) => {
  configure(t)
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.error())
  const empty = initial().state
  assert.deepEqual(empty, { assignments: [], chat: [] })
  let state = change(empty, commission).state
  const target = state.assignments[0].id
  assert.equal(empty.assignments.length, 0)
  assert.equal(phase(state.assignments[0]), '要件整理')
  state = change(state, { action: 'outcome', target, text: '一覧を作る' }).state
  state = change(state, { action: 'rules', target, text: '提出前に確認する' }).state
  const source = { action: 'source', target, index: 0 } as const
  state = change(state, { ...source, source: { ...manual, route: 'unknown' } }).state
  assert.equal(phase(state.assignments[0]), '設計待ち')
  state = change(state, { action: 'plan', target, steps, model: model.id }).state
  assert.equal(phase(state.assignments[0]), '設計案')
  assert.deepEqual(missing(state.assignments[0], endpoints()), [manual.name + 'の接続先'])
  const approve = { action: 'approve', target } as const
  assert.equal(canSubmit(state.assignments[0], endpoints()), false)
  assert.throws(() => change(state, approve), Invalid)
  const plugin = { ...manual, route: 'plugin', operation: '既存の一覧取得' } as const
  state = change(state, { ...source, source: plugin }).state
  const request = pluginRequest(state.assignments[0].sources[0])
  assert.equal(request.status, 'draft')
  assert.equal(request.requestedScope, plugin.scope)
  assert.equal(request.existingInterface, plugin.operation)
  assert.equal(canSubmit(state.assignments[0], endpoints()), false)
  assert.throws(() => change(state, approve), Invalid)
  assert.throws(
    () => change(state, { ...source, source: { ...connected, operation: 'POST /current' } }),
    Invalid,
  )
  state = change(state, { ...source, source: connected }).state
  assert.equal(canSubmit(state.assignments[0], endpoints()), true)
  // Even a complete design cannot be activated by the old manual path.
  assert.throws(() => change(state, approve), /経営ボード/)
  assert.equal(state.assignments[0].approved, false)
  state.assignments[0] = approvedView(state.assignments[0])
  assert.equal(phase(state.assignments[0]), '承認済み')
  assert.throws(() => change(state, { ...source, source: manual }), Invalid)
  state = change(state, { action: 'reopen', target }).state
  state = change(state, { action: 'remove', target, index: 0 }).state
  assert.equal(canSubmit(state.assignments[0], endpoints()), false)
  assert.throws(() => change(state, approve), Invalid)
  assert.equal(fetch.mock.callCount(), 0)
})

test('許可を得て設計し、承認後に手渡し資料と登録APIを使用。各担当を生成して成果を引き継ぎ、最後に回収する', async (t) => {
  const { db, calls, send } = await fixture(t, [
    answer(JSON.stringify(designed)),
    Response.json({ count: 7 }),
    answer('照合結果'),
    answer('最終結果'),
  ])
  const target = await commissionWithInput(send)
  await send({ action: 'source', target, index: 1, source: connected })
  const design = { action: 'design', target, model: model.id } as const
  await assert.rejects(send(design), /外部送信/)
  assert.equal(calls.length, 0)
  const planned = await send(design, true)
  assert.deepEqual(planned.state.assignments[0].steps, designed)
  assert.equal(planned.state.assignments[0].approved, false)
  const run = { action: 'run', target, text: '当日の追加分' } as const
  await assert.rejects(send(run, true), /承認/)
  await assert.rejects(send({ action: 'approve', target }), /外部送信/)
  assert.deepEqual(await db.read(), planned)
  const approved = await seedApproval(db, target)
  await assert.rejects(send(run), /外部送信/)
  await assert.rejects(send({ ...run, text: ' ' }, true), Invalid)
  await assert.rejects(apply(db, run, crypto.randomUUID(), planned.seq, true), Conflict)
  assert.deepEqual(await db.read(), approved)
  assert.equal(calls.length, 1)

  const id = crypto.randomUUID()
  const completed = await apply(db, run, id, approved.seq, true)
  assert.equal(completed.state.active, undefined)
  assert.deepEqual(
    calls.map((c) => [c.method, c.url]),
    [
      ['POST', model.url],
      ['GET', api.url],
      ['POST', model.url],
      ['POST', model.url],
      ['POST', model.url],
      ['POST', model.url],
    ],
  )
  const first = JSON.parse(calls[2].input!)
  assert.equal(first.今回の入力, run.text)
  assert.deepEqual(first.参照資料, [{ source: connected.name, text: '{"count":7}' }])
  assert.equal(first.前工程, '')
  assert.equal(JSON.parse(calls[3].input!).前工程, '照合結果')
  const result = completed.state.assignments[0].results[0]
  assert.equal(result.model, model.id)
  assert.deepEqual(
    result.steps.map((s) => s.output),
    ['照合結果', '最終結果'],
  )
  assert.equal(new Set(result.steps.map((s) => s.id)).size, 2)
  result.steps.forEach((step, i) => {
    assert.equal(step.name, designed[i].name)
    assert.equal(JSON.parse(calls[i + 2].input!).担当.name, step.name)
    assert.equal(calls[i + 2].active?.role, steps[i].role)
    assert.equal(calls[i + 2].active?.agent, step.id)
  })
  assert.equal(result.agents?.length, 2)
  assert.deepEqual(
    result.quality?.map((q) => q.role),
    ['ファクトチェッカー', '独立レビュー担当'],
  )
  const participants = [...result.agents!, ...result.quality!.map((q) => q.agent)]
  assert.equal(new Set(participants.map((a) => a.employeeId)).size, 4)
  assert.equal(new Set(participants.map((a) => a.runtime!.sessionId)).size, 4)
  for (const [i, { role, status, reason, agent }] of result.quality!.entries()) {
    const call = calls[4 + i]
    const payload = JSON.parse(call.input!)
    assert.equal(payload.担当, role)
    assert.equal(payload.品質確認.今回の入力, run.text)
    assert.deepEqual(payload.品質確認.参照資料, first.参照資料)
    assert.equal(payload.品質確認.確認対象, '最終結果')
    assert.equal(payload.品質確認.業務.成果, '変更点を一覧にする')
    assert.doesNotMatch(call.input!, /原資料と一致/)
    assert.equal(call.active?.agent, agent.id)
    assert.equal(call.active?.step, steps.length + i)
    assert.equal(agent.employeeId, await db.directory.resolve('platform', role))
    assert.equal(agent.name, qualityPosts[role])
    assert.equal(agent.runtime?.name, 'Microsoft Agent Framework')
    assert.equal(agent.state, 'released')
    assert.deepEqual({ status, reason }, pass)
  }
  assert.deepEqual(
    completed.events.slice(0, 6).map((e) => e.action),
    ['run', 'agent', 'agent', 'agent', 'agent', 'begin'],
  )
  assert.deepEqual(await apply(db, run, id, approved.seq, true), completed)
  assert.equal(calls.length, 6)
})

test('指摘は最終工程にだけ返し、同じ入力・取得資料と前工程から修正して新しい両検査の合格後に納品する', async (t) => {
  const revise = { status: 'revise', reason: '一覧の件数に合わせてください' }
  const clarify = { status: 'clarify', reason: '伏字は補わず連絡にある日付を明記してください' }
  const { db, calls, send } = await fixture(
    t,
    [Response.json({ count: 7 }), answer('原資料は7件'), answer('対象日は不明、8件'), answer('月曜、7件')],
    [revise, clarify, pass, pass],
  )
  const target = await commissionWithInput(send)
  await send({ action: 'source', target, index: 1, source: connected })
  await send({ action: 'plan', target, steps, model: model.id })
  await seedApproval(db, target)
  const text = '対象日は月曜です'
  const { state } = await send({ action: 'run', target, text }, true)
  const job = state.assignments[0]
  assert.equal(job.lastQualityHold, undefined)
  assert.equal(job.results.length, 1)
  const result = job.results[0]
  assert.deepEqual(
    result.steps.map((s) => s.output),
    ['原資料は7件', '月曜、7件'],
  )
  assert.deepEqual(
    calls.map((c) => c.url),
    [api.url, ...Array(7).fill(model.url)],
  )
  const initial = JSON.parse(calls[2].input!)
  const fixed = JSON.parse(calls[5].input!)
  assert.deepEqual(fixed.担当, initial.担当)
  assert.equal(fixed.担当.role, steps[1].role)
  assert.equal(fixed.今回の入力, text)
  assert.deepEqual(fixed.参照資料, [{ source: connected.name, text: '{"count":7}' }])
  assert.equal(fixed.前工程, '原資料は7件')
  const correction = fixed.補足.品質指摘への対応
  assert.equal(correction.修正回, 1)
  assert.equal(correction.前案, '対象日は不明、8件')
  for (const issue of [revise, clarify]) assert.ok(correction.指摘.includes(issue.reason))
  for (const call of calls.slice(6)) {
    const check = JSON.parse(call.input!).品質確認
    assert.equal(check.確認対象, '月曜、7件')
    assert.equal(check.今回の入力, text)
    assert.deepEqual(check.参照資料, fixed.参照資料)
    assert.doesNotMatch(call.input!, /一覧の件数に合わせて|伏字は補わず|対象日は不明|原資料と一致/)
  }
  const history = result.qualityHistory!
  assert.equal(history.stop, 'passed')
  assert.equal(history.revisions.length, 1)
  assert.equal(history.revisions[0].id, result.steps[1].id)
  assert.equal(history.revisions[0].employeeId, result.agents![1].employeeId)
  assert.deepEqual(
    history.rounds.map((round) => round.checks.map((c) => c.status)),
    [
      ['revise', 'insufficient'],
      ['pass', 'pass'],
    ],
  )
  const [first, second] = history.rounds
  assert.equal(first.checks[1].correction, 'clarify')
  assert.notEqual(first.digest, second.digest)
  assert.equal(second.change?.role, steps[1].role)
  assert.equal(calls[5].active?.agent, history.revisions[0].id)
  for (const [i, check] of second.checks.entries()) assert.equal(calls[6 + i].active?.agent, check.agent.id)
  assert.deepEqual(second.checks, result.quality)
  assert.deepEqual(
    second.checks.map((c) => c.role),
    ['ファクトチェッカー', '独立レビュー担当'],
  )
  const sessions = [
    ...result.agents!,
    ...history.revisions,
    ...history.rounds.flatMap((r) => r.checks.map((c) => c.agent)),
  ]
  assert.equal(new Set(sessions.map((a) => a.runtime!.sessionId)).size, 7)
  assert.doesNotMatch(JSON.stringify(state), /対象日は不明、8件/)
})

for (const stop of ['repeated', 'limit'] as const) {
  test(
    stop === 'repeated'
      ? '同じ指摘が再度出たら次の修正を行わず保留する'
      : '初稿から最大3回まで直し、4回目の検査も不合格なら納品しない',
    async (t) => {
      const reasons =
        stop === 'repeated'
          ? ['日付を明記してください', '日付を明記してください']
          : [
              '日付を明記してください',
              '単位を明記してください',
              '対象を明記してください',
              '区分を明記してください',
            ]
      const drafts = reasons.map((_, i) => '未納品案' + i)
      const { db, calls, send } = await fixture(
        t,
        drafts.map(answer),
        reasons.flatMap((reason) => [pass, { status: 'revise', reason }]),
      )
      const target = await commissionWithInput(send)
      await send({ action: 'plan', target, steps: [steps[0]], model: model.id })
      await seedApproval(db, target)
      await assert.rejects(
        send({ action: 'run', target, text: '今回の資料' }, true),
        /品質確認で納品を保留/,
      )
      const { state } = (await db.read())!
      const job = state.assignments[0]
      const held = job.lastQualityHold!
      const history = held.qualityHistory!
      assert.equal(history.stop, stop)
      assert.equal(history.rounds.length, drafts.length)
      assert.equal(history.revisions.length, drafts.length - 1)
      assert.equal(calls.length, drafts.length * 3)
      for (let i = 1; i < drafts.length; i++) {
        const correction = JSON.parse(calls[i * 3].input!).補足.品質指摘への対応
        assert.equal(correction.修正回, i)
        assert.equal(correction.前案, drafts[i - 1])
        assert.ok(correction.指摘.includes(reasons[i - 1]))
      }
      assert.deepEqual(held.quality, history.rounds.at(-1)!.checks)
      assert.equal(held.quality[1].reason, reasons.at(-1))
      assert.equal(job.results.length, 0)
      assert.doesNotMatch(JSON.stringify(state), /未納品案/)
    },
  )
}

test('修正の通信失敗は再送せず、直近の判定と前回の納品・比較入力を保持する', async (t) => {
  const revise = { status: 'revise', reason: '単位を直してください' }
  const remaining = { status: 'revise', reason: '日付の表記を直してください' }
  const { db, send, calls } = await fixture(
    t,
    [
      answer('納品済み'),
      answer('保留した初稿'),
      answer('保留した修正版'),
      new Response('非公開の詳細', { status: 503 }),
    ],
    [pass, pass, revise, pass, pass, remaining],
  )
  const target = await commissionWithInput(send)
  await send({ action: 'plan', target, steps: [steps[0]], model: model.id })
  await seedApproval(db, target)
  const run = (text: string) => send({ action: 'run', target, text }, true)
  const baseline = (await run('納品時の入力')).state
  await assert.rejects(run('未納品の入力'), Invalid)
  const { state, events } = (await db.read())!
  assert.match(events[0].label, /HTTP 503.*自動再送はしていません/)
  assert.doesNotMatch(JSON.stringify({ state, events }), /非公開の詳細/)
  const job = state.assignments[0]
  const held = job.lastQualityHold!
  assert.equal(calls.length, 10)
  assert.equal(JSON.parse(calls.at(-1)!.input!).補足.品質指摘への対応.修正回, 2)
  assert.equal(held.qualityHistory?.stop, 'interrupted')
  assert.equal(held.qualityHistory?.revisions.at(-1)?.outcome, 'failed')
  assert.equal(held.qualityHistory?.rounds.length, 2)
  assert.equal(held.quality[1].reason, remaining.reason)
  assert.equal(state.active, undefined)
  assert.deepEqual(job.results, baseline.assignments[0].results)
  assert.deepEqual(state.portfolioInputs, baseline.portfolioInputs)
  assert.doesNotMatch(JSON.stringify(state), /未納品の入力|保留した初稿|保留した修正版/)
})

test('純粋な創作はAIリツだけが確認し、要照合の事実が混入した成果は納品せず両方の記録に判断理由を残す', async (t) => {
  const factCheck = { required: false, reason: '架空の世界を舞台にした創作で、実在の情報を扱わない。' }
  const story = '空に浮かぶ森で月が歌をうたいました。'
  const factual = '実在の商品の国内シェアは95％です。'
  const redesign = {
    status: 'redesign',
    reason: '実在商品の数値の裏付けが必要なため、事実照合を追加する。',
  }
  const { db, calls, send } = await fixture(
    t,
    [answer(story), answer(factual)],
    [{ status: 'pass', reason: '架空の物語だけで依頼条件を満たす。' }, redesign],
  )
  const target = (await send({ action: 'commission', text: '短い童話を創作して' })).state.assignments[0].id
  await send({ action: 'outcome', target, text: '架空の童話' })
  await send({ action: 'rules', target, text: '現実の情報は含めない' })
  await send({
    action: 'source',
    target,
    index: 0,
    source: { ...manual, name: 'お題', scope: 'テーマのみ' },
  })
  const design = await send({
    action: 'plan',
    target,
    model: model.id,
    steps: [{ role: '作家', instruction: '童話を創作する' }],
  })
  const employees = await db.directory.list()
  await db.change(crypto.randomUUID(), design.seq, (state) => {
    const proposal = structuredClone(state!)
    proposal.assignments[0].factCheck = factCheck
    return approvalEntry(proposal, target, employees)
  })

  const run = (text: string) => send({ action: 'run', target, text }, true)
  const first = (await run('空の森')).state
  const result = first.assignments[0].results[0]
  assert.deepEqual(result.factCheck, factCheck)
  assert.equal(result.steps[0].output, story)
  assert.deepEqual(
    result.quality?.map((q) => [q.agent.name, q.status]),
    [['AIリツ', 'pass']],
  )
  await assert.rejects(run('森のお店'), /品質確認で納品を保留/)
  const { state } = (await db.read())!
  const held = state.assignments[0].lastQualityHold
  assert.deepEqual(held?.factCheck, factCheck)
  assert.deepEqual(
    held?.quality.map(({ status, reason }) => ({ status, reason })),
    [{ status: 'revise', reason: redesign.reason }],
  )
  assert.equal(held?.quality[0].correction, 'design')
  assert.equal(held?.qualityHistory?.stop, 'unavailable')
  assert.equal(
    held?.quality[0].agent.employeeId,
    await db.directory.resolve('platform', '独立レビュー担当'),
  )
  assert.equal(held?.quality[0].agent.state, 'released')
  assert.deepEqual(state.assignments[0].results, [result])
  assert.deepEqual(state.portfolioInputs, first.portfolioInputs)
  assert.ok(!JSON.stringify(state).includes(factual))
  assert.deepEqual(
    calls.map((c) => c.active?.role),
    ['作家', '独立レビュー担当', '作家', '独立レビュー担当'],
  )
  const review = JSON.parse(calls[3].input!).品質確認
  assert.deepEqual(review.事実照合計画, factCheck)
  assert.equal(review.確認対象, factual)
  assert.match(calls[3].instructions!, /事実照合を省略.*AIシオリ.*redesign/)
})

test('共通確認の片方だけが要修正・根拠不足なら指摘を残し、前回の成果物と比較入力は次の合格まで保持する', async (t) => {
  const revise = { status: 'revise', reason: '対象の日付を修正してください' }
  const insufficient = { status: 'insufficient', reason: '比較元の台帳が不足しています' }
  const { db, send, calls } = await fixture(
    t,
    ['初回の成果', '修正待ちの成果', '修正待ちの成果', '資料待ちの成果', '修正後の成果'].map(answer),
    [pass, pass, revise, pass, pass, insufficient, pass, pass],
  )
  const target = await commissionWithInput(send)
  await send({ action: 'plan', target, steps: [steps[0]], model: model.id })
  await seedApproval(db, target)
  const run = (text: string) => send({ action: 'run', target, text }, true)
  const baseline = (await run('初回の入力')).state
  assert.equal(baseline.portfolioInputs?.[target].text, '初回の入力')
  assert.equal(baseline.assignments[0].results[0].steps[0].output, '初回の成果')
  for (const { expected, stop } of [
    { expected: [revise, pass], stop: 'unchanged' },
    { expected: [pass, insufficient], stop: 'input' },
  ]) {
    const before = calls.length
    await assert.rejects(run('未納品の入力'), /品質確認で納品を保留/)
    const { state } = (await db.read())!
    const job = state.assignments[0]
    assert.equal(state.active, undefined)
    assert.deepEqual(job.results, baseline.assignments[0].results)
    assert.deepEqual(state.portfolioInputs, baseline.portfolioInputs)
    assert.deepEqual(
      job.lastQualityHold?.quality.map(({ status, reason }) => ({ status, reason })),
      expected,
    )
    assert.equal(job.lastQualityHold?.qualityHistory?.stop, stop)
    assert.equal(calls.length - before, stop === 'unchanged' ? 4 : 3)
    assert.doesNotMatch(JSON.stringify(state), /未納品の入力|修正待ちの成果|資料待ちの成果/)
  }
  const reviews = calls.filter((c) => c.active?.role === '独立レビュー担当')
  assert.doesNotMatch(reviews[1].input!, /対象の日付を修正してください/)
  const fixed = (await run('修正後の入力')).state
  assert.equal(fixed.assignments[0].lastQualityHold, undefined)
  assert.equal(fixed.assignments[0].results.length, 2)
  assert.equal(fixed.assignments[0].results[0].steps[0].output, '修正後の成果')
  assert.equal(fixed.portfolioInputs?.[target].text, '修正後の入力')
})

test('設計と実行は別の承認対象モデルを選べる。未登録の実行モデルなら設計前に止める', async (t) => {
  const { db, calls, send } = await fixture(t, [
    answer(JSON.stringify(designed)),
    answer('確認結果'),
    answer('要約'),
  ])
  const target = await commissionWithInput(send)
  const design = { action: 'design', target, model: model.id } as const
  await assert.rejects(send({ ...design, executionModel: api.id }, true), Invalid)
  assert.equal(calls.length, 0)
  const saved = await send({ ...design, executionModel: 'other' }, true)
  assert.equal(saved.state.assignments[0].model, 'other')
  assert.equal(saved.state.assignments[0].approved, false)
  await seedApproval(db, target)
  await send({ action: 'run', target, text: '入力' }, true)
  assert.deepEqual(
    calls.map((c) => c.url),
    [model.url, ...Array(steps.length + 2).fill('https://other.invalid/chat')],
  )
})

test('連絡官は旧設定を拒否し、テキストでも音声と共通の口調で短く返す', async (t) => {
  const { calls, send } = await fixture(t, [answer('回答')])
  const chat = { action: 'chat', text: '相談です', model: model.id } as const
  const legacy = { ...chat, profile: { voice: 'shida', style: 'ゆっくり', persona: '別の人格' } }
  await assert.rejects(send(legacy, true), Invalid)
  assert.equal(calls.length, 0)
  const result = await send(chat, true)
  assert.ok(calls[0].instructions?.startsWith(hayatoInstructions))
  assert.match(calls[0].instructions!, /AIハヤト/)
  assert.match(calls[0].instructions!, /気心の知れた同僚/)
  assert.match(calls[0].instructions!, /一人称は「僕」.*常体を基本.*丁寧な応対を求めたときは「です・ます」/)
  assert.match(calls[0].instructions!, /1〜2文/)
  assert.match(calls[0].instructions!, /相槌/)
  assert.match(calls[0].instructions!, /一言/)
  assert.doesNotMatch(calls[0].instructions!, /友達|フランク|早口|歯切れよく|別の人格/)
  assert.match(calls[0].instructions!, /少年探偵/)
  assert.doesNotMatch(calls[0].instructions!, /アニメ声|地声の芯|問いかけの語尾|短い間を置き/)
  assert.doesNotMatch(JSON.stringify(result), /1〜2文|別の人格/)
})

test('VIVANTの案内は初回も過去の誤答がある相談でもシステム指示として渡し、返答はLLMに任せる', async (t) => {
  const previous = 'VIVANTが何か確認できません。'
  const { db, calls, send } = await fixture(t, [answer(previous), answer('モデルが訂正した回答')])
  const chat = { action: 'chat', text: 'このvivantってなに？', model: model.id, memoryEpoch: 0 } as const
  await send(chat, true)
  const result = await send({ ...chat, text: 'ここで何ができるの？' }, true)
  assert.equal(calls.length, 2)
  for (const call of calls) {
    const instructions = call.instructions!
    assert.match(instructions, /VIVANT.*仕事に合わせてAIのチーム/)
    assert.match(instructions, /作戦室.*ハヤトに相談/)
    assert.match(instructions, /新しい会話.*業務を委託/)
    assert.match(instructions, /定例6件.*スレッド.*標準設計.*承認済み/)
    assert.match(instructions, /公式表からモデル情報のみ.*配備名.*Entra ID.*別途有効化/)
    assert.match(instructions, /Responses APIのWeb検索/)
    assert.match(instructions, /承認.*チームを生成して実行.*回収/)
    assert.match(instructions, /過去の回答.*優先/)
    assert.ok(!instructions.includes(previous))
  }
  assert.equal(JSON.parse(calls[0].input!).相談, chat.text)
  assert.ok(calls[1].input?.includes(previous))
  assert.deepEqual(result.state.chat, [])
  assert.equal((await db.memory.read(liaisonScope(chat))).entries.at(-1)?.text, 'モデルが訂正した回答')
  assert.deepEqual(result.state.assignments, [])
})

test('連絡官の会話は全体・業務・モデルで分離し、処理中や完了後の重複送信を防ぐ', async (t) => {
  const { db, send, calls } = await fixture(
    t,
    ['最初の回答', '別モデル', '業務内の回答', '続き'].map(answer),
  )
  const chat = { action: 'chat', text: '全体の相談', model: model.id } as const
  await assert.rejects(send(chat), /外部送信/)
  const requestId = crypto.randomUUID()
  const start = await send(commission, false, requestId)
  assert.deepEqual(await send(chat, true, requestId), start)
  assert.equal(calls.length, 0)
  const id = crypto.randomUUID()
  const first = apply(db, chat, id, start.seq, true)
  await assert.rejects(apply(db, chat, id, start.seq, true), Invalid)
  const saved = await first
  assert.deepEqual(await send(chat, true, id), saved)
  await send({ ...chat, text: 'モデル変更', model: 'other' }, true)
  const target = start.state.assignments[0].id
  await send({ ...chat, target, text: '業務の相談' }, true)
  const last = await send({ ...chat, text: '全体の続き' }, true)
  assert.equal(calls.length, 4)
  assert.deepEqual(JSON.parse(calls[1].input!).会話, [])
  assert.deepEqual(JSON.parse(calls[2].input!).会話, [])
  assert.deepEqual(JSON.parse(calls[3].input!).会話, saved.state.chat)
  assert.equal(last.state.chat.length, 3)
  assert.equal(last.state.assignments[0].discussion[0].answer, '業務内の回答')
})

test('不正な設計案や途中の失敗で実行枠を解放し、部分成果を保存しない。再試行は別の依頼で行う', async (t) => {
  const { db, calls, send } = await fixture(t, [
    answer('[]'),
    answer('作業中の成果'),
    new Response('非公開のエラー', { status: 503 }),
    answer('再試行'),
    answer('完了'),
  ])
  const target = await commissionWithInput(send)
  await send({ action: 'plan', target, steps, model: model.id })
  await assert.rejects(send({ action: 'design', target, model: model.id }, true), /形式/)
  assert.deepEqual((await db.read())!.state.assignments[0].steps, steps)
  await seedApproval(db, target)
  const run = { action: 'run', target, text: '資料' } as const
  const id = crypto.randomUUID()
  await assert.rejects(send(run, true, id), Invalid)
  const failed = (await db.read())!
  assert.equal(failed.events[0].action, 'failed')
  assert.match(failed.events[0].label, /HTTP 503.*自動再送はしていません/)
  assert.equal(failed.state.active, undefined)
  assert.deepEqual(failed.state.assignments[0].results, [])
  assert.doesNotMatch(JSON.stringify(failed), /非公開のエラー|作業中の成果/)
  assert.deepEqual(await send(run, true, id), failed)
  assert.equal(calls.length, 3)
  const retried = await send(run, true)
  assert.equal(retried.state.assignments[0].results[0].steps[1].output, '完了')
})

test('再起動時に中断した予約を回収し、再送されても処理をやり直さない', async (t) => {
  const { db, send, calls } = await fixture(t, [])
  const id = crypto.randomUUID()
  const active = {
    id,
    target: 'secretary',
    role: 'AI連絡官',
    action: 'chat',
    since: new Date().toISOString(),
  }
  const reserved = await db.change(id, 1, (state) => ({
    state: { ...state!, active },
    event: { action: 'begin', target: active.target, actor: 'VIVANT', label: '開始' },
  }))
  await assert.rejects(send(commission), /処理中/)
  const restored = await db.change('recovery', reserved.seq, (state) => recover(state!))
  assert.equal(restored.events[0].action, 'interrupted')
  assert.equal(restored.events[0].target, active.target)
  assert.deepEqual(restored.state, initial().state)
  assert.deepEqual(await send({ action: 'chat', text: '相談', model: model.id }, true, id), restored)
  assert.equal(calls.length, 0)
  assert.equal((await send(commission)).state.assignments.length, 1)
})

test('連絡官との対話で情報源を見つけても、モデルから指定された接続先や承認を採用しない', async (t) => {
  const response = JSON.stringify({
    brief: '在庫の差異を確認',
    outcome: '差異一覧',
    rules: '',
    sources: [connected],
    approved: true,
    model: 'writer',
  })
  const { send } = await fixture(t, [
    answer('どの台帳を参照しますか？'),
    answer(response),
    answer('承認条件はありますか？'),
    answer(
      JSON.stringify({ brief: '変更不可', outcome: '別の成果', rules: '社内確認を行う', sources: [] }),
    ),
  ])
  const model = 'writer'
  await send({ action: 'chat', model, text: '在庫の差異を知りたい' }, true)
  const start = await send({ action: 'intake', model }, true)
  const job = start.state.assignments[0]
  assert.equal(start.events[0].target, job.id)
  assert.equal(job.approved, false)
  assert.equal(job.model, '')
  assert.equal(job.sources[0].route, 'unknown')
  assert.equal(job.sources[0].endpoint, '')
  assert.equal(job.sources[0].operation, '')
  await send({ action: 'chat', model, text: '社内確認が必要', target: job.id }, true)
  const added = await send({ action: 'intake', model, target: job.id }, true)
  const updated = added.state.assignments[0]
  assert.equal(updated.outcome, '差異一覧')
  assert.equal(updated.rules, '社内確認を行う')
  assert.deepEqual(updated.sources, job.sources)
})

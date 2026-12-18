import assert from 'node:assert/strict'
import child from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { seekAdvice } from './advisors.ts'
import type { Decision } from './advisorRoute.ts'
import { createHandoffs } from './handoff.ts'
import { Conflict, openLedger } from './ledger.ts'
import { createLiveAdvice } from './liveAdvice.ts'
import { liaisonScope, recallMemory } from './memory.ts'
import { apply, initial } from './platform.ts'
import type { Session } from './schema.ts'

// A full design starts separate Python processes for the procedure and the team.
const designWait = { timeout: 15_000 }
const ref = { model: aiTextId, epoch: 0 }
const org = { text: 'approved/gpt-6-luna', voice: 'approved/gpt-live-1', sol: 'approved/gpt-6.1-sol' }
const signal = new AbortController().signal
function pause() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function configure(t: TestContext, organization: object = org) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '/virtual/advisors.json', PATH: '' })
  const read = t.mock.method(fs, 'readFileSync', () =>
    JSON.stringify({
      text: { resource: 'approved', deployment: 'gpt-6-luna' },
      voice: { resource: 'approved', deployment: 'gpt-live-1' },
      organization,
    }),
  )
  try {
    initAIConfig()
  } finally {
    read.mock.restore()
  }
  t.after(() => {
    process.env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
}
const question = '受注から出荷まで一気通貫でチームを再編して'
const input = { 相談: question, 会話: [], 組織情報: undefined }
const propose = (value: string) => JSON.stringify({ action: 'propose', value })
const accept = JSON.stringify({ action: 'accept', value: null })

const plan: Decision = {
  lead: { model: 'astra', effort: 'high' },
  specialists: [
    { role: '業務デザイナー', model: 'sol', effort: 'medium' },
    { role: '組織デザイナー', model: 'primary', effort: 'xhigh' },
  ],
}

test('テキスト、音声、会話からの設計では同じ社員が別の実行を担当し、社員IDは送信しない', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  configure(t)
  await db.change('init', 0, initial)
  const resolve = (role: string) => db.directory.binding('platform', role)
  const { employeeId, agent } = await resolve('業務デザイナー')
  const choice: Decision = { lead: { model: 'primary', effort: 'low' }, specialists: [plan.specialists[0]] }
  async function discuss(channel: 'text' | 'voice') {
    const advice = await seekAdvice(
      choice,
      input,
      channel,
      signal,
      async (selection, instructions, payload) => {
        assert.doesNotMatch(instructions + payload, /employeeId/)
        assert.ok(!(instructions + payload).includes(employeeId))
        assert.ok(!(instructions + payload).includes(agent.name))
        if (selection.model === 'primary') return '相談結果'
        return JSON.parse(payload).draft ? accept : propose('工程案')
      },
      resolve,
    )
    return advice.agents![0]
  }
  const draft = {
    brief: '集計',
    outcome: '一覧',
    timing: '',
    sources: [],
    process: [],
    rules: [],
    open: [],
    next: '',
  }
  const service = createHandoffs(
    db.memory,
    async () =>
      JSON.stringify({
        action: 'update',
        draft,
        design: { process: choice.lead, team: choice.lead },
      }),
    1,
    {
      roster: () => ({ primary: 'Luna' }),
      process: async () => ({
        steps: [{ name: '集計', instruction: '集計する', output: '一覧', independent: false }],
        connections: [],
        review: '確認',
        questions: [],
      }),
      team: async () => ({ roles: [{ role: '集計担当', mission: '集計' }], assignment: [0] }),
    },
    resolve,
  )
  t.after(async () => {
    service.close()
    await db.close()
  })
  const text = await discuss('text')
  const voice = await discuss('voice')
  const scope = liaisonScope(ref)
  await db.memory.append(scope, 0, [
    { role: 'user', text: '集計してほしい', index: 0, session: 'request', source: 'text' },
  ])
  service.schedule(ref, true)
  await t.waitFor(
    async () => assert.equal((await db.memory.read(scope)).design?.stage, 'ready'),
    designWait,
  )
  const [process, team] = (await db.memory.read(scope)).design!.agents!
  assert.equal(process.employeeId, employeeId)
  assert.equal(team.employeeId, (await resolve('組織デザイナー')).employeeId)
  for (const run of [text, voice, process]) assert.deepEqual(run.agent, agent)
  assert.equal(text.employeeId, process.employeeId)
  assert.equal(voice.employeeId, process.employeeId)
  assert.equal(new Set([text.id, voice.id, process.id]).size, 3)
  const context = JSON.stringify((await recallMemory(db.memory, scope, ref.epoch)).設計案)
  assert.match(context, /業務デザイナー/)
  assert.ok(!context.includes(employeeId) && !context.includes(process.id) && !context.includes(agent.name))
})

test('社員IDを確認できない専門担当には問い合わせを送らない', async (t) => {
  configure(t)
  const choice: Decision = { lead: { model: 'primary', effort: 'low' }, specialists: [plan.specialists[0]] }
  const calls: string[] = []
  const advice = await seekAdvice(
    choice,
    input,
    'voice',
    signal,
    async (selection, _instructions, payload) => {
      calls.push(selection.model)
      assert.deepEqual(JSON.parse(payload).未回答, ['業務デザイナー'])
      return '未回答'
    },
    async () => {
      throw Error('停止中')
    },
  )
  assert.deepEqual(calls, ['primary'])
  assert.equal(advice.agents, undefined)
})

test('各担当、最終回答のモデルと推論強度はハヤトが個別に指定し、並列の結果を取りまとめる', async (t) => {
  configure(t, { ...org, astra: 'approved/gpt-6.2-astra' })
  const gate = pause()
  const calls: string[] = []
  const work = seekAdvice(
    plan,
    input,
    'text',
    signal,
    async ({ model, effort }, _system, text, _signal, _limit, schema) => {
      calls.push(model + ' ' + effort)
      const body = JSON.parse(text)
      assert.doesNotMatch(text, /"id"|"turn"|"remaining"|"memory"|"tools"|"agents"/)
      if (model !== 'astra') {
        assert.ok(schema)
        assert.doesNotMatch(text, /専門担当の提案|検討課題/)
        assert.deepEqual(body.今回の担当, ['業務デザイナー', '組織デザイナー'])
        assert.equal(body.相談, question)
        await gate.promise
        const draft = model === 'sol' ? '工程案' : '役割案'
        if (!body.draft) return propose(draft)
        assert.equal(body.draft, draft)
        return model === 'sol' ? accept : JSON.stringify({ action: 'finish', value: '修正した役割案' })
      }
      assert.equal(schema, undefined)
      assert.deepEqual(
        body.専門担当の提案.map((n: { 提案: string }) => n.提案),
        ['工程案', '修正した役割案'],
      )
      return '統合案'
    },
  )
  try {
    await t.waitFor(() => assert.deepEqual(calls.toSorted(), ['primary xhigh', 'sol medium']), {
      timeout: 6000,
    })
  } finally {
    // Always release both workers, even if the parallelism assertion fails.
    gate.resolve()
  }
  const result = await work
  assert.equal(result.answer, '統合案')
  assert.match(result.label!, /業務デザイナー.*Sol.*組織デザイナー.*Luna.*ハヤト.*Astra/)
  assert.deepEqual(calls.slice(0, 4).sort(), ['primary xhigh', 'primary xhigh', 'sol medium', 'sol medium'])
  assert.equal(calls[4], 'astra high')
  assert.equal(new Set(result.agents?.map((a) => a.id)).size, 2)
  for (const agent of result.agents!) {
    assert.equal(agent.state, 'released')
    assert.equal(agent.outcome, 'completed')
    assert.equal(agent.turns, 2)
    assert.deepEqual(agent.tools, agent.role === '業務デザイナー' ? ['validate'] : ['validate', 'validate'])
  }
})

test('即答、担当なしでのモデル変更、一部失敗を区別する', async (t) => {
  configure(t, { ...org, astra: 'approved/gpt-6.2-astra' })
  const direct: Decision = {
    lead: { model: 'primary', effort: 'low' },
    specialists: [],
  }
  assert.deepEqual(
    await seekAdvice(direct, input, 'text', signal, async (lead, _system, user) => {
      assert.deepEqual(lead, direct.lead)
      assert.equal(JSON.parse(user).相談, question)
      return 'その案でよさそうですね。'
    }),
    {
      answer: 'その案でよさそうですね。',
    },
  )
  const result = await seekAdvice(
    { ...plan, specialists: [] },
    input,
    'text',
    signal,
    async (selection, system) => {
      assert.deepEqual(selection, plan.lead)
      assert.match(system, /AIハヤト/)
      return '比較結果'
    },
  )
  assert.equal(result.answer, '比較結果')
  const partial = await seekAdvice(plan, input, 'text', signal, async (selection, _system, text) => {
    if (selection.model === 'astra') {
      assert.deepEqual(JSON.parse(text).未回答, ['組織デザイナー'])
      return '暫定回答'
    }
    if (selection.model === 'primary') throw Error()
    return JSON.parse(text).draft ? accept : propose('工程案')
  })
  assert.match(partial.label!, /未回答：組織デザイナー/)
  assert.deepEqual(
    partial.agents?.map((a) => a.outcome),
    ['completed', 'failed'],
  )
  assert.ok(partial.agents?.every((a) => a.state === 'released'))
})

test('音声の専門相談でも案を検証し、修正した内容だけをハヤトに引き継ぐ', async (t) => {
  configure(t)
  const choice: Decision = {
    lead: { model: 'primary', effort: 'low' },
    specialists: [plan.specialists[0]],
  }
  const advice = await seekAdvice(
    choice,
    input,
    'voice',
    signal,
    async (selection, _system, text, _signal, limit, schema) => {
      const body = JSON.parse(text)
      if (selection.model === 'primary') {
        assert.equal(schema, undefined)
        assert.doesNotMatch(text, /仮案|要修正/)
        assert.deepEqual(body.専門担当の提案, [{ 担当: '業務デザイナー', 提案: '検証後の提案' }])
        return '検討しました。'
      }
      assert.equal(limit, 2048)
      if (!body.draft) return propose('仮案')
      if (!body.observations) return JSON.stringify({ action: 'revise', value: '要修正' })
      assert.deepEqual(body.observations, ['要修正'])
      return JSON.stringify({ action: 'finish', value: '検証後の提案' })
    },
  )
  assert.equal(advice.answer, '検討しました。')
  assert.equal(advice.agents?.[0].turns, 3)
  assert.equal(advice.agents?.[0].outcome, 'completed')
})

test('通話を切ると招集した全員の推論を中断し、最終回答を要求しない', async (t) => {
  configure(t)
  const controller = new AbortController()
  const pending: AbortSignal[] = []
  const work = seekAdvice(
    plan,
    input,
    'voice',
    controller.signal,
    async (_selection, _system, _text, signal) => {
      pending.push(signal)
      return new Promise<string>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('中断')), { once: true }),
      )
    },
  )
  try {
    await t.waitFor(() => assert.equal(pending.length, 2), { timeout: 6000 })
  } finally {
    controller.abort()
  }
  await assert.rejects(work, { name: 'AbortError' })
  assert.equal(pending.length, 2)
  assert.ok(pending.every((s) => s.aborted))
})

test('担当のみに関連抜粋を渡し、回答を元の記憶に一度保存。業務と権限はそのまま', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  configure(t)
  let data = await db.change('init', 0, initial)
  for (const text of ['在庫照合', '無関係な経費精算'])
    data = await apply(db, { action: 'commission', text }, crypto.randomUUID(), data.seq, false)
  const target = data.state.assignments[1].id
  data = await apply(
    db,
    { action: 'outcome', text: '在庫差異の一覧', target },
    crypto.randomUUID(),
    data.seq,
    false,
  )
  await db.memory.append(liaisonScope({ ...ref, target }), 0, [
    { role: 'user', text: '他の相談内の発言', index: 0, session: 'other', source: 'voice' },
  ])
  const calls: string[] = []
  t.mock.method(
    child,
    'execFile',
    (_f: string, _a: string[], _o: object, done: (err: null, text: string) => void) =>
      done(null, 'example-credential'),
  )
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const { model, input, text } = JSON.parse(String(options.body))
    calls.push(model)
    assert.doesNotMatch(input, /他の相談内の発言/)
    if (text && text.format.name !== 'vivant_agent') {
      assert.equal(text.format.type, 'json_schema')
      assert.equal(text.format.strict, true)
      assert.equal(model, 'gpt-6-luna')
      assert.doesNotMatch(input, /台帳版|在庫差異の一覧|無関係な経費精算/)
    } else if (model === 'gpt-6.1-sol') {
      assert.equal(text.format.strict, true)
      assert.deepEqual(
        text.format.schema.properties.action.enum,
        JSON.parse(input).draft ? ['accept', 'finish', 'revise'] : ['propose'],
      )
      assert.doesNotMatch(input, /無関係な経費精算|台帳版/)
      assert.match(input, /在庫差異の一覧/)
    } else {
      assert.match(input, /作業用メモ/)
      assert.match(input, /台帳版/)
    }
    return Response.json({
      output: [
        {
          role: 'assistant',
          type: 'message',
          content: [
            {
              type: 'output_text',
              text:
                text && text.format.name !== 'vivant_agent'
                  ? JSON.stringify({
                      lead: { model: 'primary', effort: 'low' },
                      specialists: [plan.specialists[0]],
                    })
                  : model === 'gpt-6.1-sol'
                    ? JSON.parse(input).draft
                      ? accept
                      : propose('作業用メモ')
                    : '最終回答',
            },
          ],
        },
      ],
    })
  })
  const requestId = crypto.randomUUID()
  const ask = () =>
    apply(
      db,
      { action: 'chat', text: '在庫照合の要件を整理して', model: aiTextId, memoryEpoch: 0 },
      requestId,
      data.seq,
      true,
    )
  const result = await ask()
  await ask()
  assert.deepEqual(calls, ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.1-sol', 'gpt-6-luna'])
  assert.deepEqual(result.state.assignments, data.state.assignments)
  assert.equal(result.state.active, undefined)
  assert.deepEqual(result.state.chat, [])
  assert.doesNotMatch(JSON.stringify(result), /作業用メモ|在庫照合の要件を整理して|最終回答/)
  const view = await db.memory.read(liaisonScope(ref), 10)
  assert.equal(view.entries[0].advice, undefined)
  assert.equal(view.entries[1].session, requestId)
  assert.match(view.entries[1].advice!, /業務デザイナー.*Sol/)
  assert.deepEqual(
    view.entries.map((e) => e.text),
    ['在庫照合の要件を整理して', '最終回答'],
  )
})

test('通話の照会権限は一つの相談と世代に限定し、重複や混線、消去後の回答を拒否', async (t) => {
  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  await db.change('init', 0, initial)
  configure(t)
  const pending = pause()
  const started = pause()
  let calls = 0
  const service = createLiveAdvice(
    db,
    async (_plan, _payload, channel, _signal, _ask, resolve) => {
      calls++
      assert.equal(channel, 'voice')
      started.resolve()
      const employee = await resolve?.('分析担当')
      assert.ok(employee)
      assert.deepEqual(employee, await db.directory.binding('platform', '分析担当'))
      await pending.promise
      return { label: '分析担当', answer: '遅れの要因です。' }
    },
    async (_model, payload, channel) => {
      assert.equal(channel, 'voice')
      assert.equal(payload.相談, '報告が遅れた原因は？')
      return { ...plan, lead: { model: 'sol', effort: 'high' }, specialists: [] }
    },
  )
  assert.equal(service.issue({ ...ref, model: 'other' }), undefined)
  const token = service.issue(ref)!
  assert.ok(token)
  const request = { ...ref, query: '報告が遅れた原因は？', requestId: crypto.randomUUID() }
  for (const invalid of [
    { target: 'other' },
    { model: 'other' },
    { epoch: 1 },
    { query: 'x'.repeat(2001) },
  ])
    assert.equal(await service.lookup(token, { ...request, ...invalid }, signal), undefined)
  assert.equal(await service.lookup('invalid', request, signal), undefined)
  const result = service.lookup(token, request, signal)
  await started.promise
  assert.equal(await service.lookup(token, request, signal), undefined)
  await db.memory.clear(liaisonScope(ref), 0)
  pending.resolve()
  assert.equal(await result, undefined)
  assert.equal(await service.lookup(token, request, signal), undefined)
  await assert.rejects(
    service.lookup(token, { ...request, requestId: crypto.randomUUID() }, signal),
    Conflict,
  )
  assert.equal(calls, 1)
})

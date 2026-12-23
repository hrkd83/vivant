import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import type { Context, Decision } from './advisorRoute.ts'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { planVoiceTurn } from './voiceRoute.ts'
import { voiceAdviceIssue } from './voiceDiagnostics.ts'

const grant = { text: 'testing/gpt-6-luna', voice: 'testing/gpt-live-1' }
const all = { ...grant, sol: 'testing/gpt-6.1-sol' }
const light: Decision = { lead: { model: 'primary', effort: 'low' }, specialists: [] }
const deep: Decision = { lead: { model: 'sol', effort: 'high' }, specialists: [] }
const team: Decision = {
  lead: light.lead,
  specialists: [
    { role: '組織デザイナー', model: 'sol', effort: 'high' },
    { role: '分析担当', model: 'primary', effort: 'medium' },
  ],
}
const reply = { action: 'reply', answer: '企画会議は午前10時からです。', plan: null }
const wait = { action: 'wait', answer: '', plan: null }
const consult = { action: 'consult', answer: '', plan: team }
const input: Context = { 相談: '何時から？', 会話: [], 組織情報: undefined }

function configure(t: TestContext, organization: object = all) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '/virtual/voice.json', PATH: '' })
  t.after(() => {
    process.env.VIVANT_AI_CONFIG = ''
    initAIConfig()
  })
  const read = t.mock.method(fs, 'readFileSync', () =>
    JSON.stringify({
      text: { resource: 'testing', deployment: 'gpt-6-luna' },
      voice: { resource: 'testing', deployment: 'gpt-live-1' },
      organization,
    }),
  )
  try {
    initAIConfig()
  } finally {
    read.mock.restore()
  }
}

test('専門モデル未設定でも、許可済みの通話でLunaが発話判断と即答を一度に行う', async (t) => {
  configure(t, grant)
  const cli = t.mock.method(
    childProcess,
    'execFile',
    (
      _file: string,
      _args: string[],
      _options: object,
      done: (error: Error | null, token: string) => void,
    ) => done(null, 'test-credential'),
  )
  const send = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    assert.equal(body.model, 'gpt-6-luna')
    assert.equal(body.store, false)
    assert.equal(body.reasoning.effort, 'low')
    assert.match(body.instructions, /AIハヤト/)
    assert.match(body.instructions, /VIVANT/)
    assert.match(body.instructions, /相槌/)
    assert.match(body.instructions, /直近の発言や台帳、現行仕様に答えがあれば.*必ず reply/)
    assert.match(body.instructions, /wait は無言で終了/)
    assert.match(body.instructions, /審議要確認.*会議の処理でエラー/)
    assert.doesNotMatch(body.instructions, /追加で確認すべき事実がなければ wait/)
    assert.equal(body.text.format.name, 'hayato_voice_turn')
    assert.equal(body.text.format.strict, true)
    const schema = body.text.format.schema
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required, ['action', 'answer', 'plan'])
    assert.deepEqual(schema.properties.action.enum, ['reply', 'wait'])
    assert.doesNotMatch(body.input, /除外/)
    assert.match(body.input, /午前10時/)
    assert.match(body.input, /企画会議/)
    assert.match(body.input, /委託業務/)
    return Response.json({
      status: 'completed',
      output: [
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: JSON.stringify(reply) }],
        },
      ],
    })
  })
  const scoped = {
    ...input,
    組織情報: {
      相談中の業務: '企画会議',
      根拠: ['午前10時'],
      台帳: { 委託業務: 1 },
      extra: '除外',
    },
    記憶: {
      引き継ぎメモ: undefined,
      直近の発言: [{ role: 'user' as const, source: 'voice' as const, text: '前回の議題', extra: '除外' }],
      private: '除外',
    },
    url: '除外',
  }
  assert.deepEqual(await planVoiceTurn(aiTextId, scoped, t.signal), { ...reply, plan: light })
  assert.equal(send.mock.callCount(), 1)
  assert.equal(cli.mock.callCount(), 1)
  await assert.rejects(planVoiceTurn(aiTextId, scoped, t.signal, async () => JSON.stringify(consult)))
})

test('登録の範囲と個別の受託分を言い直しやフィラーを挟んでも正しく区別する', async (t) => {
  configure(t)
  const jobs = ['価格改定', '月報作成', '資料の確認', '提案会議', '棚卸', '受け付け']
  const ledger = {
    対象: '全体',
    集計: { 委託業務: 6, 標準定例: 6, 個別委託: 0 },
    業務: jobs.map((依頼) => ({ 依頼, 区分: '標準定例', 状態: '審議要確認' })),
    省略件数: 0,
  }
  const ask = (相談: string, 台帳: object = ledger) =>
    planVoiceTurn(
      aiTextId,
      { ...input, 相談, 組織情報: { 台帳, 根拠: [], 相談中の業務: undefined } },
      t.signal,
      async () => assert.fail('単純な登録一覧を再推論しません'),
    )
  for (const query of [
    'さ、今なんか、このビヴァンの中に定義されている業務、なんか委託を受けている業務って何があるか調べてくれる',
    'に定義されている業務、委託を受けている業務って何があるか調べてくれる？',
    'ねえ、今このVivanの中未定義されている業務、なんか委託を受けている業務って何があるか調べてくれる',
    'いま、ヴィヴァンに登録してある仕事は何があるの？',
    'このVIVANTで定義済みの業務一覧を教えてください。',
    '業務ってどんなものが登録されていますか？',
    'どんな業務を受託していますか？',
  ]) {
    const { answer } = await ask(query)
    assert.match(answer, /標準定例.*6件/)
    assert.match(answer, /個別.*0件/)
    for (const name of jobs) assert.ok(answer.includes(name), query)
    assert.doesNotMatch(answer, /HTTP|422|会議の処理|実行中|確認できなかった/)
  }
  const { answer } = await ask('個別に委託された業務の一覧を教えて')
  assert.match(answer, /個別.*0件/)
  assert.doesNotMatch(answer, /棚卸/)
  assert.equal((await ask('今このビバンに、個別に委託された業務は何件あるの？')).answer, answer)
  assert.match((await ask('業務は全部で何件？')).answer, /標準定例.*6件/)
  const mixed = await ask('個別の委託業務は何がある？', {
    ...ledger,
    集計: { 委託業務: 2, 標準定例: 1, 個別委託: 1 },
    業務: [ledger.業務[0], { 依頼: '架空の検品', 区分: '個別委託' }],
  })
  assert.match(mixed.answer, /個別.*1件.*架空の検品/)
  assert.doesNotMatch(mixed.answer, /価格改定/)
})

test('相槌で発言が分割されても、会議時刻を含む直近の根拠を音声回答に残す', async (t) => {
  configure(t)
  const lines = [
    '明日の星空会議は午後3時半。',
    'うん。',
    'このVivanの中',
    'うん。',
    '業務一覧は？',
    '標準定例だよ。',
    'え',
    'うん。',
    '星空会議の開始時間は？',
  ]
  for (const texts of [lines, [...Array(24).fill('長'.repeat(580)), ...lines], Array(30).fill('え')]) {
    const history = texts.map((text: string, i) => ({
      source: 'voice' as const,
      role: i % 2 ? ('assistant' as const) : ('user' as const),
      text,
      extra: '非公開の情報',
    }))
    const result = await planVoiceTurn(
      aiTextId,
      { ...input, 記憶: { 引き継ぎメモ: undefined, 直近の発言: history } },
      t.signal,
      async (_system, body) => {
        const rows = JSON.parse(body).直近の発言 as { text: string }[]
        assert.ok(rows.length <= 24)
        assert.ok(rows.map((r) => r.text).join('').length <= 2400)
        assert.doesNotMatch(body, /非公開の情報/)
        if (texts.includes(lines[0]))
          assert.deepEqual(
            rows.slice(-lines.length).map((r) => r.text),
            lines,
          )
        return JSON.stringify(reply)
      },
    )
    assert.equal(result.answer, reply.answer)
  }
})

test('同じ音声字幕でも判断はハヤトに任せ、待機・即答・単独の熟考・専門招集を区別する', async (t) => {
  configure(t)
  for (const choice of [wait, reply, { ...consult, plan: deep }, consult]) {
    const judge = t.mock.fn(async () => JSON.stringify(choice))
    const result = await planVoiceTurn(aiTextId, input, t.signal, judge)
    assert.equal(judge.mock.callCount(), 1)
    assert.deepEqual(result, { ...choice, plan: choice.plan ?? light })
  }
})

test('回答待ちの担当をハヤトに伝え、同じ発言への継続・取消・再検討を判断結果に従って扱う', async (t) => {
  configure(t)
  for (const choice of [wait, reply, consult]) {
    const result = await planVoiceTurn(
      aiTextId,
      { ...input, 相談: 'もういいですよ。' },
      t.signal,
      async (instructions, raw) => {
        assert.match(instructions, /Liveだけで答えられる一般的な会話/)
        assert.match(instructions, /専門相談の明示的な取り消しには reply/)
        assert.match(instructions, /元の相談を継続/)
        assert.deepEqual(JSON.parse(raw).回答待ちの担当, ['分析担当'])
        return JSON.stringify(choice)
      },
      ['分析担当'],
    )
    assert.equal(result.action, choice.action)
  }
})

test('担当が空の回答待ちは単独の検討として相槌と取消を判断する', async (t) => {
  configure(t)
  await planVoiceTurn(
    aiTextId,
    { ...input, 相談: 'うん、待ってる。' },
    t.signal,
    async (instructions, raw) => {
      assert.match(instructions, /単独で検討中/)
      assert.match(instructions, /wait で元の相談を継続/)
      assert.match(instructions, /明示的な取り消しには reply/)
      assert.deepEqual(JSON.parse(raw).回答待ちの担当, [])
      return JSON.stringify(wait)
    },
    [],
  )
})

test('進捗の確認は進行中の依頼だけ継続し、終了後は待ち案内を根拠にしない', async (t) => {
  configure(t)
  for (const pending of [[], ['分析担当'], undefined]) {
    const choice = await planVoiceTurn(
      aiTextId,
      { ...input, 相談: '本当に調べてる？' },
      t.signal,
      async (instructions, raw) => {
        assert.match(instructions, /「確認する」「待って」だけの返答はせず/)
        assert.deepEqual(JSON.parse(raw).回答待ちの担当, pending)
        if (pending) {
          assert.match(instructions, /本当に調べてる？.*進捗の確認や催促だけなら wait で元の相談を継続/)
          return JSON.stringify(wait)
        }
        assert.doesNotMatch(instructions, /元の相談を継続/)
        assert.match(instructions, /過去の待ち案内から調査中とは答えません/)
        return JSON.stringify({ ...reply, answer: '進行中の確認はないよ。' })
      },
      pending,
    )
    assert.equal(choice.action, pending ? 'wait' : 'reply')
  }
})

test('完全なJSONだけを受け取り、改行と長めの列挙を理由に回答を捨てない', async (t) => {
  configure(t)
  const answer = '業務名、'.repeat(31) + '\r\n\t最後は検品だよ。'
  const json = JSON.stringify({ ...reply, answer })
  for (const raw of [json, '```json\r\n' + json + '\r\n```']) {
    const choice = await planVoiceTurn(aiTextId, input, t.signal, async () => raw)
    assert.equal(choice.answer, answer.replace('\r\n\t', ' '))
  }
  const limit = '長'.repeat(300)
  const marked = await planVoiceTurn(aiTextId, input, t.signal, async () =>
    JSON.stringify({ ...reply, answer: '回答：明日の星空会議は午後3時半からだよ。' }),
  )
  assert.equal(marked.answer, '明日の星空会議は午後3時半からだよ。')
  assert.equal(
    (
      await planVoiceTurn(aiTextId, input, t.signal, async () =>
        JSON.stringify({ ...reply, answer: limit }),
      )
    ).answer,
    limit,
  )
  for (const [raw, reason] of [
    ['説明文\n' + json, 'json'],
    [json + json, 'json'],
    [JSON.stringify({ ...reply, extra: true }), 'fields'],
    [JSON.stringify({ ...reply, action: 'execute' }), 'action'],
    [JSON.stringify({ ...reply, plan: team }), 'plan'],
    [JSON.stringify({ ...reply, answer: limit + '。' }), 'length'],
    [JSON.stringify({ ...reply, answer: '非公開\u0000' }), 'content'],
    [JSON.stringify({ ...reply, answer: '回答：' }), 'content'],
  ]) {
    await assert.rejects(
      planVoiceTurn(aiTextId, input, t.signal, async () => raw),
      (err: Error) => {
        assert.equal(voiceAdviceIssue(err), 'response')
        assert.equal(err.message, 'ハヤトの通話判断を確認できませんでした。 [' + reason + ']')
        return true
      },
    )
  }
})

test('全体の業務一覧は台帳から読み、明細省略・実行中・条件付きの質問を区別する', async (t) => {
  configure(t)
  const names = ['価格の更新', '目録の整理', '日次の確認', '週次の会議', '記事の発行', '外部接続の提案']
  const ledger = {
    対象: '全体',
    集計: { 委託業務: 6, 標準定例: 6, 個別委託: 0 },
    業務: names.map((依頼) => ({ 依頼, 状態: '実行可能' })),
    省略件数: 0,
  }
  const ask = (相談: string, 台帳: object = ledger, pending?: string[]) =>
    planVoiceTurn(
      aiTextId,
      { ...input, 相談, 組織情報: { 台帳, 根拠: [], 相談中の業務: undefined } },
      t.signal,
      async () => JSON.stringify(reply),
      pending,
    )
  for (const query of [
    'あー、そしたらね、えっと、この今、ビヴァンの、プラットフォーム上に、どういう業務が、実装されているか、ちょっとそれを教えてほ',
    'VIVANTにどんな業務が登録されている？',
    '業務一覧を教えて',
    '登録済みの業務の一覧',
  ]) {
    const result = await ask(query)
    assert.match(result.answer, /標準定例の6件/)
    for (const title of names) assert.ok(result.answer.includes(title))
    assert.doesNotMatch(result.answer, /真偽|実行中|照合/)
  }
  const partial = await ask('業務の一覧', {
    ...ledger,
    業務: [ledger.業務[0], { 依頼: '非表示' }],
    省略件数: 4,
  })
  assert.match(partial.answer, /6件.*一部.*価格の更新/)
  assert.doesNotMatch(partial.answer, /非表示/)
  const empty = await ask('業務の一覧', { ...ledger, 集計: { 委託業務: 0 }, 業務: [] })
  assert.match(empty.answer, /まだない/)
  for (const query of [
    '今どんな業務が実行中？',
    'どんな業務が実装できる？',
    'Vivanの中で未定義の業務は何がある？',
    '業務一覧を消して',
    '業務一覧を教えて、あと稼働状況も',
  ]) {
    assert.equal((await ask(query)).answer, reply.answer)
  }
  assert.equal((await ask('業務一覧', { ...ledger, 対象: '指定業務' })).answer, reply.answer)
  assert.equal((await ask('業務一覧', ledger, [])).answer, reply.answer)
})

test('発話と招集の競合、未許可の選択、途中出力を拒否する', async (t) => {
  configure(t)
  for (const value of [
    false,
    {},
    { ...reply, extra: true },
    { ...reply, action: 'execute' },
    { ...reply, answer: ' ' },
    { ...reply, answer: '不正\0' },
    { ...reply, answer: '長'.repeat(301) },
    { ...reply, plan: team },
    { ...wait, answer: '回答' },
    { ...wait, plan: deep },
    { ...consult, answer: '検討済み' },
    { ...consult, plan: null },
    { ...consult, plan: light },
    { ...consult, plan: { ...team, lead: { model: 'astra', effort: 'low' } } },
    { ...consult, plan: { ...team, lead: { model: 'primary', effort: 'unlimited' } } },
    { ...consult, plan: { ...team, specialists: [team.specialists[0], team.specialists[0]] } },
    { ...consult, plan: { ...team, specialists: [{ ...team.specialists[0], role: '管理者' }] } },
  ]) {
    await assert.rejects(
      planVoiceTurn(aiTextId, input, t.signal, async () => JSON.stringify(value)),
      /通話判断/,
    )
  }
  await assert.rejects(
    planVoiceTurn(aiTextId, input, t.signal, async () => '{"action":'),
    /通話判断/,
  )
})

test('通話の許可先を検証し、未許可・中断時は送らず、中断後の回答を採用しない', async (t) => {
  configure(t)
  const no = async () => assert.fail('呼び出し不可')
  await assert.rejects(planVoiceTurn('other', input, t.signal, no), /この通話/)
  await assert.rejects(planVoiceTurn(aiTextId, input, AbortSignal.abort(), no), { name: 'AbortError' })
  const controller = new AbortController()
  await assert.rejects(
    planVoiceTurn(aiTextId, input, controller.signal, async () => {
      controller.abort()
      return JSON.stringify(reply)
    }),
    { name: 'AbortError' },
  )
})

test('音声の配備を変更した後はテキスト接続が同じでも自動共有しない', async (t) => {
  configure(t, { ...all, voice: 'another/gpt-live-1' })
  await assert.rejects(
    planVoiceTurn(aiTextId, input, t.signal, async () => assert.fail('呼び出し不可')),
    /この通話/,
  )
})

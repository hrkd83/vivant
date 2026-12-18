import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import type { Context, Decision } from './advisorRoute.ts'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { planVoiceTurn } from './voiceRoute.ts'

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
    assert.match(body.instructions, /Vivant/)
    assert.match(body.instructions, /相槌/)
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

test('発話と招集の競合、未許可の選択、途中出力を拒否する', async (t) => {
  configure(t)
  for (const value of [
    false,
    {},
    { ...reply, extra: true },
    { ...reply, action: 'execute' },
    { ...reply, answer: ' ' },
    { ...reply, answer: '不正\0' },
    { ...reply, answer: '長'.repeat(121) },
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

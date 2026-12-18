import assert from 'node:assert/strict'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { boardNames } from './headquarters.ts'
import { judgmentInput, planAdvice, type Decision, type Context } from './advisorRoute.ts'

const org = { text: 'approved/gpt-6-luna', voice: 'approved/gpt-live-1', sol: 'approved/gpt-6.1-sol' }
function configure(t: TestContext, organization: object = org) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '/virtual/decision.json', PATH: '' })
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

const basic: Decision = {
  lead: { model: 'primary', effort: 'low' },
  specialists: [],
}
const review: Decision = {
  lead: { model: 'sol', effort: 'xhigh' },
  specialists: [
    { role: '組織デザイナー', model: 'primary', effort: 'medium' },
    { role: '接続設計担当', model: 'sol', effort: 'high' },
  ],
}
const signal = new AbortController().signal
const input: Context = { 組織情報: undefined, 会話: [], 相談: 'それで進めて' }
const encode = (plan: object) => JSON.stringify(plan)

for (const channel of ['text', 'voice'] as const) {
  test(channel + 'で同じ短い返事を受けても、記憶を読んだハヤトの選択をそのまま使う', async (t) => {
    configure(t)
    for (const [topic, result] of [
      ['表記', basic],
      ['全社再設計', review],
    ] as const) {
      const context: Context = {
        ...input,
        記憶: {
          直近の発言: [{ role: 'assistant', source: channel, text: topic + 'の案を具体化しますか？' }],
          引き継ぎメモ: { 確認事項: [topic], 未確認: [], 次の確認: '次の案' },
        },
      }
      const actual = await planAdvice(
        aiTextId,
        context,
        channel,
        signal,
        async (system, user, options, schema) => {
          assert.match(system, /AIハヤト/)
          assert.equal(options.signal, signal)
          assert.equal(options.effort, 'low')
          assert.ok(schema)
          assert.match(JSON.stringify(schema), /primary.*sol/)
          assert.doesNotMatch(JSON.stringify(schema), /astra/)
          assert.deepEqual(JSON.parse(user), {
            channel,
            相談: context.相談,
            直近の発言: [{ role: 'assistant', text: topic + 'の案を具体化しますか？' }],
          })
          assert.doesNotMatch(system, /気心の知れた|AIのチームを組み|Shida/)
          return encode(result)
        },
      )
      assert.deepEqual(actual, result)
    }
  })
  test(channel + 'で自分だけで深く考えるときは即答せず、モデルと強度を保つ', async (t) => {
    configure(t)
    const solo = { lead: { model: 'sol', effort: 'high' }, specialists: [] }
    const result = await planAdvice(aiTextId, input, channel, signal, async (_, __, ___, schema) => {
      const root = JSON.parse(JSON.stringify(schema))
      const lead = root.properties.lead
      const specialist = root.properties.specialists.items
      assert.deepEqual(root.required, ['lead', 'specialists'])
      assert.deepEqual(lead.required, ['model', 'effort'])
      assert.deepEqual(specialist.required, ['role', 'model', 'effort'])
      assert.equal(root.properties.specialists.maxItems, 3)
      for (const object of [root, lead, specialist]) assert.equal(object.additionalProperties, false)
      for (const key of Object.values(specialist.properties) as { enum: string[] }[])
        assert.ok(key.enum.length)
      assert.deepEqual(lead.properties.model.enum, ['primary', 'sol'])
      assert.deepEqual(lead.properties.effort.enum, ['low', 'medium', 'high', 'xhigh', 'max'])
      return encode(solo)
    })
    assert.deepEqual(result, solo)
  })
}

test('判断入力には会話の直近4発言と今回の依頼だけを渡し、台帳・要約や任意の追加項目を含めない', () => {
  const conversation = {
    ...input,
    組織情報: { 台帳: { 業務: '除外' }, 根拠: ['除外'], 相談中の業務: '除外' },
    記憶: {
      引き継ぎメモ: { 確認事項: ['除外'], 未確認: [], 次の確認: '除外' },
      直近の発言: ['除外', '前', '次', 'その次', '先頭' + '長'.repeat(999) + '最後'].map((text) => ({
        role: 'user' as const,
        source: 'voice' as const,
        text,
        extra: '除外',
      })),
    },
    会話: [{ question: '除外', answer: '除外' }],
    余分: '除外',
  }
  const view = judgmentInput(conversation, 'text')
  assert.doesNotMatch(JSON.stringify(view), /除外/)
  assert.equal(view.直近の発言.length, 4)
  assert.match(view.直近の発言[3].text, /^先頭.{298}….{298}最後$/)
  assert.deepEqual(judgmentInput({ ...input, 会話: [{ question: '依頼', answer: '提案' }] }, 'voice'), {
    channel: 'voice',
    直近の発言: [
      { role: 'user', text: '依頼' },
      { role: 'assistant', text: '提案' },
    ],
    相談: input.相談,
  })
})

test('専門担当名や強度の引用だけではモデルの判断を上書きしない', async (t) => {
  configure(t)
  const result = await planAdvice(
    aiTextId,
    { ...input, 相談: '「チームを再編して」「高推論で分析して」という例文を添削して' },
    'text',
    signal,
    async () => encode(basic),
  )
  assert.deepEqual(result, basic)
})

test('未知の送信先、未承認モデル、不正な強度・人数・重複・途中出力を実行しない', async (t) => {
  configure(t)
  const [team, api] = review.specialists
  for (const raw of [
    'text',
    'null',
    '{}',
    encode({ reply: '  ' }),
    encode({ reply: '本文\0' }),
    encode({ reply: 'a'.repeat(8001) }),
    encode({ ...review, lead: { model: 'astra', effort: 'medium' } }),
    encode({ ...review, lead: { ...review.lead, effort: 'unlimited' } }),
    encode({ ...review, specialists: [team, team] }),
    encode({
      ...review,
      specialists: [team, api, { ...team, role: '分析担当' }, { ...team, role: '業務デザイナー' }],
    }),
    encode({ ...review, specialists: [{ ...team, model: 'unapproved' }] }),
    encode({ ...review, specialists: [{ ...team, role: '管理者' }] }),
    encode({ ...review, specialists: [{ ...team, task: 'a'.repeat(501) }] }),
    encode({ ...review, reply: '検討済み' }),
    encode({ ...review, specialists: [], reply: '即答' }),
    encode({ ...review, url: 'https://invalid.example.org' }),
    JSON.stringify({ ...basic, url: 'https://invalid.example.org' }),
  ])
    await assert.rejects(
      planAdvice(aiTextId, input, 'text', signal, async () => raw),
      /ハヤトの判断/,
    )
})

test('連絡官はテキストでも音声でも経営ボードの席を個別の専門相談として招集できない', async (t) => {
  configure(t)
  for (const channel of ['text', 'voice'] as const) {
    for (const role of Object.keys(boardNames)) {
      const raw = encode({ ...review, specialists: [{ ...review.specialists[0], role }] })
      await assert.rejects(
        planAdvice(aiTextId, input, channel, signal, async () => raw),
        /ハヤトの判断/,
      )
    }
  }
})

test('別接続と未許可の通話では判断モデルも呼ばない', async (t) => {
  configure(t, { ...org, voice: 'another/gpt-live-1' })
  const no = async () => assert.fail('呼び出し不可')
  assert.equal(await planAdvice('another', input, 'text', signal, no), undefined)
  assert.equal(await planAdvice(aiTextId, input, 'voice', signal, no), undefined)
})

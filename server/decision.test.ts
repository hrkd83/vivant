import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import {
  advisorModels,
  configuredDefaults,
  decisionEndpoint,
  initAIConfig,
  organizationAccess,
} from './ai-config.ts'
import { chooseDecision } from './decision.ts'
import { complete, endpoints } from './gateway.ts'

const decision = { resource: 'test-decision', deployment: 'decision-1-1', keyResourceGroup: 'test-group' }
const secret = 'mock-test-credential-for-decision'
const signal = new AbortController().signal
const result = { model: 'microsoft-decision-1.1', answers: { route: { choice: 'return' } } }
const classify = (signal: AbortSignal) =>
  chooseDecision(
    { request: '返品を依頼します。' },
    { route: { instructions: '依頼の種類を選ぶ。', criteria: { return: '返品', other: 'その他' } } },
    signal,
  )

function fixture(t: TestContext) {
  t.mock.property(process, 'env', { VIVANT_AI_CONFIG: '/virtual/ai.json', PATH: '' })
  const run = t.mock.method(
    childProcess,
    'execFile',
    (
      _file: string,
      _args: string[],
      _options: object,
      done: (error: Error | null, stdout: string) => void,
    ) => done(null, secret + '\n'),
  )
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json(result))
  const configure = (data: unknown) => {
    const read = t.mock.method(fs, 'readFileSync', () => JSON.stringify(data))
    try {
      initAIConfig()
    } finally {
      read.mock.restore()
    }
  }
  t.after(() => configure({}))
  return { configure, run, request }
}

test('Decision の設定や一覧表示は外部通信を行わず、LLM・専門担当・組織知識の権限と分離する', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ text: { resource: 'test-text', deployment: 'gpt-6-luna' } })
  assert.equal(decisionEndpoint(), undefined)
  await assert.rejects(classify(signal), /未設定/)
  configure({ decision })
  assert.deepEqual(decisionEndpoint(), { name: 'Microsoft Decision-1.1' })
  assert.deepEqual(endpoints(), [])
  assert.deepEqual(advisorModels(), [])
  assert.deepEqual(organizationAccess(), { model: undefined, voice: false })
  assert.deepEqual(configuredDefaults(), {})
  await assert.rejects(complete('decision', '指示', '相談'), /モデル/)
  assert.equal(run.mock.callCount() + request.mock.callCount(), 0)
})

test('Decision の別ホスト・別配備・認証設定の不足・組織知識の共有を拒否する', (t) => {
  const { configure } = fixture(t)
  configure({ decision })
  for (const invalid of [
    { decision: { ...decision, resource: 'other.example.org' } },
    { decision: { ...decision, url: 'https://other.example.org' } },
    {
      decision: {
        url: 'https://other.example.org/m',
        keyHeader: 'api-key',
        keyEnv: 'VIVANT_APIM_TEST',
        deployment: decision.deployment,
      },
    },
    { decision: { ...decision, deployment: 'gpt-6-luna' } },
    { decision: { ...decision, keyResourceGroup: undefined } },
    { decision, organization: { decision: 'test-decision/decision-1-1' } },
  ]) {
    assert.throws(() => configure(invalid), /接続設定/)
    assert.equal(decisionEndpoint(), undefined)
  }
})

test('Decision の分類では指定した入力と選択肢だけを登録済みの接続先に送る', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ decision, text: { resource: 'test-text', deployment: 'gpt-6-luna' } })
  assert.deepEqual(await classify(signal), { route: 'return' })
  assert.equal(request.mock.callCount(), 1)
  const [url, init] = request.mock.calls[0].arguments
  assert.equal(url, 'https://test-decision.services.ai.azure.com/providers/microsoft/v1/systemone')
  assert.equal(init?.redirect, 'error')
  assert.equal(init?.credentials, 'omit')
  assert.equal(new Headers(init?.headers).get('api-key'), secret)
  assert.equal(run.mock.calls[0].arguments[1]?.[5], decision.resource)
  assert.deepEqual(JSON.parse(String(init?.body)), {
    model: decision.deployment,
    state: { request: '返品を依頼します。' },
    questions: {
      route: {
        type: 'choice',
        instructions: '依頼の種類を選ぶ。',
        criteria: { return: '返品', other: 'その他' },
      },
    },
  })
})

test('Decision のモデル・推論強度は全選択肢を照合してから返し、欠落時は部分採用しない', async (t) => {
  const { configure, request } = fixture(t)
  configure({ decision })
  const answers = { model: { choice: 'primary' }, effort: { choice: 'low' } }
  const choose = () =>
    chooseDecision(
      { example: true },
      {
        model: { instructions: 'モデル', criteria: { primary: '通常', sol: '高推論' } },
        effort: { instructions: '強度', criteria: { low: '低', high: '高' } },
      },
      signal,
    )
  request.mock.mockImplementation(async () => Response.json({ ...result, answers }))
  assert.deepEqual(await choose(), { model: 'primary', effort: 'low' })
  for (const invalid of [
    { model: answers.model },
    { ...answers, model: { choice: 'toString' } },
    { ...answers, effort: { choice: 'other' } },
  ]) {
    request.mock.mockImplementation(async () => Response.json({ ...result, answers: invalid }))
    await assert.rejects(choose(), /応答/)
  }
})

test('Decision の異常・不一致・機密の反射を失敗扱いとし、自動再試行しない', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ decision })
  const responses = [
    () => Response.json({ ...result, answers: { route: { choice: 'unknown' } } }),
    () => Response.json({ ...result, answers: { route: { choice: secret } } }),
    () => Response.json({ ...result, model: 'wrong-model' }),
    () => Response.json({ ...result, status: 'incomplete' }),
    () => Response.json({ ...result, error: secret }),
    () => Response.json({ ...result, extra: 'x'.repeat(65536) }),
    () => new Response(secret, { status: 429 }),
    () => new Response(secret),
    () => {
      throw Error(secret)
    },
  ]
  for (const respond of responses) {
    request.mock.mockImplementation(async () => respond())
    await assert.rejects(
      classify(signal),
      (e: Error) => e.message.includes('Decision') && !e.message.includes(secret),
    )
  }
  run.mock.mockImplementation(() => {
    throw Error(secret)
  })
  await assert.rejects(
    classify(signal),
    (e: Error) => e.message.includes('認証') && !e.message.includes(secret),
  )
  assert.equal(request.mock.callCount(), responses.length)
})

test('Decision は認証前や認証中の中断を尊重し、送信を行わない', async (t) => {
  const { configure, run, request } = fixture(t)
  configure({ decision })
  await assert.rejects(classify(AbortSignal.abort()))
  assert.equal(run.mock.callCount(), 0)
  const controller = new AbortController()
  const pending = classify(controller.signal)
  controller.abort()
  await assert.rejects(pending)
  assert.equal(run.mock.callCount(), 1)
  assert.equal(request.mock.callCount(), 0)
})

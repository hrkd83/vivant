import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { TurnInput } from './agentTypes.ts'
import { agentTurn } from './agentModel.ts'

const writer = {
  id: 'model',
  name: '作成',
  protocol: 'LLM',
  model: 'writer',
  url: 'https://model.invalid/chat',
}
const input: TurnInput = {
  task: {
    業務: { 依頼: '一覧を作る' },
    担当: { role: '編集', instruction: '読み取ってまとめる' },
    今回の入力: '商品A',
    前工程: '見直し依頼',
    参照資料: [],
    secrets: '別の業務',
  },
  memory: ['以前の一覧'],
  observations: [],
  turn: 1,
  remaining: 3,
  tools: ['search', 'inspect'],
}
const signal = AbortSignal.timeout(60000)

function mock(t: TestContext, replies: string[]) {
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([writer]) })
  return t.mock.method(globalThis, 'fetch', async () => {
    const content = replies.shift()
    return content
      ? Response.json({ choices: [{ message: { role: 'assistant', content } }] })
      : Response.error()
  })
}

test('任意の外部モデルにも担当の記憶・直前の成果と使用可能なツールだけを提示し、旧形式の本文も受け取れる', async (t) => {
  const request = mock(t, ['{"action":"inspect","value":""}', '本文'])
  assert.deepEqual(await agentTurn(writer.id, input, signal), { action: 'inspect', query: '' })
  const observation = { ...input, observations: ['正しい表記は商品A'], turn: 2, remaining: 1 }
  assert.deepEqual(await agentTurn(writer.id, observation, signal), { action: 'finish', value: '本文' })
  const [url, opts] = request.mock.calls[1].arguments
  assert.equal(url, writer.url)
  const body = JSON.parse(String(opts?.body))
  assert.equal(body.text, undefined)
  assert.equal(body.tools, undefined)
  assert.doesNotMatch(body.messages[0].content, /search|inspect/)
  const sent = JSON.parse(body.messages[1].content)
  assert.equal(sent.secrets, undefined)
  assert.deepEqual(sent.memory, input.memory)
  assert.deepEqual(sent.observations, observation.observations)
  assert.equal(sent.前工程, '見直し依頼')
})

test('外部操作・許可外のツール・上限超過・権限の追加を含む応答を拒否し、障害時に再送しない', async (t) => {
  const invalid = [
    { action: 'send', value: '送信' },
    { action: 'search', value: ' ' },
    { action: 'inspect', value: 'https://outside.invalid' },
    { action: 'inspect', value: 'x'.repeat(61) },
    { action: 'inspect', value: '原文', endpoint: 'local' },
    { action: 'finish', value: '回答', approved: true },
    { action: 'accept', value: null },
  ]
  const request = mock(t, [
    ...invalid.map((value) => JSON.stringify(value)),
    '{"action":"inspect","value":',
    '{"action":"search","value":"未許可"}',
    '{"action":"inspect","value":"上限"}',
  ])
  for (const _ of invalid) await assert.rejects(agentTurn(writer.id, input, signal))
  await assert.rejects(agentTurn(writer.id, input, signal))
  await assert.rejects(agentTurn(writer.id, { ...input, tools: [] }, signal))
  await assert.rejects(agentTurn(writer.id, { ...input, remaining: 0, draft: '案' }, signal))
  await assert.rejects(agentTurn(writer.id, input, signal))
  await assert.rejects(agentTurn(writer.id, input, AbortSignal.abort()))
  assert.equal(request.mock.callCount(), invalid.length + 4)
})

test('標準プロトコルの外部モデルへの実行依頼にも担当のキャンセルを伝える', async (t) => {
  const request = mock(t, ['未完了', '未送信'])
  const controller = new AbortController()
  const pending = agentTurn('model', input, controller.signal)
  controller.abort()
  await assert.rejects(pending)
  assert.equal(request.mock.calls[0].arguments[1]?.signal?.aborted, true)
  assert.equal(request.mock.callCount(), 1)
})

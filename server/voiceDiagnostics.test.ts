import assert from 'node:assert/strict'
import test from 'node:test'
import { ModelError, piiRejection } from './model.ts'
import { logVoiceAdviceFailure, voiceAdviceIssue } from './voiceDiagnostics.ts'

test('通話相談の診断には分類、発話番号、所要時間だけを記録する', (t) => {
  const log = t.mock.method(console, 'error', () => {})
  t.mock.method(performance, 'now', () => 150.6)
  const cases = [
    [new ModelError('モデルの接続先が HTTP 422 を返しました。'), 'model-http-422', 'request'],
    [new ModelError(piiRejection), 'model-http-422', 'request'],
    [new ModelError('モデルの接続先が HTTP 503 を返しました。'), 'model-http-503', 'model'],
    [new ModelError('モデルの応答が時間切れになりました。'), 'model-timeout', 'connection'],
    [new ModelError('モデルとの通信を完了できませんでした。'), 'model-transport', 'connection'],
    [new ModelError('モデル応答の形式または長さを確認してください。'), 'model-response', 'response'],
    [Error('ハヤトの通話判断を確認できませんでした。'), 'routing-response', 'response'],
    [Error('ハヤトの実行環境を確認してください。'), 'sdk', 'runtime'],
    [Error('ハヤトの接続を確認してください。'), 'gateway-prepare', 'connection'],
    [Error('保存したキーを確認できません。'), 'gateway-auth', 'connection'],
    [Error('通話を利用できません。'), 'gateway-access', 'connection'],
    [Error('推論の強度と出力上限を確認してください。'), 'gateway-request', 'model'],
    [Error('通話の判断を確認してください。'), 'gateway-turn', 'runtime'],
    [undefined, 'unavailable', 'runtime'],
  ] as const
  for (const [error, category, issue] of cases) {
    assert.equal(voiceAdviceIssue(error), issue)
    assert.equal(logVoiceAdviceFailure({ startedAt: 100, turn: 3 }, error), issue)
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      '通話相談エラー',
      { category, turn: 3, elapsedMs: 51 },
    ])
  }
  const abort = new DOMException('中断', 'AbortError')
  assert.equal(voiceAdviceIssue(abort), undefined)
  assert.equal(logVoiceAdviceFailure({ startedAt: 100 }, abort), undefined)
  assert.equal(log.mock.callCount(), cases.length)
})

test('通話判断は既知の理由に完全一致したときだけ分類し、画面には共通の応答エラーを返す', (t) => {
  const log = t.mock.method(console, 'error', () => {})
  t.mock.method(performance, 'now', () => 100)
  const timing = { startedAt: 90, turn: 2 }
  const prefix = 'ハヤトの通話判断を確認できませんでした。'
  const codes = ['json', 'fields', 'plan', 'action', 'length', 'content']
  for (const code of codes) {
    const error = Error(prefix + ' [' + code + ']')
    assert.equal(voiceAdviceIssue(error), 'response')
    assert.equal(logVoiceAdviceFailure(timing, error), 'response')
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      '通話相談エラー',
      { category: 'routing-' + code, turn: 2, elapsedMs: 10 },
    ])
  }
  const invalid = [' [other]', ' [非公開の本文]', ' [plan] 追加情報', ' [json]\n', '[fields]']
  for (const suffix of invalid) {
    const error = Error(prefix + suffix)
    assert.equal(voiceAdviceIssue(error), undefined)
    assert.equal(logVoiceAdviceFailure(timing, error), undefined)
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, [
      '通話相談エラー',
      { category: 'unknown', turn: 2, elapsedMs: 10 },
    ])
  }
  assert.equal(log.mock.callCount(), codes.length + invalid.length)
})

test('通話本文、接続先、識別子、例外の名前や詳細を診断ログに残さない', (t) => {
  const log = t.mock.method(console, 'error', () => {})
  t.mock.method(performance, 'now', () => 200)
  const detail = '非公開の相談内容 https://private.invalid/ 発話IDと認証情報'
  const input = { startedAt: 100, turn: detail, query: detail, requestId: detail }
  const unknown = Object.assign(Error(detail), { name: detail, cause: detail })
  const model = new ModelError('モデルの接続先が HTTP 429 を返しました。\n' + detail)
  assert.equal(logVoiceAdviceFailure(input, unknown), undefined)
  assert.equal(logVoiceAdviceFailure(input, model), 'model')
  assert.equal(logVoiceAdviceFailure(input, Error('ハヤトの接続を確認してください。' + detail)), undefined)
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [
      ['通話相談エラー', { category: 'unknown', turn: null, elapsedMs: 100 }],
      ['通話相談エラー', { category: 'model', turn: null, elapsedMs: 100 }],
      ['通話相談エラー', { category: 'unknown', turn: null, elapsedMs: 100 }],
    ],
  )
})

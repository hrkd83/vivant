import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperations, initialResponse } from './operations.ts'
import { Conflict } from './memoryStore.ts'

test('受付後に何度照会しても再実行せず、元の実行は経過時間で中断しない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const operations = createOperations()
  let finish!: (s: string) => void
  let called = 0
  const run = async (signal: AbortSignal) => {
    called++
    const answer = await new Promise<string>((resolve) => {
      finish = resolve
    })
    signal.throwIfAborted()
    return answer
  }
  const work = operations.start('one', run)
  const first = initialResponse(work)
  t.mock.timers.tick(10_000)
  assert.equal(await first, undefined)
  assert.throws(() => operations.start('one', run), Conflict)
  for (let step = 0; step < 8; step++) {
    t.mock.timers.tick(600_000)
    assert.equal(operations.pending('one'), true)
  }
  finish('完了')
  assert.equal(await work, '完了')
  assert.equal(operations.pending('one'), false)
  assert.equal(called, 1)
  assert.equal(operations.cancel('one'), false)
})

test('会話の中止は並行する業務に波及せず、サーバー停止は残った処理を確実に中止する', async () => {
  const operations = createOperations()
  const run = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    await new Promise<void>((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    )
  }
  const work = assert.rejects(operations.start('job', run), { name: 'AbortError' })
  const chat = assert.rejects(operations.start('chat', run), { name: 'AbortError' })
  await Promise.resolve()
  assert.equal(operations.cancel('chat'), true)
  await chat
  assert.equal(operations.pending('job'), true)
  await operations.close()
  await work
  assert.equal(operations.pending('job'), false)
  assert.throws(() => operations.start('later', run), Conflict)
})

test('短い依頼と入力エラーは受付待ちをせず、その場で返す', async () => {
  assert.deepEqual(await initialResponse(Promise.resolve('結果')), { result: '結果' })
  await assert.rejects(initialResponse(Promise.reject(new Conflict('変更済み'))), Conflict)
})

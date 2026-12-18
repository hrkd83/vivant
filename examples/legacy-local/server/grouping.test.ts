import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { existsSync } from 'node:fs'
import test from 'node:test'
import { groupSignals } from './grouping.ts'

const signal = (id: string, caseId: string) => ({ id, caseId, time: '08:12', text: '演習用の通知です。' })
const signals = [
  signal('EVT-04', 'INC-22'),
  signal('EVT-01', 'INC-21'),
  signal('EVT-04', 'INC-22'),
  signal('EVT-02', 'INC-22'),
]
const groups = [
  { caseId: 'INC-22', signalIds: ['EVT-04', 'EVT-02'] },
  { caseId: 'INC-21', signalIds: ['EVT-01'] },
]

test('案件と通知を初出順にまとめ、再送分を除外する', () => {
  const file = process.platform === 'win32' ? 'vivant-group.exe' : 'vivant-group'
  const engine = existsSync(new URL(`../../../worker/target/release/${file}`, import.meta.url))
    ? 'rust'
    : 'typescript'
  assert.deepEqual(groupSignals(signals), { engine, groups })
  assert.deepEqual(groupSignals([]), { engine, groups: [] })
})

test('ワーカーに渡す情報はIDのみで、未ビルド時のTypeScriptも同じ結果を返す', (t) => {
  const actual = groupSignals(signals)
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ error: { code: 'ENOENT' } }))
  assert.deepEqual(groupSignals(signals), { engine: 'typescript', groups })
  assert.deepEqual(actual.groups, groups)
  const [, args, options] = spawn.mock.calls[0].arguments
  assert.deepEqual(args, [])
  assert.ok(options)
  assert.equal(options.shell, false)
  assert.deepEqual(options.env, {})
  assert.equal(options.input, 'INC-22\tEVT-04\nINC-21\tEVT-01\nINC-22\tEVT-04\nINC-22\tEVT-02\n')
})

test('案件が異なる同一ID、区切り文字を含むID、上限超過は起動前に拒否する', (t) => {
  const spawn = t.mock.method(childProcess, 'spawnSync')
  assert.throws(() => groupSignals([...signals, signal('EVT-01', 'INC-22')]), /複数/)
  for (const id of ['', 'a\tb', 'a\n', 'a'.repeat(65)]) {
    assert.throws(() => groupSignals([signal(id, 'INC-21')]), /不正/)
    assert.throws(() => groupSignals([signal('EVT-01', id)]), /不正/)
  }
  assert.throws(() => groupSignals(Array(4097).fill(signals[0])), RangeError)
  assert.equal(spawn.mock.callCount(), 0)
})

test('プロセス異常や不整合のある結果は採用しない', (t) => {
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1 }))
  assert.throws(() => groupSignals(signals), /失敗/)
  for (const stdout of ['', 'INC-21\tEVT-04\n', 'INC-21\tEVT-01\tEVT-01\n']) {
    spawn.mock.mockImplementation(() => ({ status: 0, stdout }))
    assert.throws(() => groupSignals(signals), /一致しません/)
  }
})

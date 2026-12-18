import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { localPaths } from './localPaths.ts'

function checkout(t: TestContext) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'vivant-paths-'))
  t.after(() => temp.remove())
  return temp.path
}

test('環境ごとに台帳、接続設定、鍵、検証記録を分け、参照だけではファイルを作らない', (t) => {
  const root = checkout(t)
  for (const name of [undefined, 'stg', 'prod', 'd3']) {
    const dir = join(root, '.local', name ?? 'dev')
    const paths = localPaths({ AZURE_ENV_NAME: name }, root)
    assert.equal(paths.ledger, join(dir, 'state', 'vivant'))
    assert.equal(paths.legacyLedger, join(dir, 'state', 'legacy'))
    assert.equal(paths.aiConfig, join(dir, 'secrets', 'ai.json'))
    assert.equal(paths.pluginKeys, join(dir, 'secrets', 'plugin-keys'))
    assert.equal(paths.evidence('board-checks', 'test'), join(dir, 'evidence', 'board-checks', 'test'))
  }
  assert.equal(existsSync(join(root, '.local')), false)
})

test('環境名と記録のパスはローカル保存先の外に出られない', (t) => {
  const root = checkout(t)
  for (const name of ['', 'upper', 'DEV', '1dev', 'a-b', '..', '/dev', 'd\\x', 'd/e'])
    assert.throws(() => localPaths({ AZURE_ENV_NAME: name }, root), /AZURE_ENV_NAME/)
  for (const part of ['.', '..', '../x', 'a\\b', '/abs', 'C:dir'])
    assert.throws(() => localPaths({}, root).evidence(part), /保存先/)
})

test('以前の台帳が残っていれば空の台帳を開かず、明示した接続先は維持する', (t) => {
  const root = checkout(t)
  mkdirSync(join(root, '.data', 'vivant'), { recursive: true })
  mkdirSync(join(root, 'examples', 'legacy-local', '.data', 'legacy'), { recursive: true })
  const paths = localPaths({}, root)
  assert.throws(() => paths.ledger, /移行/)
  assert.throws(() => paths.legacyLedger, /移行/)
  const custom = localPaths({ VIVANT_DATA: 'memory://', VIVANT_LEGACY_DATA: 'memory://' }, root)
  assert.equal(custom.ledger, 'memory://')
  assert.equal(custom.legacyLedger, 'memory://')
  assert.equal(existsSync(join(root, '.local')), false)
})

test('旧設定・鍵の移行漏れによる無断の切り替えを防ぐ', (t) => {
  const root = checkout(t)
  mkdirSync(join(root, '.data', 'vivant.plugin-keys'), { recursive: true })
  writeFileSync(join(root, '.data', 'ai.json'), '{}')
  const defaults = localPaths({}, root)
  assert.throws(() => defaults.aiConfig, /移行/)
  assert.throws(() => defaults.pluginKeys, /移行/)
  assert.throws(() => defaults.ledger, /移行/)
  const custom = join(root, 'test')
  const paths = localPaths({ VIVANT_DATA: custom, VIVANT_AI_CONFIG: custom + '.json' }, root)
  assert.equal(paths.ledger, custom)
  assert.equal(paths.pluginKeys, custom + '.plugin-keys')
  assert.equal(paths.aiConfig, custom + '.json')
  assert.equal(localPaths({ VIVANT_AI_CONFIG: '' }, root).aiConfig, '')
})

test('ルートか途中の保存先がリンクなら利用しない', (t) => {
  const root = checkout(t)
  mkdirSync(join(root, 'target'))
  const link = (p: string) =>
    symlinkSync(join(root, 'target'), p, process.platform === 'win32' ? 'junction' : 'dir')
  link(join(root, '.local'))
  assert.throws(() => localPaths({}, root).ledger, /リンク/)
  const other = checkout(t)
  mkdirSync(join(other, '.local', 'dev'), { recursive: true })
  link(join(other, '.local', 'dev', 'secrets'))
  assert.throws(() => localPaths({}, other).aiConfig, /リンク/)
  assert.throws(() => localPaths({}, other).pluginKeys, /リンク/)
})

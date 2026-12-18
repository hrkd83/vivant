import assert from 'node:assert/strict'
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { inspect } from 'node:util'
import { pluginVault } from './pluginSecrets.ts'

const fake = 'example-not-a-real-api-key'
const context = 'test-binding-1'
async function isolated(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-key-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = join(dir, 'db')
  const keys = db + '.plugin-keys'
  t.mock.property(process, 'env', { VIVANT_DATA: db })
  return { dir, keys, key: join(keys, 'key.v1') }
}

test('ローカルの鍵はDB外の専用ディレクトリに一度だけ保存し、再起動後も同じ接続で開ける', async (t) => {
  const { dir, keys, key } = await isolated(t)
  const vault = await pluginVault()
  assert.ok(vault)
  const a = vault.seal(fake, context)
  const b = vault.seal(fake, context)
  assert.notEqual(a, b)
  assert.equal(vault.open(b, context), fake)
  assert.ok(!a.includes(fake))
  assert.equal(JSON.stringify(vault), '{}')
  assert.ok(!inspect(vault).includes(fake))
  assert.deepEqual(await readdir(dir), ['db.plugin-keys'])
  assert.deepEqual(await readdir(keys), ['key.v1'])
  assert.equal((await stat(keys)).mode & 0o777, 0o700)
  assert.equal((await stat(key)).mode & 0o777, 0o600)
  assert.equal((await stat(key)).size, 32)
  const restarted = await pluginVault()
  assert.equal(restarted?.open(a, context), fake)
  process.env.VIVANT_DATA = join(dir, 'another')
  const other = await pluginVault()
  assert.ok(other)
  assert.throws(() => other.open(a, context), /確認できません/)
})

test('別接続への差し替え、改ざん、形式不正は値や接続先をエラーに含めず拒否する', async (t) => {
  await isolated(t)
  const vault = await pluginVault()
  assert.ok(vault)
  const sealed = vault.seal(fake, context)
  const reject = (value: string, binding = context) =>
    assert.throws(() => vault.open(value, binding), { message: '接続用の資格情報を確認できません。' })
  reject(sealed, 'test-binding-2')
  reject(sealed, '')
  for (const value of [fake, 'v1.', sealed + '=', sealed.slice(0, -1), sealed.replace(/^v1/, 'v2')])
    reject(value)
  for (const offset of [0, 12, -1]) {
    const data = Buffer.from(sealed.slice(3), 'base64url')
    data[offset === -1 ? data.length - 1 : offset] ^= 1
    reject('v1.' + data.toString('base64url'))
  }
  for (const [secret, binding] of [
    ['', context],
    [fake + '\nheader', context],
    [fake, ''],
  ])
    assert.throws(() => vault.seal(secret, binding), { message: '接続用の資格情報を保存できません。' })
})

test('不適切な権限・リンク・破損した鍵を利用せず、自動的に別の鍵で上書きしない', async (t) => {
  const { dir, keys, key } = await isolated(t)
  const outside = join(dir, 'other')
  await mkdir(outside, { mode: 0o700 })
  await symlink(outside, keys)
  assert.equal(await pluginVault(), undefined)
  assert.deepEqual(await readdir(outside), [])
  await rm(keys)
  await mkdir(keys, { mode: 0o700 })
  await chmod(keys, 0o755)
  assert.equal(await pluginVault(), undefined)
  assert.deepEqual(await readdir(keys), [])
  await chmod(keys, 0o700)
  const file = join(outside, 'dummy')
  await writeFile(file, Buffer.alloc(32, 7), { mode: 0o600 })
  await symlink(file, key)
  assert.equal(await pluginVault(), undefined)
  await rm(key)
  await link(file, key)
  assert.equal(await pluginVault(), undefined)
  await rm(key)
  assert.ok(await pluginVault())
  await chmod(key, 0o644)
  assert.equal(await pluginVault(), undefined)
  await chmod(key, 0o600)
  await writeFile(key, 'damaged')
  assert.equal(await pluginVault(), undefined)
  assert.equal(await readFile(key, 'utf8'), 'damaged')
})

test('Azure・実行環境の混在ではローカルの鍵を生成しない。メモリ専用試験でもファイルを残さない', async (t) => {
  const { dir } = await isolated(t)
  for (const [name, value] of [
    ['VIVANT_RUNTIME', 'azure'],
    ['VIVANT_RUNTIME', 'unknown'],
    ['VIVANT_RUNTIME', 'local-container'],
    ['CONTAINER_APP_NAME', 'example'],
    ['CONTAINER_APP_ENV_DNS_SUFFIX', 'example.invalid'],
    ['IDENTITY_ENDPOINT', 'test'],
    ['IDENTITY_HEADER', 'test'],
  ]) {
    process.env[name] = value
    assert.equal(await pluginVault(), undefined)
    delete process.env[name]
  }
  process.env.VIVANT_DATA = 'memory://'
  const a = await pluginVault()
  const b = await pluginVault()
  assert.ok(a && b)
  const cipher = a.seal(fake, context)
  assert.throws(() => b.open(cipher, context))
  assert.deepEqual(await readdir(dir), [])
})

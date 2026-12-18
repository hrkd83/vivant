import {
  createCipheriv,
  createDecipheriv,
  createSecretKey,
  generateKeySync,
  randomBytes,
} from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export type PluginVault = {
  seal(apiKey: string, context: string): string
  open(cipher: string, context: string): string
}

const keySize = 32
const nonceSize = 12
const tagSize = 16
const prefix = 'v1.'

// Publish a fully written key exactly once. A concurrent process must never
// overwrite it, and a damaged key must not silently trigger new key generation.
async function createOnce(dir: string, destination: string) {
  const temp = join(dir, '.' + crypto.randomUUID())
  const file = await open(temp, 'wx', 0o600)
  try {
    const bytes = randomBytes(keySize)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      bytes.fill(0)
    }
    await link(temp, destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
  } finally {
    await file.close().finally(() => unlink(temp))
  }
}

async function localKey(dir: string) {
  const uid = process.getuid!()
  await mkdir(dir, { mode: 0o700, recursive: true })
  const folder = await lstat(dir)
  if (!folder.isDirectory() || folder.uid !== uid || (folder.mode & 0o777) !== 0o700) return
  const path = join(dir, 'key.v1')
  const read = () => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const file = await read().catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    await createOnce(dir, path)
    return read()
  })
  try {
    const stat = await file.stat()
    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      stat.nlink !== 1 ||
      stat.size !== keySize ||
      (stat.mode & 0o777) !== 0o600
    )
      return
    const bytes = await file.readFile()
    try {
      if (bytes.length === keySize) return createSecretKey(bytes)
    } finally {
      bytes.fill(0)
    }
  } finally {
    await file.close()
  }
}

function aad(context: string) {
  if (typeof context !== 'string' || !context.trim()) throw Error()
  return Buffer.from(JSON.stringify(['vivant-plugin-key', prefix, context]))
}

// Local installations only. The server supplies the binding from its trusted
// connection definition and checks permission before opening any credential.
// No secret or cryptographic key is a property on the returned object.
export async function pluginVault(): Promise<PluginVault | undefined> {
  const env = process.env
  const container = env.VIVANT_RUNTIME === 'local-container'
  if (
    !process.getuid ||
    (env.VIVANT_RUNTIME && !container) ||
    env.CONTAINER_APP_NAME ||
    env.CONTAINER_APP_ENV_DNS_SUFFIX ||
    env.IDENTITY_ENDPOINT ||
    env.IDENTITY_HEADER ||
    (container && (env.VIVANT_DATA || env.VIVANT_DATABASE_URL))
  )
    return
  const dir = container
    ? '/var/lib/vivant/plugin-keys'
    : resolve(env.VIVANT_DATA || '.data/vivant') + '.plugin-keys'
  let key
  try {
    key = env.VIVANT_DATA === 'memory://' ? generateKeySync('aes', { length: 256 }) : await localKey(dir)
  } catch {
    return
  }
  if (!key) return
  return Object.freeze({
    seal(apiKey: string, context: string) {
      try {
        if (typeof apiKey !== 'string' || !/^[!-~]+$/.test(apiKey)) throw Error()
        const nonce = randomBytes(nonceSize)
        const encrypt = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: tagSize })
        encrypt.setAAD(aad(context))
        const body = encrypt.update(apiKey, 'utf8')
        const tail = encrypt.final()
        return prefix + Buffer.concat([nonce, body, tail, encrypt.getAuthTag()]).toString('base64url')
      } catch {
        throw Error('接続用の資格情報を保存できません。')
      }
    },
    open(cipher: string, context: string) {
      let plaintext: Buffer | undefined
      try {
        if (typeof cipher !== 'string' || !cipher.startsWith(prefix)) throw Error()
        const encoded = cipher.slice(prefix.length)
        const bytes = Buffer.from(encoded, 'base64url')
        if (bytes.length <= nonceSize + tagSize || bytes.toString('base64url') !== encoded) throw Error()
        const decrypt = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, nonceSize), {
          authTagLength: tagSize,
        })
        decrypt.setAAD(aad(context))
        decrypt.setAuthTag(bytes.subarray(-tagSize))
        plaintext = decrypt.update(bytes.subarray(nonceSize, -tagSize))
        // GCM emits plaintext on update, but only final verifies authenticity.
        decrypt.final()
        return plaintext.toString('utf8')
      } catch {
        throw Error('接続用の資格情報を確認できません。')
      } finally {
        plaintext?.fill(0)
      }
    },
  })
}

import { createHash } from 'node:crypto'
import { createConnection, createServer } from 'node:net'
import { acceptInventory } from './modelRegistry.ts'
import { installLocalFoundry } from './ai-config.ts'

// Linux abstract sockets stay in this container's network namespace. There is
// no HTTP route, filesystem entry, host port, or data sent back to the client.
const address = '\0vivant-local-foundry'
const max = 32768
export function envelopeDigest(data: Buffer) {
  return createHash('sha256').update(data).digest('hex')
}

export function acceptLocalFoundry(data: Buffer, expected: string) {
  if (data.length > max || envelopeDigest(data) !== expected) throw Error('接続設定の照合に失敗しました。')
  const { profile, key, inventory } = JSON.parse(data.toString('utf8'))
  if (typeof profile !== 'string') throw Error('接続設定を確認してください。')
  installLocalFoundry(profile, key)
  acceptInventory(inventory)
}

export function listenLocalFoundry(digest: string, connected: () => void) {
  if (
    process.platform !== 'linux' ||
    process.env.VIVANT_RUNTIME !== 'local-container' ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw Error('ローカルの接続設定を確認してください。')
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = []
    let size = 0
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > max) return socket.destroy()
      chunks.push(chunk)
    })
    socket.on('end', () => {
      try {
        acceptLocalFoundry(Buffer.concat(chunks), digest)
        connected()
        socket.end('ok')
      } catch {
        socket.end('rejected')
      } finally {
        for (const chunk of chunks) chunk.fill(0)
      }
    })
  })
  server.maxConnections = 2
  server.listen(address)
  return server
}

// Invoked only by docker compose exec -T, with a private stdin pipe.
if (import.meta.main) {
  const socket = createConnection(address)
  let result = ''
  process.exitCode = 1
  socket.setTimeout(8000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  socket.on('data', (chunk) => {
    result += chunk
  })
  socket.on('end', () => {
    if (result === 'ok') process.exitCode = 0
  })
  process.stdin.pipe(socket)
}

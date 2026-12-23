// Optional HTTPS gateway backend. Install on an isolated Linux worker.
// No startup hook in VIVANT, no network path from Chromium to this service.
import { execFile } from 'node:child_process'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateInput, encodeOutput, maxRequest, maxResponse } from './web-renderer-worker.mjs'

const digest = (s) => createHash('sha256').update(s).digest()
const worker = fileURLToPath(new URL('./web-renderer-worker.mjs', import.meta.url))
const runtime = dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json')))

// All command arguments are operator paths or constants, never request data.
// Require fresh namespaces (no "-try" for isolation) including empty network,
// private IPC, PID tree, mount namespace and a fresh, size-limited profile.
export function sandboxArgs() {
  const mounts = [
    '/usr/lib',
    '/lib',
    '/lib64',
    '/usr/lib64',
    '/usr/share/icu',
    '/usr/share/fonts',
    '/usr/share/fontconfig',
    '/etc/fonts',
    '/usr/share/nodejs',
    '/etc/ld.so.cache',
  ]
  return [
    '--unshare-user',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-ipc',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--clearenv',
    '--setenv',
    'PATH',
    '/bin',
    '--setenv',
    'HOME',
    '/tmp',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'VIVANT_ISOLATED_RENDERER',
    '1',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--size',
    '167772160',
    '--tmpfs',
    '/tmp',
    '--chdir',
    '/tmp',
    ...mounts.flatMap((path) => ['--ro-bind-try', path, path]),
    '--ro-bind',
    process.execPath,
    '/bin/node',
    '--ro-bind',
    runtime,
    '/node_modules/playwright-core',
    '--ro-bind',
    worker,
    '/worker.mjs',
    '--',
    '/bin/node',
    '--max-old-space-size=96',
    '/worker.mjs',
  ]
}

async function isolated(input, signal) {
  if (process.platform !== 'linux' || process.getuid() === 0) throw Error('Linux non-root worker required')
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/bwrap',
      sandboxArgs(),
      {
        env: {},
        cwd: '/',
        signal,
        killSignal: 'SIGKILL',
        timeout: 11000,
        maxBuffer: maxResponse,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error) return reject(Error('Isolated renderer unavailable'))
        try {
          resolve(encodeOutput(JSON.parse(stdout).html))
        } catch {
          reject(Error('Invalid output'))
        }
      },
    )
    // A worker that fails to start may close before all input was sent.
    child.stdin.on('error', () => child.kill('SIGKILL'))
    child.stdin.end(JSON.stringify(input))
  })
}

async function read(request) {
  const chunks = []
  let size = 0
  for await (const part of request) {
    size += part.length
    if (size > maxRequest) throw Error()
    chunks.push(part)
  }
  const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  validateInput(input)
  return input
}

// The HTTPS front door forwards an opaque 256-bit (or stronger) bearer secret.
// Never copy credentials, headers, client IP, or the environment to the worker.
export function rendererService(key, run = isolated) {
  if (typeof key !== 'string' || !/^[!-~]{32,4096}$/.test(key)) throw Error('Renderer key required')
  const expected = digest('Bearer ' + key)
  let busy = false
  const server = createServer(
    { maxHeaderSize: 8192, headersTimeout: 3000, requestTimeout: 6000, connectionsCheckingInterval: 500 },
    async (req, res) => {
      const reply = (code, body = '{}') => {
        if (res.destroyed || res.writableEnded) return
        res.writeHead(code, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          Connection: 'close',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(body)
      }
      if (req.method !== 'POST' || req.url !== '/render') return reply(404)
      if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) return reply(401)
      if (
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json' ||
        req.headers['content-encoding'] ||
        req.headers.cookie ||
        req.headers.origin
      )
        return reply(415)
      if (Number(req.headers['content-length']) > maxRequest) return reply(413)
      if (busy) return reply(429)
      busy = true
      const stop = new AbortController()
      res.once('close', () => stop.abort())
      try {
        let input
        try {
          input = await read(req)
        } catch {
          return reply(400)
        }
        const html = await run(input, stop.signal)
        reply(200, html)
      } catch {
        return reply(502)
      } finally {
        busy = false
      }
    },
  )
  server.maxConnections = 4
  server.maxRequestsPerSocket = 1
  return server
}

if (import.meta.main) {
  const check = process.argv[2] === '--check'
  if (!check && process.argv[2] !== '--serve') throw Error('Specify --check or --serve')
  const probe = await isolated({
    network: 'deny',
    url: 'https://renderer.example/fixture',
    html: '<main></main><script>document.querySelector("main").textContent="ready"</script>',
    scripts: [],
  })
  if (!JSON.parse(probe).html.includes('<main>ready</main>')) throw Error('Renderer check failed')
  if (check) console.log('Chromium isolation check passed')
  else rendererService(process.env.VIVANT_WEB_RENDERER_KEY).listen(4371, '127.0.0.1')
}

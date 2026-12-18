// Entry point inside a fresh network-less namespace. Chromium gets an
// opaque document origin, an empty profile and only these in-memory assets.
import { chromium } from 'playwright-core'
import { networkInterfaces } from 'node:os'

const MiB = 1024 * 1024
export const maxRequest = 6 * MiB
export const maxResponse = 4 * MiB

function check(ok) {
  if (!ok) throw Error('Invalid renderer operation')
}

function only(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)))
}

function publicAddress(url) {
  check(typeof url === 'string' && url.length <= 2048)
  const parsed = URL.parse(url)
  check(
    parsed &&
      parsed.href === url &&
      parsed.protocol === 'https:' &&
      !parsed.port &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(parsed.hostname) &&
      !/\.(?:localhost|local|internal|private|intranet|lan|onion|arpa|svc|localdomain)$/.test(
        parsed.hostname,
      ),
  )
  return parsed
}

export function validateInput(input) {
  only(input, ['url', 'html', 'scripts', 'network'])
  check(input.network === 'deny')
  const { html, scripts } = input
  check(typeof html === 'string' && html.trim() && Buffer.byteLength(html) <= 4 * MiB)
  check(Array.isArray(scripts) && scripts.length <= 3)
  const seed = publicAddress(input.url)
  const seen = new Set([seed.href])
  let bytes = 0
  for (const script of scripts) {
    only(script, ['url', 'text'])
    const url = publicAddress(script.url)
    check(seed.origin === url.origin && !url.search && !seen.has(url.href))
    seen.add(url.href)
    check(typeof script.text === 'string')
    bytes += Buffer.byteLength(script.text)
    check(bytes <= MiB / 2)
  }
  return seed
}

export function encodeOutput(html) {
  check(typeof html === 'string' && html.trim())
  const result = JSON.stringify({ html })
  check(Buffer.byteLength(result) <= maxResponse)
  return result
}

// Only the signed-in gateway launches the namespace worker. The exported
// function also lets the unit test exercise Chromium on hard-coded fixtures.
export async function render(input) {
  const seed = validateInput(input)
  const scripts = new Map(input.scripts.map(({ url, text }) => [url, text]))
  const browser = await chromium.launch({
    ...(process.platform === 'linux'
      ? { executablePath: '/usr/lib/chromium/chromium' }
      : { channel: 'chrome' }),
    headless: true,
    chromiumSandbox: true,
    timeout: 5000,
    env: { LANG: 'C.UTF-8', PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    args: [
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-gpu',
      '--disable-breakpad',
      '--no-pings',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--js-flags=--max-old-space-size=96',
    ],
  })
  try {
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
    })
    const page = await context.newPage()
    let initial = true,
      invalid = false
    context.on('page', (extra) => {
      invalid = true
      void extra.close().catch(() => {})
    })
    page.on('download', (download) => {
      invalid = true
      void download.cancel().catch(() => {})
    })
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url() !== seed.href) invalid = true
    })
    await context.routeWebSocket(/.*/, (socket) => socket.close())
    await context.route(/.*/, async (route) => {
      const request = route.request()
      if (request.method() !== 'GET' || request.frame() !== page.mainFrame()) return route.abort()
      if (initial && request.isNavigationRequest() && request.url() === seed.href) {
        initial = false
        return route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: input.html,
          headers: {
            'Content-Security-Policy': [
              'sandbox allow-scripts',
              "default-src 'none'",
              "base-uri 'none'",
              "form-action 'none'",
              "connect-src 'none'",
              "frame-src 'none'",
              "worker-src 'none'",
              "script-src 'unsafe-inline' " + seed.origin,
              "style-src 'unsafe-inline'",
            ].join('; '),
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-DNS-Prefetch-Control': 'off',
          },
        })
      }
      if (!initial && request.resourceType() === 'script' && scripts.has(request.url())) {
        return route.fulfill({
          status: 200,
          contentType: 'application/javascript; charset=utf-8',
          body: scripts.get(request.url()),
          headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
        })
      }
      return route.abort()
    })
    const response = await page.goto(seed.href, { waitUntil: 'load', timeout: 4000 })
    check(response?.status() === 200 && !initial)
    // Give short async DOM changes a turn. No interaction, navigation,
    // infinite scrolling, polling, or attempts to pass access challenges.
    await page.waitForTimeout(250)
    const result = encodeOutput(await page.content())
    check(!invalid && page.url() === seed.href && !(await context.cookies()).length)
    return result
  } finally {
    await browser.close()
  }
}

if (import.meta.main) {
  try {
    check(
      process.platform === 'linux' &&
        process.getuid() !== 0 &&
        process.env.VIVANT_ISOLATED_RENDERER === '1',
    )
    check(
      Object.values(networkInterfaces())
        .flat()
        .every((addr) => addr.internal),
    )
    const buffers = []
    let length = 0
    for await (const part of process.stdin) {
      length += part.length
      check(length <= maxRequest)
      buffers.push(part)
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers)))
    process.stdout.write(await render(input))
  } catch {
    process.exitCode = 1
  }
}

import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { webDocument } from './webDocument.ts'
import { withSite } from './webTransport.ts'

const signal = new AbortController().signal
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })
const html = () => new Response('<main>会社概要</main>', { headers: { 'content-type': 'text/html' } })
function website(t: TestContext, serve: (path: string) => Response, robots = 'User-agent: *\nAllow: /') {
  const hits: string[] = []
  const lookup = t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  const waits = t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (href: string, init: RequestInit) => {
    const path = new URL(href).pathname
    hits.push(path)
    assert.equal(init.redirect, 'manual')
    assert.equal(init.credentials, 'omit')
    assert.ok('dispatcher' in init)
    assert.match(new Headers(init.headers).get('user-agent')!, /^VivantBot\//)
    return path === '/robots.txt' ? new Response(robots) : serve(path)
  })
  return { hits, lookup, waits }
}

test('企業サイトのナビ・画像・PDFリンクを本文と分けて取得し、非表示・追跡禁止を尊重する', async () => {
  const source = [
    '<header><a href="/1"><img alt="会社概要"></a></header>',
    '<nav><a href="/2"><span>代表</span><b>挨拶</b><i hidden>秘密</i></a></nav>',
    '<main>社名</main><a href="/3" title="IR情報"></a>',
    '<a href="/download" download="報告.pdf">統合報告書</a>',
    '<a href="/file.pdf" download aria-label="経営計画"></a>',
    '<a href="/file.xls" download>表</a><a href="/4" rel="nofollow">追跡禁止</a>',
    '<a href="/5" data-nosnippet>非公開</a><a href="/6" rel="sponsored">広告</a>',
    '<footer><a href="/map">サイトマップ</a></footer>',
  ].join('')
  const page = (html: string) => webDocument(html, signal, undefined, false, 'company')
  const info = await page(source)
  assert.equal(info.text, '社名')
  assert.deepEqual(info.anchorLinks, [
    { href: '/1', label: '会社概要' },
    { href: '/2', label: '代表挨拶' },
    { href: '/3', label: 'IR情報' },
    { href: '/download', label: '統合報告書' },
    { href: '/file.pdf', label: '経営計画' },
    { href: '/map', label: 'サイトマップ' },
  ])
  const landing = await page('<nav><a href="/ir"><img alt="IR"></a></nav>')
  assert.equal(landing.text, '')
  assert.deepEqual(landing.anchorLinks, [{ href: '/ir', label: 'IR' }])
  assert.equal((await page('<main></main><script>app()</script>')).text, '')
  await assert.rejects(page('<main>' + '過'.repeat(41_000) + '</main><a href="/ir">IR</a>'))
  assert.deepEqual((await page('<meta name="robots" content="nofollow">' + source)).anchorLinks, [])
  await assert.rejects(page(source + '<meta name="robots" content="noai">'))
  const ordinary = await webDocument(source, signal)
  assert.equal(ordinary.anchorLinks, undefined)
  assert.deepEqual(ordinary.links, ['/1', '/2', '/3', '/map'])
})

test('robotsのサイトマップを重複排除し、圧縮・展開後の両方に上限を適用する', async (t) => {
  const seed = new URL('https://maps.demo.com/')
  const xml = '<urlset><url><loc>https://maps.demo.com/ir</loc></url></urlset>'
  const { hits } = website(
    t,
    (path) => {
      if (path === '/missing') return new Response(null, { status: 404 })
      if (path === '/large')
        return new Response(xml, { headers: { 'Content-Type': 'text/xml', 'content-length': '11000000' } })
      if (path === '/plain')
        return new Response(xml, {
          headers: { 'Content-Type': 'application/xml', 'X-Robots-Tag': 'nofollow' },
        })
      const contents = path === '/expanded' ? Buffer.alloc(10 * 1024 * 1024 + 1, 65) : xml
      return new Response(new Uint8Array(gzipSync(contents)), {
        headers: { 'Content-Type': 'application/gzip' },
      })
    },
    'Sitemap: https://maps.demo.com/first.gz\nUser-agent: *\nDisallow: /private\nSITEMAP: /map.xml\nSitemap: /map.xml # duplicate',
  )
  await withSite(
    seed,
    signal,
    async (reader) => {
      assert.deepEqual(reader.sitemaps, [seed.href + 'first.gz', '/map.xml'])
      const map = (path: string) => reader.get(new URL(path, seed), 'sitemap')
      assert.equal((await map(reader.sitemaps[0])).text, xml)
      await assert.rejects(map('/private'))
      await assert.rejects(map('/missing'), /404/)
      await assert.rejects(map('/large'), /容量/)
      await assert.rejects(map('/expanded'), /容量/)
      assert.equal(reader.stopped, false)
      assert.ok((await map('/plain')).nofollow)
    },
    'company',
  )
  assert.deepEqual(hits, ['/robots.txt', '/first.gz', '/missing', '/large', '/expanded', '/plain'])
})

test('同一サイトの転送でもホップごとにDNS・robots・待機時間を再確認し、外部・危険なURLには転送しない', async (t) => {
  const seed = new URL('https://redirect.demo.com/')
  const destinations: Record<string, string> = {
    '/': '/company',
    '/bad': '/%70rivate',
    '/out': 'https://www.redirect.demo.com/',
    '/danger': '/%6cogout',
    '/again': '/again',
    '/rebind': '/ir',
  }
  const { hits, lookup, waits } = website(
    t,
    (path) => (destinations[path] ? redirect(destinations[path]) : html()),
    'User-agent: *\nDisallow: /private\nCrawl-delay: 3',
  )
  await withSite(
    seed,
    signal,
    async (reader) => {
      const read = (path: string) => reader.document(new URL(path, seed))
      const page = await read('/')
      assert.equal(page.type, 'html')
      assert.equal(page.url.pathname, '/company')
      await assert.rejects(read('/bad'), /robots/)
      await assert.rejects(read('/out'), /www/)
      await assert.rejects(read('/danger'), /取得範囲外/)
      await assert.rejects(read('/again'), /転送が続いた/)
      assert.equal(reader.stopped, false)
      lookup.mock.mockImplementationOnce(async () => [{ address: '192.1.2.3', family: 4 }])
      lookup.mock.mockImplementation(async () => [{ address: '127.0.0.1', family: 4 }])
      await assert.rejects(read('/rebind'), /公開アドレス/)
      assert.equal(reader.stopped, true)
    },
    'company',
  )
  assert.deepEqual(hits, ['/robots.txt', '/', '/company', '/bad', '/out', '/danger', '/again', '/rebind'])
  assert.equal(lookup.mock.callCount(), hits.length + 1)
  assert.equal(waits.mock.callCount(), hits.length)
})

test('PDFはMIMEと署名を確認し、保護資料・過大な資料はスキップ、429以降は中断する', async (t) => {
  const seed = new URL('https://reports.demo.com/')
  const { hits } = website(t, (path) => {
    if (path === '/stop') return new Response(null, { status: 429, headers: { 'retry-after': '600' } })
    return new Response(path === '/fake.pdf' ? 'invalid' : '%PDF-1.7', {
      headers: {
        'Content-Type': path === '/attachment' ? 'application/octet-stream' : 'application/pdf',
        ...(path === '/restricted' && { 'X-Robots-Tag': 'noarchive' }),
        ...(path === '/large.pdf' && { 'Content-Length': '17000000' }),
      },
    })
  })
  await withSite(
    seed,
    signal,
    async (reader) => {
      const read = (path: string) => reader.document(new URL(path, seed))
      for (const path of ['/ir.pdf', '/attachment']) {
        const document = await read(path)
        assert.equal(document.type, 'pdf')
        assert.equal(document.bytes.toString(), '%PDF-1.7')
        assert.ok(Date.parse(document.fetchedAt))
      }
      await assert.rejects(read('/fake.pdf'), /PDF/)
      await assert.rejects(read('/restricted'), /利用指定/)
      await assert.rejects(read('/large.pdf'), /容量/)
      assert.equal(reader.stopped, false)
      await assert.rejects(read('/stop'), /429/)
      assert.equal(reader.stopped, true)
      await assert.rejects(read('/later'))
    },
    'company',
  )
  assert.deepEqual(hits, [
    '/robots.txt',
    '/ir.pdf',
    '/attachment',
    '/fake.pdf',
    '/restricted',
    '/large.pdf',
    '/stop',
  ])
})

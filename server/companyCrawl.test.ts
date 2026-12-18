import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import { crawlCompany } from './companyCrawl.ts'
import { limits } from './limits.ts'
import type { CompanyProgress } from './schema.ts'

const signal = new AbortController().signal
function html(body: string, extra: Record<string, string> = {}) {
  return new Response(body, { headers: { 'Content-Type': 'text/html', ...extra } })
}
const xml = (body: string) => new Response(body, { headers: { 'Content-Type': 'application/xml' } })
function fixture(t: TestContext, pages: Record<string, Response>, robots = 'User-agent: *\nAllow: /') {
  const seen: string[] = []
  t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname
    seen.push(path)
    if (path === '/robots.txt') return new Response(robots)
    return pages[path] ?? new Response('', { status: 404 })
  })
  return seen
}

// Real, single-page text layer to exercise the isolated PDF extractor.
function report() {
  const body = 'BT /F1 12 Tf 10 50 Td (Purpose) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
  ]
  let doc = '%PDF-1.4\n',
    xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (const [i, part] of objects.entries()) {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += String(i + 1) + ' 0 obj\n' + part + '\nendobj\n'
  }
  return new Response(
    doc + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + doc.length + '\n%%EOF\n',
    { headers: { 'Content-Type': 'application/pdf' } },
  )
}

test('入れ子のサイトマップ全体を探索し、末尾の会社情報、IRからのPDF、ナビの社長挨拶を収集する', async (t) => {
  const site = 'https://index.demo.com'
  const articles = Array.from(
    { length: 300 },
    (_, i) => '<url><loc>' + site + '/products/' + i + '</loc></url>',
  ).join('')
  const seen = fixture(
    t,
    {
      '/': html('<nav><a href="/p?id=2"><img alt="社長挨拶"></a></nav><main>会社トップ</main>'),
      '/a.xml': xml(
        '<sitemapindex><sitemap><loc>/b.xml</loc></sitemap><sitemap><loc>https://other.demo.com/disallowed.xml</loc></sitemap></sitemapindex>',
      ),
      '/b.xml': xml(
        '<sitemapindex><sitemap><loc>/a.xml</loc></sitemap><sitemap><loc>/c.xml</loc></sitemap></sitemapindex>',
      ),
      '/c.xml': xml(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:i="urn:image">' +
          articles +
          '<url><loc>/company/</loc><i:image><i:loc>/image/company</i:loc></i:image></url><url><loc><![CDATA[/ir/]]></loc></url><url><loc>/company/#a</loc></url></urlset>',
      ),
      '/company/': html('<a href="history">沿革</a>'),
      '/company/history': html('2000年設立'),
      '/ir/': html('<main>IRライブラリ</main><a download href="/files/101.pdf">統合報告書</a>'),
      '/files/101.pdf': report(),
      '/p': html('皆様へ'),
    },
    'User-agent: *\nSitemap: ' + site + '/a.xml',
  )
  const progress: CompanyProgress[] = []
  const { pages, summary } = await crawlCompany(site, signal, (entry) => progress.push(entry))
  assert.equal(summary.sitemaps, 3)
  assert.equal(summary.discovered, 306)
  assert.equal(summary.read, 6)
  assert.equal(summary.pdfs, 1)
  assert.equal(summary.partial, true)
  assert.deepEqual(
    pages.find((p) => p.kind === 'pdf'),
    { name: '統合報告書', url: site + '/files/101.pdf', text: 'Purpose', kind: 'pdf' },
  )
  assert.deepEqual(
    seen.sort(),
    [
      '/robots.txt',
      '/',
      '/a.xml',
      '/b.xml',
      '/c.xml',
      '/company/',
      '/company/history',
      '/ir/',
      '/files/101.pdf',
      '/p',
    ].sort(),
  )
  assert.ok(progress.some((p) => p.current === '/p'))
  assert.ok(progress.every((p) => !p.current?.includes('?')))
})

test('XMLがないときはHTMLサイトマップに従い、禁止・重複・外部・非表示リンクを除外する', async (t) => {
  const seen = fixture(
    t,
    {
      '/': html('<footer><a href="/map">サイトマップ</a></footer>'),
      '/map': html(
        '<a href="/purpose">理念</a><a href="/purpose#x">理念</a><a href="/skip/history">沿革</a><a rel="nofollow" href="/ceo">代表</a><a href="https://other.demo.com/ir">IR</a><a hidden href="/story">沿革</a><a href="/admin">企業</a>',
      ),
      '/purpose': html('<a href="/mission">明日を創る</a>', { 'X-Robots-Tag': 'nofollow' }),
    },
    'User-agent: *\nDisallow: /skip',
  )
  const { summary } = await crawlCompany('https://map.demo.com', signal, () => {})
  assert.equal(summary.read, 3)
  assert.equal(summary.sitemaps, 0)
  assert.equal(summary.partial, true)
  assert.deepEqual(seen, ['/robots.txt', '/', '/sitemap.xml', '/map', '/purpose'])
})

test('DTD・不正XMLは途中まで得たURLごと破棄し、読めないPDFでも既に読んだ本文は残す', async (t) => {
  const seen = fixture(
    t,
    {
      '/': html('<main>企業情報</main><a href="/ir.pdf">IR資料</a>'),
      '/bad.xml': xml('<urlset><url><loc>/message</loc></url>'),
      '/dtd.xml': xml(
        '<!DOCTYPE urlset [<!ENTITY x "history">]><urlset><url><loc>/&x;</loc></url></urlset>',
      ),
      '/ir.pdf': report(),
    },
    'User-agent: *\nSitemap: https://bad.demo.com/bad.xml\nSitemap: https://bad.demo.com/dtd.xml',
  )
  const { summary } = await crawlCompany(
    'https://bad.demo.com',
    signal,
    () => {},
    async () => {
      throw Error()
    },
  )
  assert.equal(summary.unreadablePdfs, 1)
  assert.equal(summary.read, 1)
  assert.deepEqual(seen, ['/robots.txt', '/', '/bad.xml', '/dtd.xml', '/ir.pdf'])
})

test('一種類の資料が多くても別の観点を優先し、巡回予算を超えない', async (t) => {
  const count = limits.company.documents * 2
  const seen = fixture(t, {
    '/': html('企業情報'),
    '/sitemap.xml': xml(
      '<urlset>' +
        Array.from({ length: count }, (_, i) => '<url><loc>/ir/' + i + '</loc></url>').join('') +
        '<url><loc>/history</loc></url><url><loc>/mission</loc></url></urlset>',
    ),
    '/history': html('沿革'),
    '/mission': html('理念'),
  })
  const { summary } = await crawlCompany('https://budget.demo.com', signal, () => {})
  assert.equal(summary.read, 3)
  assert.equal(seen.length, limits.company.documents + 2)
})

test('429以後は後続ページを要求しない', async (t) => {
  const seen = fixture(t, {
    '/': html('<a href="/company">会社概要</a>'),
    '/sitemap.xml': new Response('', { status: 429 }),
  })
  const { summary } = await crawlCompany('https://pause.demo.com', signal, () => {})
  assert.equal(summary.partial, true)
  assert.deepEqual(seen, ['/robots.txt', '/', '/sitemap.xml'])
})

test('巡回をキャンセルすると残りの要求も解析も行わない', async (t) => {
  const controller = new AbortController()
  const seen = fixture(t, { '/': html('<a href="/company">会社概要</a>') })
  await assert.rejects(
    crawlCompany('https://cancel.demo.com', controller.signal, (info) => {
      if (info.current === '/sitemap.xml') controller.abort()
    }),
    { name: 'AbortError' },
  )
  assert.deepEqual(seen, ['/robots.txt', '/'])
})

test('空のトップページでもサイトマップ経由でリンクを探し、HTML案内先のXML一覧と無題の添付PDFをたどる', async (t) => {
  const seen = fixture(t, {
    '/': html('<script src="/app.js"></script>'),
    '/sitemap.xml': xml('<urlset><url><loc>/sitemap.html</loc></url></urlset>'),
    '/sitemap.html': html('<a href="/sub-sitemap.xml">企業情報</a>'),
    '/sub-sitemap.xml': xml('<urlset><url><loc>/ir</loc></url></urlset>'),
    '/ir': html('<main>事業紹介</main><a href="/files/01.pdf"></a>'),
    '/files/01.pdf': report(),
  })
  const { summary } = await crawlCompany('https://empty-body.demo.com', signal, () => {})
  assert.equal(summary.sitemaps, 2)
  assert.equal(summary.pdfs, 1)
  assert.deepEqual(seen, [
    '/robots.txt',
    '/',
    '/sitemap.xml',
    '/sitemap.html',
    '/sub-sitemap.xml',
    '/ir',
    '/files/01.pdf',
  ])
})

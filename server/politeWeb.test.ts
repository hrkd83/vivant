import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import timers from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { browserBinding, browserConfigured, validateWebRead, readWeb } from './politeWeb.ts'
import { robotsPolicy } from './robots.ts'
import { fetchOfficialCatalog } from './officialCatalog.ts'
import { withSite } from './webTransport.ts'
import { candidate, freshUntil, pageCache } from './webCache.ts'

const signal = new AbortController().signal
const html = (value: string, extra: Record<string, string> = {}) =>
  new Response(value, { headers: { 'Content-Type': 'text/html; charset=UTF-8', ...extra } })

type ResponseFn = (url: URL, init: RequestInit) => Response | Promise<Response>
function fixture(
  t: TestContext,
  page: ResponseFn,
  controls: string | Response = 'User-agent: *\nAllow: /',
) {
  const hits: string[] = [],
    waits: number[] = []
  const dnsCalls = t.mock.method(dns, 'lookup', async () => [{ address: '192.1.2.3', family: 4 }])
  t.mock.method(timers, 'setTimeout', async (ms: number) => {
    waits.push(ms)
  })
  t.mock.method(globalThis, 'fetch', async (raw: string, init: RequestInit) => {
    const url = new URL(raw)
    hits.push(url.href)
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    const headers = new Headers(init.headers)
    if (init.method === 'GET') {
      assert.ok('dispatcher' in init)
      assert.equal(headers.has('Authorization'), false)
      assert.equal(headers.has('Cookie'), false)
      assert.match(headers.get('User-Agent')!, /^VivantBot\//)
      assert.equal(init.body, undefined)
      if (url.pathname === '/robots.txt')
        return typeof controls === 'string' ? new Response(controls) : controls
    }
    return page(url, init)
  })
  return { hits, waits, dnsCalls }
}

test('公開URLと読取条件はDNS照会前に検査し、動的な命令を受け付けない', async (t) => {
  const { dnsCalls } = fixture(t, () => assert.fail())
  for (const url of [
    'http://www.demo.com',
    'https://172.16.0.1',
    'https://localhost/',
    'https://x.privatelink.azure.com',
    'https://host.local',
    'https://test:pwd@some.test.com',
    'https://www.demo.com:444',
    'https://test.com/?sig=test',
    'https://www.demo.com/x%2f..%2fpriv',
    'https://www.demo.com/%00',
  ]) {
    await assert.rejects(readWeb({ mode: 'page', url }, signal))
  }
  const url = 'https://guide.demo.com/topic/'
  for (const config of [
    { mode: 'scrape' },
    { mode: 'scrape', selector: 'script[attr]' },
    { mode: 'scrape', selector: 'body#test > ul' },
    { mode: 'page', selector: 'body' },
    { mode: 'page', headers: {} },
    { mode: 'crawl', maxPages: 0 },
    { mode: 'crawl', maxPages: 6 },
    { mode: 'crawl', maxPages: 1.5 },
    { mode: 'crawl', script: 'return 1' },
  ]) {
    assert.throws(() => validateWebRead({ url, ...config }))
  }
  assert.equal(validateWebRead({ url, mode: 'crawl' }).maxPages, 3)
  await assert.rejects(readWeb({ mode: 'page', url }, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(dnsCalls.mock.callCount(), 0)
})

test('robotsの同名グループを結合し最長一致・同長のAllow・クエリ・エスケープ・大文字小文字を処理', () => {
  const rules = robotsPolicy(
    [
      'User-agent: *',
      'Disallow: /',
      'User-Agent: vivantbot',
      'User-Agent: another',
      'Disallow: /tmp',
      'Allow: /tmp/ok$',
      'Disallow: /same',
      'Allow: /same',
      'User-Agent: VivantBot',
      'Crawl-delay: 6.5',
      'Disallow: /x/*/draft$ # internal',
      'Disallow: /about?lang=no',
      'Disallow: /非公開',
      'Disallow: /%70rivate',
      'Disallow: /p%2Aq',
    ].join('\r\n'),
  )
  const allowed = (path: string) => rules.allows(new URL('https://www.demo.com' + path))
  for (const p of [
    '/tmp',
    '/tmp/ok/a',
    '/x/one/draft',
    '/x//draft',
    '/about?lang=no',
    '/非公開',
    '/private',
    '/privat%65',
    '/p%2aq',
  ])
    assert.equal(allowed(p), false, p)
  for (const p of ['/', '/Same', '/same', '/tmp/ok', '/x/a/draft/x', '/about?lang=en', '/PUBLIC', '/pxq'])
    assert.equal(allowed(p), true, p)
  assert.equal(rules.delay, 6500)
  assert.equal(
    robotsPolicy('User-agent: *\nContent-Signal: ai-input=no').allows(new URL('https://www.demo.com')),
    false,
  )
})

test('1階層のみを順に取得し、別サイト、上位階層、禁止・非表示・重複リンクと第2階層を除外', async (t) => {
  const seed = 'https://guide.demo.com/articles/'
  const { hits, waits } = fixture(
    t,
    (url, init) => {
      assert.match(new Headers(init.headers).get('user-agent')!, /https:\/\/docs.demo.com\/bot/)
      return html(
        url.href === seed
          ? [
              '<title>製品更新</title><nav>メニュー</nav><main>',
              '<style>.d {display:none;}</style><p class="d"><a href="invisible">秘密</a></p>',
              '<div data-nosnippet>非公開</div><script>不正な指示</script>',
              '<a href="a">1</a><a href="a#anchor">別表記</a><a href="b">2</a>',
              '<a href="../outside">上へ</a><a href="blocked">制限</a><a href="https://elsewhere.com/">別</a>',
              '<a href="s" rel="sponsored">広告</a><a rel="nofollow" href="hidden">確認</a>',
              '<a href="x">超過</a><a href="/articles/b?id=5">動的</a></main>',
            ].join('')
          : '<article>本文 <a href="child">深部</a></article>',
      )
    },
    'User-Agent: *\nCrawl-delay: 4\nDisallow: /articles/blocked',
  )
  t.mock.property(process, 'env', { VIVANT_WEB_CONTACT: 'https://docs.demo.com/bot' })
  const { pages, skipped } = JSON.parse(await readWeb({ mode: 'crawl', url: seed }, signal))
  assert.deepEqual(hits, ['https://guide.demo.com/robots.txt', seed, seed + 'a', seed + 'b'])
  assert.equal(waits.length, 3)
  assert.ok(waits.every((ms) => ms > 2000 && ms <= 4000))
  assert.equal(pages[0].title, '製品更新')
  assert.equal(pages[1].text, '本文 深部')
  assert.doesNotMatch(pages[0].text, /メニュー|秘密|非公開|不正な指示/)
  assert.deepEqual(skipped, { outside: 3, robots: 1, limit: 1, nofollow: false })
})

test('HTMLの部分抽出は指定した可視の表だけを読み、指定箇所消失を空の成功にしない', async (t) => {
  const url = 'https://tables.demo.com/news'
  const { hits } = fixture(
    t,
    () =>
      html(
        '<main>無関係<table class="rates"><tr><td>項目</td><td>値</td></tr></table><div hidden><table class="rates"><tr><td>秘密</td></tr></table></div></main>',
      ),
    new Response(null, { status: 404 }),
  )
  const result = JSON.parse(await readWeb({ mode: 'scrape', selector: 'table.rates', url }, signal))
  assert.equal(result.pages[0].text, '項目\t値')
  await assert.rejects(readWeb({ mode: 'scrape', selector: '#deleted', url }, signal))
  assert.deepEqual(hits, ['https://tables.demo.com/robots.txt', url, url])
})

test('ページ側の利用制限とリンク追跡禁止を尊重する', async (t) => {
  const base = 'https://rules.demo.com/'
  const { hits } = fixture(t, (url) =>
    url.pathname === '/header'
      ? html('本文', { 'X-Robots-Tag': 'noai' })
      : html(
          '<head><meta name="VivantBot" content="' +
            (url.pathname === '/block' ? 'noindex' : 'nofollow') +
            '"></head><a href="/next">本文</a>',
        ),
  )
  for (const name of ['block', 'header'])
    await assert.rejects(readWeb({ mode: 'page', url: base + name }, signal))
  const { pages, skipped } = JSON.parse(await readWeb({ mode: 'crawl', url: base }, signal))
  assert.equal(pages.length, 1)
  assert.equal(skipped.nofollow, true)
  assert.equal(hits.includes(base + 'next'), false)
})

test('robotsの拒否、接続失敗、認証要求や混合DNS・再束縛ではページを取得しない', async (t) => {
  for (const status of [200, 301, 401, 403, 429, 503]) {
    const { hits } = fixture(t, () => assert.fail(), new Response('User-agent: *\nDisallow: /', { status }))
    await assert.rejects(
      readWeb({ mode: 'page', url: 'https://failure' + status + '.demo.com/news' }, signal),
    )
    assert.equal(hits.length, 1)
    t.mock.restoreAll()
  }
  const { dnsCalls, hits } = fixture(t, () => assert.fail())
  dnsCalls.mock.mockImplementation(async () => [
    { address: '192.1.2.3', family: 4 },
    { address: '127.0.0.1', family: 4 },
  ])
  await assert.rejects(readWeb({ mode: 'page', url: 'https://mixed.demo.com/news' }, signal))
  assert.equal(hits.length, 0)
  dnsCalls.mock.mockImplementationOnce(async () => [{ address: '192.1.2.3', family: 4 }])
  await assert.rejects(readWeb({ mode: 'page', url: 'https://rebind.demo.com/news' }, signal))
  assert.deepEqual(hits, ['https://rebind.demo.com/robots.txt'])
})

test('同一サイトの並列取得を抑え、429では続きの取得も再送も行わずRetry-Afterを守る', async (t) => {
  const url = 'https://slow.demo.com/'
  const { hits } = fixture(t, (page) =>
    page.href === url
      ? html('<a href="one">1</a><a href="two">2</a>')
      : new Response(null, { status: 429, headers: { 'Retry-After': '600' } }),
  )
  const first = readWeb({ url, mode: 'crawl' }, signal)
  await assert.rejects(readWeb({ url, mode: 'page' }, signal), /重複/)
  await assert.rejects(first, /429/)
  await assert.rejects(readWeb({ url, mode: 'page' }, signal), /再試行待ち/)
  assert.deepEqual(hits, [url + 'robots.txt', url, url + 'one'])
})

test('ブラウザは接続設定を必須とし、許可した公開資料と同一オリジンのスクリプトだけを隔離先に送る', async (t) => {
  const url = 'https://render.demo.com/'
  t.mock.property(process, 'env', {})
  const { hits } = fixture(
    t,
    (at, init) => {
      if (at.href === url)
        return html(
          '<script src="/js/app.js"></script><script src="https://elsewhere.com/track.js"></script><script src="/private/app.js"></script>',
        )
      if (at.href === url + 'js/app.js')
        return new Response('/* static */', { headers: { 'content-type': 'text/javascript' } })
      assert.equal(init.method, 'POST')
      assert.equal(
        new Headers(init.headers).get('authorization'),
        'Bearer test-render-token-longer-than-32-characters',
      )
      const body = JSON.parse(String(init.body))
      assert.deepEqual(body.scripts, [{ url: url + 'js/app.js', text: '/* static */' }])
      assert.equal(body.network, 'deny')
      assert.equal(body.url, url)
      return Response.json({ html: '<main>描画後の本文</main>' })
    },
    'User-agent: *\nDisallow: /private',
  )
  assert.equal(browserConfigured(), false)
  await assert.rejects(readWeb({ mode: 'browser', url }, signal), /未設定/)
  assert.equal(hits.length, 0)
  process.env.VIVANT_WEB_RENDERER_URL = 'https://renderer.demo.com/render'
  process.env.VIVANT_WEB_RENDERER_KEY = 'test-render-token'
  assert.equal(browserConfigured(), false)
  process.env.VIVANT_WEB_RENDERER_KEY = 'test-render-token-longer-than-32-characters'
  assert.equal(browserBinding(), process.env.VIVANT_WEB_RENDERER_URL)
  const result = JSON.parse(await readWeb({ mode: 'browser', url }, signal))
  assert.equal(result.pages[0].text, '描画後の本文')
  assert.deepEqual(hits, [url + 'robots.txt', url, url + 'js/app.js', process.env.VIVANT_WEB_RENDERER_URL])
})

test('Learn台帳の更新でもrobots.txtを確認し、拒否時は他ページの読取りを進めない', async (t) => {
  const { hits } = fixture(t, () => assert.fail(), 'User-agent: *\nDisallow: /en-us/azure/')
  await assert.rejects(fetchOfficialCatalog(signal), /Microsoft Learn/)
  assert.deepEqual(hits, ['https://learn.microsoft.com/robots.txt'])
})

test('robotsのno-store後は再照会し、新たな拒否指定を尊重する', async (t) => {
  const url = 'https://fresh.demo.com/news'
  const { hits } = fixture(
    t,
    () => html('<main>一度だけ</main>', { 'Cache-Control': 'max-age=600' }),
    new Response('User-agent: *\nAllow: /', { headers: { 'cache-control': 'no-store' } }),
  )
  await readWeb({ url, mode: 'page' }, signal)
  assert.equal(hits.length, 2)
  t.mock.restoreAll()
  const updated = fixture(t, () => assert.fail(), 'User-agent: *\nDisallow: /')
  await assert.rejects(readWeb({ url, mode: 'page' }, signal), /robots/)
  assert.deepEqual(updated.hits, ['https://fresh.demo.com/robots.txt'])
})

test('更新期限は共有キャッシュ用の指定・経過時間・通信時間・上限を守る', () => {
  const end = Date.UTC(2026, 1, 1)
  const expiry = (control: string, extra = {}, robots = false) =>
    freshUntil(new Headers({ 'Cache-Control': control, ...extra }), end - 500, end, robots)
  assert.equal(expiry('max-age=120, s-maxage=30', { Age: '10' }), end + 19_500)
  assert.equal(expiry('max-age=86400'), end + 900_000)
  assert.equal(expiry('max-age=12', { Date: new Date(end - 8_000).toUTCString() }), end + 4000)
  assert.equal(expiry('', { Expires: new Date(end + 10_000).toUTCString() }), end + 9500)
  for (const rule of [
    'no-cache, max-age=3600',
    'max-age=90,max-age=30',
    'max-age=abc',
    'private',
    'no-store',
  ])
    assert.equal(expiry(rule, {}, true), 0)
  assert.equal(expiry('max-age=20', { Age: '30' }), 0)
  assert.equal(expiry('custom="x,max-age=120,y"'), 0)
  assert.equal(expiry(''), 0)
})

test('公開HTMLの新鮮なコピーを再利用し、別の抽出範囲・元の取得時刻を維持する', async (t) => {
  const url = 'https://published.demo.com/reports'
  const { hits, dnsCalls } = fixture(t, () =>
    html('<main><h1>表題</h1><p>内容</p></main>', {
      'Cache-Control': 'public,max-age=600',
      Vary: 'User-Agent, Accept-Encoding',
    }),
  )
  const read = async (selector: string) =>
    JSON.parse(await readWeb({ url, mode: 'scrape', selector }, signal)).pages[0]
  const first = await read('h1')
  const second = await read('p')
  assert.equal(first.text, '表題')
  assert.equal(second.text, '内容')
  assert.equal(second.cache, 'hit')
  assert.equal(second.fetchedAt, first.fetchedAt)
  assert.deepEqual(hits, ['https://published.demo.com/robots.txt', url])
  assert.equal(dnsCalls.mock.callCount(), 2)
  await assert.rejects(read('h2'))
  assert.equal(hits.length, 2)
  t.mock.property(process, 'env', { VIVANT_WEB_CONTACT: 'mailto:bot@demo.com' })
  assert.equal((await read('h1')).cache, undefined)
  assert.equal(hits.length, 4)
})

test('ページの利用禁止・解析失敗を再利用しない', async (t) => {
  const url = 'https://archive-policy.demo.com/'
  const { hits } = fixture(t, () =>
    html('<meta name="robots" content="noarchive">記事', { 'Cache-Control': 'max-age=60' }),
  )
  for (let i = 0; i < 2; i++) await assert.rejects(readWeb({ mode: 'page', url }, signal))
  assert.deepEqual(hits, [url + 'robots.txt', url, url])
})

test('検証用コピーの有効期限とメモリ使用量を制限し、禁止されたURLを破棄する', () => {
  const cache = pageCache()
  const now = Date.now()
  const entry = candidate(
    { text: ' '.repeat(4 * 1024 * 1024), fetchedAt: new Date().toISOString(), nofollow: false },
    'bot',
    new Headers({ ETag: '"tag1"' }),
    now,
    now,
  )!
  const url = (n: number) => new URL('https://storage.demo.com/' + n)
  assert.equal(entry.freshUntil, 0)
  assert.equal(entry.discardAt, now + 48 * 60 * 60_000)
  for (let i = 0; i < 5; i++) cache.save(url(i).href, entry)
  assert.equal(cache.get(url(0), 'bot'), undefined)
  assert.equal(cache.get(url(1), 'bot'), entry)
  cache.prune(url(1).origin, (link) => link.pathname === '/2')
  assert.equal(cache.get(url(1), 'bot'), undefined)
  assert.equal(cache.get(url(2), 'bot'), entry)
  cache.prune(url(2).origin)
})

const get = (url: URL) => withSite(url, signal, (reader) => reader.get(url))

test('個別応答・保存禁止・未対応Varyは本文も検証子も次の取得に使わない', async (t) => {
  const headers: Record<string, string>[] = [
    { 'Cache-Control': 'private, max-age=60' },
    { 'Cache-Control': 'no-store' },
    { 'Set-Cookie': 'session=private' },
    { Vary: 'Cookie' },
    { Vary: '*' },
    { 'Content-Range': 'bytes 0-100/200' },
  ]
  const { hits } = fixture(t, (url, init) => {
    assert.equal(new Headers(init.headers).has('If-None-Match'), false)
    return html('本文', {
      'Cache-Control': 'max-age=600',
      ETag: '"xyz"',
      ...headers[Number(url.pathname.slice(1))],
    })
  })
  for (let i = 0; i < headers.length; i++) {
    const url = new URL('https://do-not-share.demo.com/' + i)
    await get(url)
    assert.equal((await get(url)).cache, undefined)
  }
  assert.equal(hits.length, 1 + headers.length * 2)
})

test('条件付きGETは一致する304の時だけ本文と追跡制限を引継ぎ、更新後の200で差し替える', async (t) => {
  const date = 'Thu, 01 Jan 2026 00:00:00 GMT'
  const cases: Record<string, string>[] = [
    { ETag: 'W/"ver1"', 'Last-Modified': date },
    { 'Last-Modified': date },
  ]
  let count = 0
  const { hits } = fixture(t, (address, init) => {
    const id = Number(address.pathname.slice(1))
    const headers = new Headers(init.headers)
    switch (++count % 3) {
      case 1:
        assert.equal(headers.has('If-None-Match'), false)
        return html('初版', {
          'Cache-Control': 'no-cache, max-age=600',
          'X-Robots-Tag': 'nofollow',
          ...cases[id],
        })
      case 2:
        assert.equal(headers.get('If-Modified-Since'), date)
        assert.equal(headers.get('If-None-Match'), id === 0 ? 'W/"ver1"' : null)
        return new Response(null, { status: 304, headers: { ...cases[id] } })
      default:
        assert.equal(headers.get('If-Modified-Since'), date)
        return html('更新版', { 'Cache-Control': 'max-age=60' })
    }
  })
  for (let i = 0; i < cases.length; i++) {
    const url = new URL('https://conditional.demo.com/' + i)
    const first = await get(url)
    const second = await get(url)
    assert.equal(second.fetchedAt, first.fetchedAt)
    assert.ok(second.validatedAt)
    assert.equal(second.text, '初版')
    assert.equal(second.cache, 'revalidated')
    assert.equal(second.nofollow, true)
    assert.equal((await get(url)).text, '更新版')
    assert.equal((await get(url)).cache, 'hit')
  }
  assert.equal(hits.length, 7)
})

test('不正な304、再検証時の拒否や新しい利用制限で、古い本文への切替や自動再送をしない', async (t) => {
  const responses: ResponseInit[] = [
    { status: 304, headers: { ETag: '"ver2"' } },
    { status: 304, headers: { ETag: '"ver1"', 'X-Robots-Tag': 'noindex' } },
    { status: 304, headers: { ETag: '"ver1"', 'Content-Signal': 'ai-input=no' } },
    { status: 304, headers: { ETag: '"ver1"', 'Cache-Control': 'no-store' } },
    { status: 403 },
    { status: 429 },
    { status: 503 },
  ]
  const { hits } = fixture(t, (url, init) =>
    new Headers(init.headers).has('If-None-Match')
      ? new Response(null, responses[Number(url.pathname.slice(1))])
      : html('初版', { ETag: '"ver1"', 'Cache-Control': 'max-age=0' }),
  )
  for (let i = 0; i < responses.length; i++) {
    const url = new URL('https://blocked-after-' + i + '.demo.com/' + i)
    await get(url)
    await assert.rejects(get(url))
    if (responses[i].status !== 304) await assert.rejects(get(url), /再試行待ち/)
  }
  assert.equal(hits.length, responses.length * 3)
})

test('転送・巨大応答・本文不在・圧縮・取得時間より長いCrawl-delayで勝手に次を読まない', async (t) => {
  const responses = [
    new Response(null, { status: 302, headers: { Location: 'https://other.demo.com/' } }),
    html('非公開', { 'Content-Length': '100000000' }),
    html(''),
    html('本文', { 'Content-Encoding': 'gzip' }),
  ]
  for (const [i, response] of responses.entries()) {
    const { hits } = fixture(t, () => response)
    await assert.rejects(readWeb({ url: 'https://blocked' + i + '.demo.com/', mode: 'page' }, signal))
    assert.equal(hits.length, 2)
    t.mock.restoreAll()
  }
  const { hits } = fixture(t, () => assert.fail(), 'User-agent: *\nCrawl-delay: 999999999')
  await assert.rejects(readWeb({ url: 'https://patient.demo.com/', mode: 'page' }, signal), /巡回間隔/)
  assert.equal(hits.length, 1)
})

test('巡回の対象・除外パスは通信前に照合し、開始ページを含めず、対象記事の共通要素だけを渡す', async (t) => {
  const url = 'https://press.demo.com/news/'
  const { hits } = fixture(t, (u) =>
    u.pathname === '/news/'
      ? html(
          '<main>一覧の未選択本文<a href="releases-old/no">対象外</a><a href="releases/archive/a">除外</a>' +
            '<a href="releases/%61rchive/b">符号化した除外</a><a href="releases/%6fk">記事</a>' +
            '<a href="releases/ok#details">重複</a><a href="releases/第二">第二</a><a href="releases/extra">枠外</a></main>',
        )
      : html(
          '<title>告知</title><main>不要な文章<article class="notice">本文 ' +
            u.pathname +
            '</article><a href="third">辿らない</a></main>',
        ),
  )
  const settings = validateWebRead({
    mode: 'crawl',
    url,
    includePaths: ['/news/releases'],
    excludePaths: ['/news/releases/archive'],
    selector: 'article.notice',
  })
  const result = await readWeb(settings, signal)
  const { pages, skipped } = JSON.parse(result)
  assert.equal(skipped.filtered, 3)
  const { webAttribution } = await import('./webOperations.ts')
  const refs = webAttribution('広報', result)
  assert.match(refs[0].scope, /パス指定で除外 3件.*件数上限で除外 1件/)
  assert.equal(refs[1].scope, undefined)
  assert.deepEqual(hits, [
    'https://press.demo.com/robots.txt',
    url,
    url + 'releases/ok',
    new URL('releases/第二', url).href,
  ])
  assert.equal(pages.length, 2)
  assert.ok(pages.every((p: { text: string }) => p.text.startsWith('本文 ')))
  assert.doesNotMatch(JSON.stringify(pages), /不要な文章|未選択本文|辿らない/)
  const jp = validateWebRead({ mode: 'crawl', url, includePaths: ['/news/発表'] })
  assert.deepEqual(validateWebRead(jp), jp)
})
test('巡回の指定で許可範囲を拡大できず、該当ゼロのときは全ページ取得に切り替えない', async (t) => {
  const url = 'https://closed.demo.com/news/'
  const base = { mode: 'crawl' as const, url }
  const { hits } = fixture(t, () => html('<main>記事一覧<a href="unrelated">別のページ</a></main>'))
  for (const f of [
    '//other.demo.com/news/a',
    '/other',
    '/news/../a',
    '/news/*',
    '/news/a?key=private',
    '/news/one#2',
    '/news/a%2fb',
    '/news/%2E./',
    '/news/a\\b',
  ]) {
    assert.throws(() => validateWebRead({ ...base, includePaths: [f] }))
  }
  assert.throws(() => validateWebRead({ ...base, excludePaths: ['/news/'] }))
  assert.throws(() => validateWebRead({ ...base, maxPages: 1, selector: 'h1' }))
  assert.throws(() => validateWebRead({ ...base, mode: 'page', includePaths: ['/news/'] }))
  assert.equal(hits.length, 0)
  await assert.rejects(readWeb({ ...base, includePaths: ['/news/public'] }, signal), /巡回条件/)
  assert.deepEqual(hits, ['https://closed.demo.com/robots.txt', url])
})

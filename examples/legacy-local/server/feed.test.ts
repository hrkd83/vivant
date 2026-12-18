import assert from 'node:assert/strict'
import test from 'node:test'
import { collectNews } from './feed.ts'

const openAI = 'https://openai.com/news/rss.xml'
const google = 'https://blog.google/innovation-and-ai/technology/ai/rss/'

function item(link: string, title = '記事', date = 'Tue, 02 Jan 2024 16:00:00 GMT') {
  return `<item><title>${title}</title><pubDate>${date}</pubDate><link>${link}</link>
    <description>転載しない本文</description></item>`
}

function rss(...items: string[]) {
  return new Response(`<rss version="2.0"><channel>${items.join('')}</channel></rss>`)
}

test('2つの固定RSSだけを読み、原典リンクごとに最新の5件を未承認の候補にする', async (t) => {
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    requests.push(url)
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.body, undefined)
    assert.equal(opts.headers, undefined)
    if (url === openAI) {
      return rss(
        item('https://openai.com/index/demo#part', '別の見出し', 'Tue, 02 Jan 2024 14:00:00 GMT'),
        item('https://openai.com/index/demo', '<![CDATA[Codex & AI]]>'),
        item('https://openai.com/index/other', 'AI &amp; research', 'Tue, 02 Jan 2024 16:30:00 GMT'),
      )
    }
    return rss(
      ...[1, 3, 2, 4].map((i) =>
        item(`https://blog.google/${i}`, `記事${i}`, `Tue, 02 Jan 2024 1${i}:00:00 +0000`),
      ),
    )
  })
  const articles = await collectNews()
  assert.deepEqual(requests, [openAI, google])
  assert.deepEqual(
    articles.map((a) => a.title),
    ['AI & research', 'Codex & AI', '記事4', '記事3', '記事2'],
  )
  const article = articles[1]
  assert.match(article.id, /^feed-[a-f0-9]{24}$/)
  assert.equal(article.date, '1/3')
  assert.match(article.evidence, /2024\/1\/3/)
  assert.equal(article.source, 'OpenAI')
  assert.ok(article.body.includes(article.url))
  assert.match(article.body, /Codex/)
  assert.doesNotMatch(JSON.stringify(articles), /転載しない本文/)
  assert.equal(article.approved, false)
  assert.equal(article.revision, 1)
  assert.equal(article.issue, null)
  assert.deepEqual(await collectNews(), articles)
})

test('片方が停止中でも、もう一方の安全な原典リンクだけを選ぶ', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === openAI) return new Response('', { status: 503 })
    return rss(
      item('https://blog.google.example.org/article'),
      item('https://user@blog.google/private'),
      item('javascript:alert(1)'),
      item('blob:https://blog.google/test'),
      item('https://blog.google/invalid', '日付なし', 'invalid'),
      item('https://blog.google/number', '数字のみ', '1'),
      item('https://blog.google/invalid-month', '存在しない日', 'Fri, 30 Feb 2024 00:00:00 GMT'),
      item('https://blog.google/new', '未来', 'Fri, 01 Jan 2100 00:00:00 GMT'),
      item('https://blog.google/verified'),
    )
  })
  const articles = await collectNews()
  assert.deepEqual(
    articles.map((a) => a.url),
    ['https://blog.google/verified'],
  )
})

test('通信失敗時は候補を捏造せず日本語で知らせる', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('offline')
  })
  await assert.rejects(collectNews(), /ネットワーク接続/)
})

test('配信日時が未来のときは端末時刻の確認を促す', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    rss(item(new URL('/future', url).href, '記事', 'Fri, 01 Jan 2100 00:00:00 GMT')),
  )
  await assert.rejects(collectNews(), /端末の時計/)
})

test('不正なXMLや外部実体を含む配信は採用しない', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (url: string) =>
      new Response(
        url === google ? '<rss><channel>' : '<!DOCTYPE rss [<!ENTITY ref SYSTEM "file:///tmp/x">]><rss/>',
      ),
  )
  await assert.rejects(collectNews(), /RSSの形式/)
})

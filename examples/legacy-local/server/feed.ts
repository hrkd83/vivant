import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import type { Article } from './news.ts'

const feeds = [
  { source: 'OpenAI', url: 'https://openai.com/news/rss.xml' },
  { source: 'Google', url: 'https://blog.google/innovation-and-ai/technology/ai/rss/' },
]
type Feed = (typeof feeds)[number]
type Headline = { source: string; title: string; url: string; published: number }

// 取得対象は固定した公式RSSのみ。記事URLは表示用で、サーバーから開かない。
async function fetchFeed(feed: Feed): Promise<string> {
  const response = await fetch(feed.url, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let xml = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return xml + decoder.decode()
      size += value.length
      if (size > 4 * 1024 * 1024) throw new Error('配信データが4MBを超えています')
      xml += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}

function headlines(feed: Feed, xml: string): Headline[] {
  const invalid = new Error('RSSの形式、日付、または記事リンクが正しくありません')
  if (/<!DOCTYPE/i.test(xml)) throw invalid
  const parser = new XMLParser({
    parseTagValue: false,
    isArray: (_, path) => path === 'rss.channel.item',
  })
  let items: unknown
  try {
    items = parser.parse(xml, true)?.rss?.channel?.item
  } catch {
    throw invalid
  }
  if (!Array.isArray(items)) throw invalid
  const origin = new URL(feed.url).origin
  const now = Date.now()
  const result: Headline[] = []
  let future = false
  for (const item of items) {
    if (
      typeof item?.title !== 'string' ||
      typeof item.link !== 'string' ||
      typeof item.pubDate !== 'string'
    )
      continue
    const title = item.title.replace(/\s+/g, ' ').trim()
    const link = URL.parse(item.link)
    if (
      !title ||
      title.length > 300 ||
      !link ||
      link.protocol !== 'https:' ||
      link.origin !== origin ||
      link.username ||
      link.password ||
      link.href.length > 2048
    )
      continue
    // 公式RSSはどちらもUTC表記。Date.parse が単独の数字なども日付と解釈するのを防ぐ。
    if (!/^[A-Za-z]{3}, \d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} (?:GMT|\+0000)$/.test(item.pubDate))
      continue
    const published = Date.parse(item.pubDate)
    if (
      !Number.isFinite(published) ||
      new Date(published).getUTCDate() !== Number(item.pubDate.split(' ')[1])
    )
      continue
    if (published > now) {
      future = true
      continue
    }
    link.hash = ''
    result.push({ source: feed.source, title, url: link.href, published })
  }
  if (result.length) return result
  if (future) throw new Error('発表日時が現在より先です。端末の時計を確認してください')
  throw invalid
}

const japanDate = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
})

function draft({ source, published, title, url }: Headline): Article {
  const fullDate = japanDate.format(published)
  const date = fullDate.slice(fullDate.indexOf('/') + 1)
  const product = title.match(
    /\b(?:Gemini|ChatGPT|Codex|Google Flow|NotebookLM|Veo|GPT-\d+(?:\.\d+)?)\b/i,
  )?.[0]
  return {
    id: 'feed-' + createHash('sha256').update(url).digest('hex').slice(0, 24),
    title,
    url,
    source,
    date,
    body: `${source}が${product ? product + 'に関する' : ''}記事を公開しました。詳しくは公式ブログをご覧ください。\n${url}`,
    reason: `${source}の公式RSSから選んだ新着記事です。仕事で役立つ点を原典で確認しましょう。`,
    evidence: `${fullDate}（日本時間）に掲載。公式RSSの見出しは「${title}」です。`,
    reviewer:
      '見出しとリンクをもとにした紹介案です。原典を読み、対象や利用条件を確認して日本語の投稿案に編集してください。',
    revision: 1,
    sourceVersion: 1,
    approved: false,
    issue: null,
  }
}

export async function collectNews(): Promise<Article[]> {
  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      let xml: string
      try {
        xml = await fetchFeed(feed)
      } catch (error) {
        if (error instanceof TypeError || error instanceof DOMException) {
          throw new Error('通信できません。ネットワーク接続を確認してください')
        }
        throw error
      }
      return headlines(feed, xml)
    }),
  )
  const stories = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  if (!stories.length) {
    const reasons = results.map((r, i) =>
      r.status === 'rejected' ? `${feeds[i].source}（${r.reason.message}）` : '',
    )
    throw new Error('公式RSSを取得できませんでした。' + reasons.join('、'))
  }
  const latest = new Map<string, Headline>()
  for (const story of stories.sort((a, b) => b.published - a.published)) {
    if (!latest.has(story.url)) latest.set(story.url, story)
    if (latest.size === 5) break
  }
  return Array.from(latest.values(), draft)
}

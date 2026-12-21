import { limits } from './limits.ts'
import { narrativeKeys } from './narrative.ts'
import type { CompanyPage, NarrativeFields } from './schema.ts'

export type Topic = keyof NarrativeFields | 'strategy'
export const topics: Topic[] = [...narrativeKeys, 'strategy']

// A heading, a PDF title or a URL can help find a passage. None of them
// establishes a fact or a permission. Only the numbered body goes to the model.
const markers: Record<Topic, RegExp> = {
  mission: /理念|存在意義|使命|ミッション|パーパス|志し|mission|purpose|philosophy/i,
  vision: /ビジョン|ヴィジョン|ありたい姿|あるべき姿|将来像|目指す|めざす|実現したい|vision|aspire/i,
  values:
    /バリュー|価値観|行動指針|行動規範|行動基準|大切に|大事に|私たちの約束|values|principles|culture/i,
  story:
    /沿革|創業|創立|設立|原点|歴史|創設|開業|創刊|きっかけ|創始|歩み|合併|発足|history|founded|established/i,
  priorities:
    /最優先|優先する|優先します|第一に|安全第一|よりも|何より|prioriti[sz]|takes?precedence|comes?first/i,
  boundaries:
    /人工知能|生成AI|AI利用|AIの|AIに|AIを|AIへ|自動判断|自動化された|automateddecision|artificialintelligence|humanoversight/i,
  strategy:
    /経営計画|事業計画|中期計画|中計|戦略|重点施策|重点領域|重点事業|成長投資|経営方針|事業方針|事業.{0,12}拡大|に注力|strateg|businessplan|mediumtermplan/i,
}
const compact = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '')
export function supports(topic: Topic, quote: string) {
  const text = compact(quote)
  // Keep business priorities separate from suggestions, and require an
  // actual AI restriction in the same sentence as the restricted action.
  if (topic === 'priorities')
    return text
      .split(/[。！？.!?]/)
      .some(
        (line) =>
          !/提案|推奨|検討中|最優先ではない/.test(line) &&
          /最優先|を第一に|安全第一|より(?:も)?.{1,25}を優先|に優先して|takes?precedence|(?:comes?|put.{1,30})first|prioriti[sz]e.{1,35}over/i.test(
            line,
          ),
      )
  if (topic === 'boundaries')
    return quote
      .normalize('NFKC')
      .split(/[。！？.!?]/)
      .some((sentence) => {
        const line = compact(sentence)
        return (
          !/提案|推奨|検討中|禁止しない|禁止していない/.test(line) &&
          (/\bAI\b/i.test(sentence) ||
            /人工知能|自動判断|自動意思決定|automateddecision|artificialintelligence/i.test(line)) &&
          /禁止|してはならない|してはいけない|を認めない|任せない|人間が.{0,15}(?:承認|判断|決定)|mustnot|prohibit|requirehumanapproval/i.test(
            line,
          ) &&
          /入力|出力|送信|公開|採用|審査|判定|承認|決定|判断|委任|契約|支払|操作|委ね|input|upload|send|decision|approv/i.test(
            line,
          )
        )
      })
  if (topic === 'strategy') return markers.strategy.test(text)
  return true
}

export type Passage = {
  doc: number
  page?: number
  offset: number
  text: string
  direct: Topic[]
}
type Ranked = Passage & {
  score: Partial<Record<Topic, number>>
}

// The block is also the exact citation. Never cross an extraction gap or a
// physical PDF page, even when the text layer has no paragraph boundaries.
function* blocks(source: CompanyPage, doc: number): Generator<Omit<Passage, 'direct'>> {
  const parts = source.kind === 'pdf' ? source.text.split('\f') : [source.text]
  let offset = 0
  for (const [index, part] of parts.entries()) {
    for (const span of part.split('\n[…抜粋…]\n')) {
      for (let at = 0; at < span.length;) {
        let text = span.slice(at, at + 200)
        if (at + text.length < span.length) {
          const end = Math.max(text.lastIndexOf('。'), text.lastIndexOf('\n'), text.lastIndexOf('. '))
          if (end >= 90) text = text.slice(0, end + 1)
          else if (/[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1)
        }
        at += text.length
        text = text.trim()
        if (text && !/[\u0000\p{Cs}]/u.test(text))
          yield { doc, offset: offset++, text, ...(parts.length > 1 && { page: index + 1 }) }
      }
    }
  }
}

function ranked(source: CompanyPage, doc: number, phrases: string[]) {
  const title = compact(source.name + ' ' + new URL(source.url).pathname)
  const hints = topics.filter((key) => markers[key].test(title))
  const passages: Ranked[] = []
  for (const block of blocks(source, doc)) {
    const body = compact(block.text)
    const direct = topics.filter((key) => markers[key].test(body))
    const previous = passages.at(-1)
    const score: Ranked['score'] = {}
    const bonus = (source.kind === 'pdf' ? 1 : 0) + (phrases.some((p) => block.text.includes(p)) ? 1 : 0)
    for (const key of topics) {
      const named = hints.includes(key)
      const strength = direct.includes(key) ? 12 : previous?.direct.includes(key) ? 6 : named ? 3 : 0
      if (strength) score[key] = strength + (named ? 4 : 0) + bonus
    }
    passages.push({ ...block, direct, score })
  }
  return passages
}

export function companyEvidence(pages: CompanyPage[], phrases: string[] = []) {
  const lists = new Map(topics.map((key) => [key, [] as Ranked[]]))
  const anchors: Ranked[] = []
  for (const [doc, source] of pages.entries()) {
    const items = ranked(source, doc, phrases)
    if (!items.length) continue
    // Give even a small, unlabelled site a voice. For a large report start
    // with its most relevant text, not the cover or a table of figures.
    const best = (item: Ranked) => Math.max(0, ...Object.values(item.score))
    anchors.push(items.reduce((a, b) => (best(a) >= best(b) ? a : b)))
    for (const [key, list] of lists) {
      const choices = items.filter((item) => item.score[key]).sort((a, b) => b.score[key]! - a.score[key]!)
      list.push(...choices.slice(0, 24))
    }
    if (source.text.length <= 1000) anchors.push(...items)
    else anchors.push(items[0])
  }
  for (const [key, list] of lists) list.sort((a, b) => b.score[key]! - a.score[key]! || a.offset - b.offset)

  const sent = new Set<string>()
  const included = new Set<number>()
  let serial = pages.length
  let remaining: number = limits.materials.characters
  return (needed: Topic[], refine = false) => {
    const batch = new Map<number, Passage>()
    const start = remaining
    // Balance the topics before taking more passages from a long IR report.
    // A second pass requires a positive hit in text that has not been sent.
    const candidates = refine ? [] : [...anchors]
    const buckets = needed.map((key) =>
      lists.get(key)!.filter((item) => !refine || (item.direct.includes(key) && supports(key, item.text))),
    )
    for (let i = 0; buckets.some((bucket) => bucket[i]); i++)
      for (const bucket of buckets) if (bucket[i]) candidates.push(bucket[i])
    const unique = new Map<string, Ranked>()
    for (const item of candidates) {
      const id = compact(item.text)
      if (!sent.has(id) && !unique.has(id)) unique.set(id, item)
    }
    const fits = [...unique.values()].reduce((sum, item) => sum + item.text.length, 0) <= remaining
    for (const [id, item] of unique) {
      if (item.text.length > remaining) continue
      if (batch.size >= 300 || (!refine && !fits && start - remaining >= 28_000)) break
      batch.set(included.has(item.doc) ? ++serial : item.doc + 1, item)
      included.add(item.doc)
      sent.add(id)
      remaining -= item.text.length
    }
    return batch
  }
}

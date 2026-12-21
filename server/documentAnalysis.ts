import { limits } from './limits.ts'

type Model = 'read' | 'layout'
const { ocrPages, pdfCharacters } = limits.company
const financialTitle =
  /財務(?:諸表|指標|データ|ハイライト)|決算(?:短信|説明資料)|業績(?:推移|ハイライト)|貸借対照表|損益計算書|キャッシュフロー計算書|ファクトブック|financial(?:statements?|results?|highlights?|data)|balancesheet|incomestatement|cashflowstatement|factbook/i
const metric =
  /(?:売上高|売上収益|純利益|総資産|経常利益|営業利益率?|自己資本比率|売上総利益|営業収益|ROE|ROIC|EBITDA|EPS|revenue|net income|operating profit)(?:\s{0,8}\(?(?:[百千億万]*円|%|[a-z]{3})\)?)?\s{0,8}[:|]?\s{0,8}[¥$▲△+-]?\d/i
const quantity = /^[¥$▲△+-]?\d[\d,.]*(?:%|[百千億万]*円|人|名|件|倍)?$/

// A title alone is not evidence that a readable page needs reprocessing.
// Require repeated cells or column breaks, not dates in narrative prose.
function layout(page: string) {
  let columns = 0,
    rows = 0,
    figures = 0,
    metrics = 0
  for (const line of page.split('\n')) {
    const text = line.trim()
    if (!text || text.length > 1000) continue
    const cells = text.split(/\t+| {3,}|[|│┃]/).filter((s) => s.trim())
    if (cells.length >= 3 && ++rows >= 2) return true
    if (cells.length >= 2 && ++columns >= 3) return true
    const numbers = text.split(/[\s|│┃]+/).filter((s) => quantity.test(s))
    if (numbers.length >= 2 && ++figures >= 2) return true
    if (metric.test(text) && !/[。!?]$/.test(text)) {
      if (numbers.length >= 2 || ++metrics >= 2) return true
    }
  }
  return false
}

function sparse(page: string) {
  const body = page.replace(/^(?:page|p\.?)?[ \t]*\d+(?:[ \t]*(?:\/|of)[ \t]*\d+)?[ \t]*$/gim, '').trim()
  if (!body) return true
  // Keep short, complete phrases and ordinary section dividers local.
  if (
    /[。.!?]$/.test(body) ||
    /^(?:目次|会社概要|経営理念|企業理念|沿革|ビジョン|ミッション|バリュー|contents|mission|vision|values)$/i.test(
      body,
    )
  )
    return false
  return body.replace(/[^\p{L}\p{N}]/gu, '').length < 9
}

export function documentPlan(
  text: string | undefined,
  name = '',
): { model: Model; pages: string } | undefined {
  const financial = financialTitle.test(name.normalize('NFKC').replace(/[\s_-]+/g, ''))
  if (!text?.trim()) return { model: financial ? 'layout' : 'read', pages: '1-' + ocrPages }
  const selected: number[] = []
  let table = false
  for (const [index, raw] of text.split('\f', ocrPages).entries()) {
    const page = raw.normalize('NFKC')
    if (layout(page)) table = true
    else if (!sparse(page)) continue
    else if (financialTitle.test(page)) table = true
    selected.push(index + 1)
  }
  // Layout includes OCR. Mixed documents still need only one request.
  if (!selected.length) return
  return { model: table || financial ? 'layout' : 'read', pages: selected.join(',') }
}

function mergePage(local: string, remote: string, model: Model) {
  if (!remote.trim()) return local
  if (!local.trim()) return remote
  const compact = (s: string) => s.normalize('NFC').replace(/\s+/g, '')
  const a = compact(local),
    b = compact(remote)
  if (a === b) return model === 'layout' ? remote : local
  if (a.includes(b)) return local
  if (b.includes(a)) return remote
  // Partial OCR can omit headings or footnotes. Keep complementary text on
  // the same physical page, suppressing exact line duplicates.
  const [first, second] = model === 'layout' ? [remote, local] : [local, remote]
  const seen = new Set(first.split('\n').map(compact))
  const extra = second.split('\n').filter((line) => line.trim() && !seen.has(compact(line)))
  return extra.length ? first + '\n' + extra.join('\n') : first
}

export function mergeDocumentText(local: string | undefined, remote: string, model: Model): string {
  const base = local ?? ''
  if (!remote.trim() || remote.length > pdfCharacters) return base
  const additions = remote.split('\f', ocrPages)
  if (!base.trim() && !base.includes('\f')) return additions.join('\f')
  const pages = base.split('\f')
  let size = base.length
  for (const [index, result] of additions.entries()) {
    if (index >= pages.length) break
    const merged = mergePage(pages[index], result, model)
    const delta = merged.length - pages[index].length
    if (size + delta > pdfCharacters) continue
    pages[index] = merged
    size += delta
  }
  return pages.join('\f')
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function within(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < limit
}

// The OCR text already contains each page's lines. Add only unambiguous
// single-page grids, leaving missing cells empty and never repeating totals.
function grid(table: Record<string, unknown>, cells: unknown[], pageCount: number) {
  let page: number | undefined
  function samePage(regions: unknown) {
    if (!Array.isArray(regions) || regions.length !== 1) return false
    const index = regions[0]?.pageNumber
    if (!within(index, pageCount + 1) || !index || (page !== undefined && index !== page)) return false
    page = index
    return true
  }
  if (table.boundingRegions !== undefined && !samePage(table.boundingRegions)) return
  const rows: string[][] = []
  let width = 0
  let characters = 0
  for (const cell of cells) {
    if (!record(cell)) return
    if (cell.boundingRegions !== undefined) {
      if (!samePage(cell.boundingRegions)) return
    } else if (table.boundingRegions === undefined) return
    const { rowIndex, columnIndex, content } = cell
    if (
      !within(rowIndex, 256) ||
      !within(columnIndex, 64) ||
      typeof content !== 'string' ||
      content.length > 2048 ||
      /[|\x00-\x08\x0e-\x1f\x7f]/.test(content)
    )
      return
    characters += content.length
    if (characters > 65536) return
    const row = (rows[rowIndex] ??= [])
    if (row[columnIndex] !== undefined) return
    row[columnIndex] = content.replace(/\s+/g, ' ').trim()
    width = Math.max(width, columnIndex + 1)
  }
  if (
    !page ||
    width < 2 ||
    rows.length * width > 4096 ||
    (table.rowCount !== undefined && table.rowCount !== rows.length) ||
    (table.columnCount !== undefined && table.columnCount !== width)
  )
    return
  const lines: string[] = []
  for (const row of rows) {
    if (!row || !row.some(Boolean)) return
    row.length = width
    lines.push(row.join(' | '))
  }
  return { page, text: lines.join('\n') }
}

export function layoutText(result: unknown, fallback: string): string {
  if (!record(result) || !Array.isArray(result.tables) || fallback.length >= pdfCharacters) return fallback
  const pages = fallback.split('\f', ocrPages + 1)
  if (pages.length > ocrPages) return fallback
  let remaining = pdfCharacters - fallback.length
  let budget = 8192
  for (const table of result.tables.slice(0, 64)) {
    if (!record(table) || !Array.isArray(table.cells) || !table.cells.length || table.cells.length > 4096)
      continue
    budget -= table.cells.length
    if (budget < 0) break
    const item = grid(table, table.cells, pages.length)
    if (!item) continue
    const index = item.page - 1
    const addition = (pages[index] ? '\n' : '') + item.text
    if (addition.length > remaining || pages[index].includes(item.text)) continue
    pages[index] += addition
    remaining -= addition.length
  }
  return pages.join('\f')
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { documentPlan, layoutText, mergeDocumentText } from './documentAnalysis.ts'
import { limits } from './limits.ts'

const prose = '2024年に創業し、2025年に工房を移しました。\n今年度の売上高は前年を上回りました。'
const table = '項目 | 2024年度 | 2025年度\n売上高 | １，３００ | ２，０００'
const join = (...pages: string[]) => pages.join('\f')

test('文字層がないときだけ、文書名を手掛かりに先頭10ページをまとめて対象にする', () => {
  for (const empty of [undefined, '', '  \f\n']) {
    assert.deepEqual(documentPlan(empty, '企業理念'), { model: 'read', pages: '1-10' })
    for (const name of ['連結財務諸表.pdf', 'Financial_Statements.pdf', '第3四半期 決算短信'])
      assert.deepEqual(documentPlan(empty, name), { model: 'layout', pages: '1-10' })
  }
})

test('普通の段落・目次・短い標語・単発の数値はタイトルにかかわらずローカルに残す', () => {
  const body = join('目次', '働きやすく。', prose, '売上高 2,300万円\n今年度の重点領域を発表しました。')
  assert.equal(documentPlan(body, '財務諸表'), undefined)
  assert.equal(documentPlan(join(...Array(10).fill(prose), table, '')), undefined)
})

test('文字が欠けたページを指定し、表が混ざる場合もLayoutの1回にまとめる', () => {
  assert.deepEqual(documentPlan(join(prose, '', prose, 'p. 4', '図'), '製品カタログ'), {
    model: 'read',
    pages: '2,4,5',
  })
  assert.deepEqual(documentPlan(join(prose, '', table, ...Array(6).fill(prose), '10', table)), {
    model: 'layout',
    pages: '2,3,10',
  })
})

test('表、財務指標、段組みを複数行の規則性から判別する', () => {
  for (const item of [
    table,
    '売上高（百万円） 4,000\n営業利益率：１５．０％',
    '前年度 200円 300円\n今年度 240円 310円',
    '商品\t売上\t仕入\n文房具\t増加\t横ばい',
    '左の見出し    右の見出し\n技術を守る    新しい工夫\n地域の連携    海外への展開',
  ])
    assert.deepEqual(documentPlan(join(prose, item), '毎月のお知らせ'), { model: 'layout', pages: '2' })
})

test('指定外のページ、空白の表紙、10ページ以降を動かさずに読み取ったページだけを補う', () => {
  const local = join('', prose, '', ...Array(7).fill(prose), '原文のみの11ページ', '')
  const remote = join('', '', '工房の写真', ...Array(7).fill(''), '対象外')
  const result = mergeDocumentText(local, remote, 'read')
  assert.equal(result, join('', prose, '工房の写真', ...Array(7).fill(prose), '原文のみの11ページ', ''))
  assert.equal(mergeDocumentText(undefined, join('', '画像内の文字'), 'read'), join('', '画像内の文字'))
  assert.equal(mergeDocumentText('\f\f', '表紙', 'read'), '表紙\f\f')
  assert.equal(mergeDocumentText(local, '\f \f', 'layout'), local)
})

test('Layoutの列順を優先し、OCRから抜けた脚注や元の見出しを残す', () => {
  assert.equal(mergeDocumentText('表題\n脚注', '表題\n' + table, 'layout'), '表題\n' + table + '\n脚注')
  assert.equal(mergeDocumentText('表題', '表題\n説明', 'read'), '表題\n説明')
  assert.equal(mergeDocumentText('表題\n説明', '表題', 'read'), '表題\n説明')
  assert.equal(mergeDocumentText('左 右', '左\t右', 'layout'), '左\t右')
  assert.equal(mergeDocumentText('左 右', '左\t右', 'read'), '左 右')
})

test('統合後も本文上限を維持し、後半のローカル本文を切り落とさない', () => {
  const local = join('', '文'.repeat(limits.company.pdfCharacters - 1))
  assert.equal(mergeDocumentText(local, '追加分', 'read'), local)
  assert.equal(mergeDocumentText(prose, '文'.repeat(limits.company.pdfCharacters + 1), 'layout'), prose)
})

const cells = [
  { rowIndex: 1, columnIndex: 2, content: '42' },
  { rowIndex: 0, columnIndex: 2, content: '今年度' },
  { rowIndex: 1, columnIndex: 0, content: '売上高\n（百万円）' },
  { rowIndex: 0, columnIndex: 1, content: '前年度' },
  { rowIndex: 0, columnIndex: 0, content: '項目' },
]
const regions = (pageNumber: number) => [{ pageNumber }]
const grid = { rowCount: 2, columnCount: 3, boundingRegions: regions(2), cells }

test('表のセルを行列の位置順に復元し、空欄を埋めず、元ページの末尾だけに追記する', () => {
  const original = join('', '財務状況', '会社概要')
  const expected = join('', '財務状況\n項目 | 前年度 | 今年度\n売上高 （百万円） |  | 42', '会社概要')
  const byCell = { cells: cells.map((c) => ({ ...c, boundingRegions: regions(2) })) }
  for (const entry of [grid, byCell]) {
    const text = layoutText({ tables: [entry, entry] }, original)
    assert.equal(text, expected)
    assert.equal(mergeDocumentText(join('表紙', '', '会社概要'), text, 'layout'), '表紙' + expected)
  }
})

test('ページ不明・複数ページ・位置の競合や異常に大きな表はOCR本文だけを残す', () => {
  const original = join('', '原文', '')
  for (const bad of [
    { cells },
    { ...grid, boundingRegions: regions(0) },
    { ...grid, boundingRegions: regions(4) },
    { ...grid, boundingRegions: [...regions(1), ...regions(2)] },
    { ...grid, cells: cells.map((c, i) => ({ ...c, boundingRegions: regions(i === 0 ? 1 : 2) })) },
    { ...grid, cells: [...cells, cells[0]] },
    { ...grid, cells: [...cells, { ...cells[0], rowIndex: -1 }] },
    { ...grid, cells: [...cells, { ...cells[0], columnIndex: 1.5 }] },
    { ...grid, cells: [...cells, { ...cells[0], columnIndex: 1e9 }] },
    { ...grid, cells: Array(4097).fill(cells[0]) },
  ])
    assert.equal(layoutText({ tables: [bad] }, original), original)
  assert.equal(layoutText(null, original), original)
  const long = join('', '文'.repeat(limits.company.pdfCharacters - 2))
  assert.equal(layoutText({ tables: [grid] }, long), long)
})

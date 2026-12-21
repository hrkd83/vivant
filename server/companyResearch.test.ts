import assert from 'node:assert/strict'
import test from 'node:test'
import { makeNarrative } from './narrative.ts'
import { checkedResearch, reviewSources, changedReferences } from './companyResearch.ts'
import { ocrText } from './companyServices.ts'
import { extractCompanyPdf } from './narrativeSources.ts'
import type { CompanyResearch } from './schema.ts'

const url = 'https://company.demo.com/'
const research: CompanyResearch = {
  url,
  scope: '全社',
  profile: [{ label: '組織構成', value: '単独', evidence: '訂正', confidence: 'high' }],
  strategy: [{ name: '計画', url: url + 'plan.pdf', text: '今後の目標', quote: '次期の目標', page: 2 }],
}
const fields = {
  mission: '存在意義',
  vision: '将来像',
  values: '誠実',
  story: '',
  priorities: '',
  boundaries: '',
}

test('プレビューは空欄を未確定とし、登録時は必須項目を省略できない', () => {
  const preview = makeNarrative(fields, 1, true)
  assert.equal(Object.values(preview.principles).filter((p) => p.includes('未確定')).length, 2)
  assert.throws(() => makeNarrative(fields, 1))
  assert.throws(() => makeNarrative({ ...fields, mission: '文'.repeat(601) }, 1, true))
})

test('採用した調査結果はサーバーで再構築し、版の時刻と同一サイトに限定する', () => {
  const at = new Date().toISOString()
  const input = { ...research, reviewedAt: 'custom', documents: [{ text: '未採用' }] }
  assert.deepEqual(checkedResearch(input, at), { ...research, reviewedAt: at })
  for (const partial of [
    { url: 'https://example.net/' },
    { url: url + '?id=1' },
    { scope: '文'.repeat(201) },
    { profile: [...research.profile, ...research.profile] },
    { strategy: Array(7).fill(research.strategy[0]) },
    { profile: [{ ...research.profile[0], url: 'http://example.net/' }] },
  ])
    assert.throws(() => checkedResearch({ ...research, ...partial }, at))
  for (const item of [
    { page: 0 },
    { page: 301 },
    { page: 1.5 },
    { quote: '文'.repeat(201) },
    { url: 'file:///tmp/a' },
    { url: url + 'login/' },
  ])
    assert.throws(() =>
      checkedResearch({ ...research, strategy: [{ ...research.strategy[0], ...item }] }, at),
    )
})

test('引用の点検では同じ資料をまとめ、他サイトや手動資料を取得せず、移動したページも知らせる', () => {
  const doc = research.strategy[0]
  const { sources } = reviewSources({
    ...makeNarrative(fields, 1, true),
    research,
    sources: [
      { kind: 'pdf', url: doc.url, name: doc.name, quotes: { vision: '新たな未来' }, pages: { vision: 1 } },
      { kind: 'html', url: 'https://external.demo.com/', name: '外部', quotes: { values: '正確' } },
      { url: url + 'manual.pdf', name: '手動', quotes: { values: '誠実' } },
    ],
  })
  assert.equal(sources.length, 1)
  const refs = sources[0].refs
  assert.equal(refs.length, 2)
  assert.deepEqual(changedReferences('新たな\n未来\f次期の 目標', refs), [])
  assert.deepEqual(changedReferences('新たな未来 次期の目標\f変更', refs), ['経営戦略'])
})

test('OCRで得たページは欠落した表紙の位置を保ち、番号不明なら本文だけを使う', () => {
  assert.equal(ocrText('本文', [{ pageNumber: 2, lines: [{ content: '本文' }] }]), '\f本文')
  assert.equal(ocrText('全体\f本文', [{ lines: [] }]), '全体 本文')
})

test('実PDFの空白ページを保持し、本文と物理ページの対応を崩さない', async () => {
  const body = 'BT /F1 12 Tf 10 50 Td (Mission) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [3 0 R 4 0 R 5 0 R] /MediaBox [0 0 250 250] >>',
    '<< /Type /Page /Parent 2 0 R >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 6 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + body.length + ' >>\nstream\n' + body + '\nendstream',
  ]
  let doc = '%PDF-1.4\n',
    xref = 'xref\n0 8\n0000000000 65535 f \n'
  for (const [i, part] of objects.entries()) {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += String(i + 1) + ' 0 obj\n' + part + '\nendobj\n'
  }
  const bytes = Buffer.from(
    doc + xref + 'trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n' + doc.length + '\n%%EOF\n',
  )
  assert.equal(await extractCompanyPdf(bytes, AbortSignal.timeout(12000)), '\fMission\f')
})

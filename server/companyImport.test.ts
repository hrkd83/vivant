import assert from 'node:assert/strict'
import { recordCharges } from './usage.ts'
import { analyzedPages } from './documentCharge.ts'
import test, { type TestContext } from 'node:test'
import { excerpts } from './companyImport.ts'
import { languageReader, documentReader } from './companyServices.ts'
import { checkedCitations, organizeCompany } from './narrativeImport.ts'
import { limits } from './limits.ts'
import { routeHash, setBindings } from './pluginBindings.ts'
import type { CompanyPage } from './schema.ts'
import { extractSource } from './narrativeSources.ts'

const page = (text: string, kind: CompanyPage['kind'] = 'html'): CompanyPage => ({
  name: '機密の資料名',
  url: 'https://site.demo.com/company?id=2',
  kind,
  text,
})

test('長い統合報告書の後半と他の資料から偏りなく取得し、抜粋と複数の引用を照合する', async (t) => {
  const model = {
    id: 'sim',
    protocol: 'LLM',
    model: 'sim',
    name: 'sim',
    url: 'https://example.invalid/sim',
  }
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model]) })
  const long = page('決算資料'.repeat(42000) + '経営計画・ビジョン。地域で一番身近な窓口へ。', 'pdf')
  const pages = excerpts([
    long,
    page('創業は1942年。'),
    ...Array.from({ length: 22 }, () => page('備考'.repeat(2000))),
  ])
  assert.equal(pages.length, 24)
  assert.ok(pages.reduce((n, d) => d.text.length + n, 0) <= limits.materials.characters)
  assert.match(pages[0].text, /地域で一番/)
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, model.url)
    assert.doesNotMatch(String(init.body), /機密の資料名|site.demo.com/)
    const content = JSON.stringify({
      mission: { value: '架空', source: 1, quote: '見つからない' },
      vision: { value: '地域で一番身近な窓口へ', source: 1, quote: '地域で一番身近な窓口へ。' },
      story: {
        value: '1942年創業、地域密着の窓口を目指す。',
        source: 2,
        quote: '創業は1942年。',
        support: [{ source: 1, quote: '地域で一番身近な窓口へ。' }],
      },
      priorities: {
        value: '売上より品質',
        source: 2,
        quote: '創業は1942年。',
        support: [{ source: 9, quote: '架空' }],
      },
      boundaries: { value: '送信を禁止', source: 2, quote: '創業は1942年。' },
    })
    return Response.json({ choices: [{ message: { role: 'assistant', content } }] })
  })
  const result = await organizeCompany(model.id, pages, t.signal)
  assert.deepEqual(Object.keys(result.fields), ['vision', 'story'])
  assert.deepEqual(checkedCitations(result.sources), result.sources)
  assert.equal(result.sources[0].url, long.url)
  assert.equal(result.sources[0].kind, 'pdf')
  assert.equal(result.sources.filter((s) => s.quotes.story).length, 2)
})

const endpoint = 'https://read-demo.cognitiveservices.azure.com'
const operation =
  endpoint +
  '/documentintelligence/documentModels/prebuilt-read/analyzeResults/44444444-3333-1234-abcd-889997771111?api-version=2024-11-30'
const key = 'synthetic-key-test'
function configure(t: TestContext) {
  const connection = { endpoint, deployment: '', auth: 'key' as const, keyEnv: 'VIVANT_MODEL_KEY_DEMO' }
  t.mock.property(process, 'env', { [connection.keyEnv]: key })
  t.after(
    setBindings(
      ['azure:document-read', 'azure:language'].map((id) => {
        const route = { ...connection, deployment: id }
        return { id, connection: route, binding: routeHash(id, route), enabled: true }
      }),
    ),
  )
}

test('OCRは利用許可済みの固定パスだけを使い、リダイレクトと別サイトの結果URLを拒否する', async (t) => {
  const measurements: unknown[] = []
  recordCharges(async ({ documentModel, documentPages }) => {
    measurements.push([documentModel, documentPages])
  })
  t.after(() => recordCharges())
  assert.throws(() => documentReader())
  configure(t)
  const read = documentReader()
  const data = Buffer.from('%PDF-1.7 sample')
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    assert.equal(init.redirect, 'error')
    assert.equal((init.headers as Record<string, string>)['Ocp-Apim-Subscription-Key'], key)
    if (calls.length === 3) {
      assert.equal(url, operation)
      return Response.json({
        status: 'succeeded',
        analyzeResult: {
          content: '企業理念',
          pages: [{ pageNumber: 1 }, { pageNumber: 2 }],
        },
      })
    }
    assert.ok(url.includes('/prebuilt-read:analyze?api-version=2024-11-30&pages=1-10'))
    assert.deepEqual(JSON.parse(String(init.body)), { base64Source: data.toString('base64') })
    return new Response(null, {
      status: 202,
      headers: {
        'operation-location':
          calls.length === 1 ? operation.replace('read-demo.', 'elsewhere.') : operation + '&ignore=1',
      },
    })
  })
  await assert.rejects(read(data, t.signal))
  assert.equal(await read(data, t.signal), '企業理念')
  const undo = setBindings([])
  await assert.rejects(read(data, t.signal))
  undo()
  assert.equal(calls.length, 3)
  assert.deepEqual(measurements, [
    ['read', undefined],
    ['read', 2],
  ])
})

test('解析済みのページだけを数え、範囲外・重複・異なるモデルを請求対象にしない', () => {
  const plan = { model: 'layout', pages: '2,5' } as const
  const result = (...numbers: unknown[]) => ({
    modelId: 'prebuilt-layout',
    pages: numbers.map((pageNumber) => ({ pageNumber })),
  })
  assert.equal(analyzedPages(result(2, 5), plan), 2)
  assert.equal(analyzedPages(result(5), plan), 1)
  for (const reply of [
    undefined,
    {},
    result(),
    result(2, 2),
    result(1),
    result(5, 2),
    result('2'),
    { ...result(2), modelId: 'prebuilt-read' },
  ])
    assert.equal(analyzedPages(reply, plan), undefined)
  for (const n of [0, 11, 1.2, null])
    assert.equal(analyzedPages(result(n), { ...plan, pages: '1-10' }), undefined)
})
test('Languageは承認済みの接続で、抜粋にある語だけを利用する', async (t) => {
  configure(t)
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint + '/language/:analyze-text?api-version=2024-11-01')
    const body = JSON.parse(String(init.body))
    assert.equal(body.kind, 'KeyPhraseExtraction')
    assert.equal(body.analysisInput.documents.length, 5)
    assert.equal(body.analysisInput.documents[0].text.length, 3000)
    return Response.json({ results: { documents: [{ id: '0', keyPhrases: ['再生技術', '別の文字列'] }] } })
  })
  assert.deepEqual(await languageReader()(Array(8).fill('再生技術'.repeat(810)), t.signal), ['再生技術'])
})
test('PDFの構文エラーはOCRに転送せず空の文字層だけを任意送信する', async (t) => {
  const read = t.mock.fn(async () => '代表メッセージ')
  await assert.rejects(extractSource({ name: 'test.pdf', bytes: Buffer.from('bad') }, t.signal, read))
  const doc = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] >>\nendobj\ntrailer\n<< /Size 4 /Root 1 0 R >>\n%%EOF\n',
  )
  const input = { name: 'image.pdf', bytes: doc }
  await assert.rejects(extractSource(input, t.signal), /本文/)
  assert.equal((await extractSource(input, t.signal, read)).text, '代表メッセージ')
  assert.equal(read.mock.callCount(), 1)
})

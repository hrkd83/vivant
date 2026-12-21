import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { limits } from './limits.ts'
import { checkedCitations, organizeCompany } from './narrativeImport.ts'
import type { CompanyPage } from './schema.ts'

type Excerpt = { 番号: number; 文書: number; ページ?: number; 本文: string }
const model = { id: 'sim', protocol: 'LLM', model: 'sim', name: 'sim', url: 'https://example.invalid/sim' }
const page = (text: string, n = 0, kind: CompanyPage['kind'] = 'html'): CompanyPage => ({
  name: '転送しない資料名',
  url: 'https://site.demo.com/company/' + n,
  text,
  kind,
})

function fixture(t: TestContext, reply: (docs: Excerpt[], pass: number) => object) {
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model]) })
  const calls: { system: string; docs: Excerpt[]; url: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body))
    const { 資料: docs } = JSON.parse(messages[1].content)
    calls.push({ system: messages[0].content, docs, url })
    const content = JSON.stringify(reply(docs, calls.length))
    return Response.json({ choices: [{ message: { role: '*********', content } }] })
  })
  return calls
}

test('本文の番号からPDFの原文と実ページを復元し、経営方針と運用規則を分ける', async (t) => {
  const plan = '中期経営計画では、地域の工房への投資を拡大する。'
  const goal = '長期ビジョンは、だれもが歩いて通える工房。'
  const story = '1950年に設立。AIは透明性を重視する。'
  const report = page('会計資料'.repeat(30_000) + '\f\f' + plan + '\f' + goal, 1, 'pdf')
  const calls = fixture(t, (docs) => {
    const id = (text: string) => docs.find((d) => d.本文 === text)?.番号
    return {
      mission: { source: 999, value: '架空の記載' },
      story: { source: id(story), value: '1987年創業' },
      vision: { source: id(goal), value: '歩いて通える工房' },
      priorities: { source: id(plan), value: '利益より投資を優先' },
      boundaries: { source: id(story), value: 'AIによる融資判断' },
      strategy: [
        { source: id(plan), text: '地域の工房への投資を拡大' },
        { source: id(plan), text: '工房に100万円を投資' },
      ],
    }
  })
  const result = await organizeCompany(model.id, [page(story), report], t.signal)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, model.url)
  assert.doesNotMatch(JSON.stringify(calls), /転送しない|site\.demo\.com/)
  assert.deepEqual(result.fields, { vision: '歩いて通える工房' })
  assert.equal(result.sources[0].quotes.vision, goal)
  assert.deepEqual(result.sources[0].pages, { vision: 4 })
  assert.deepEqual(checkedCitations(result.sources), result.sources)
  assert.deepEqual(result.strategy, [
    { text: '地域の工房への投資を拡大', quote: plan, name: report.name, url: report.url, page: 3 },
  ])
})

test('実ページを特定できないOCRには番号を付けず、明記された制限だけを採用する', async (t) => {
  const text = '納期よりも安全を優先します。生成AIへの個人情報の入力は禁止します。'
  fixture(t, () => ({
    priorities: { source: 1, value: '納期よりも安全を優先' },
    boundaries: { source: 1, value: '個人情報の入力' },
  }))
  const result = await organizeCompany(model.id, [page(text, 1, 'pdf')], t.signal)
  assert.deepEqual(result.fields, { priorities: '納期よりも安全を優先', boundaries: '個人情報の入力' })
  assert.equal(result.sources[0].pages, undefined)
  const ref = result.sources[0]
  for (const n of [0, -1, 301, 1.5])
    assert.throws(() => checkedCitations([{ ...ref, pages: { boundaries: n } }]))
  assert.throws(() => checkedCitations([{ ...ref, pages: { mission: 1 } }]))
  assert.throws(() => checkedCitations([{ ...ref, kind: 'html', pages: { priorities: 1 } }]))
})

const purpose = '存在意義は地域のつくり手を支えること。'
const reports = [
  page(purpose),
  ...Array.from({ length: 12 }, (_, i) =>
    page(
      Array.from({ length: 24 }, (_, j) =>
        ('ビジョン' + i + '-' + j + ' 地域に工房を。').padEnd(190, '文'),
      ).join('\f'),
      i + 1,
      'pdf',
    ),
  ),
]

test('新しい裏付けがある未充足項目だけを再分析し、二回合計の文字数を制限する', async (t) => {
  const calls = fixture(t, (docs, pass) =>
    pass === 1
      ? { mission: { source: 1, value: purpose } }
      : {
          mission: { source: docs[0].番号, value: '上書き不可' },
          vision: { source: docs[0].番号, value: '地域に工房を。' },
        },
  )
  const result = await organizeCompany(model.id, reports, t.signal)
  assert.equal(result.passes, 2)
  assert.equal(calls.length, 2)
  assert.match(calls[1].system, /vision/)
  assert.doesNotMatch(calls[1].system, /mission|values|story|strategy|priorities|boundaries/)
  const all = calls.flatMap((call) => call.docs)
  assert.equal(new Set(all.map((d) => d.本文)).size, all.length)
  assert.equal(new Set(all.map((d) => d.番号)).size, all.length)
  assert.ok(all.reduce((sum, d) => sum + d.本文.length, 0) <= limits.materials.characters)
  assert.deepEqual(result.fields, { mission: purpose, vision: '地域に工房を。' })
})

test('追加分析が失敗しても初回の根拠を保持し、同じリクエストを再送しない', async (t) => {
  const calls = fixture(t, (_, pass) => {
    if (pass === 1) return { mission: { source: 1, value: purpose } }
    throw Error('通信失敗')
  })
  const result = await organizeCompany(model.id, reports, t.signal)
  assert.equal(calls.length, 2)
  assert.deepEqual(result.fields, { mission: purpose })
  assert.equal(result.sources[0].quotes.mission, purpose)
  assert.match(result.warnings[0], /初回/)
})

test('接続変更と中止を検出したら追加の本文を送信しない', async (t) => {
  const calls = fixture(t, () => ({}))
  let checks = 0
  await assert.rejects(
    organizeCompany(model.id, reports, t.signal, {
      authorize() {
        if (++checks === 3) throw Error('整理先の変更')
      },
    }),
    /整理先の変更/,
  )
  assert.equal(calls.length, 1)
  const controller = new AbortController()
  await assert.rejects(
    organizeCompany(model.id, reports, controller.signal, {
      onPass() {
        controller.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal(calls.length, 1)
})

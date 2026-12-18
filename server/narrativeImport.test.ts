import test from 'node:test'
import assert from 'node:assert/strict'
import { organizeMaterials } from './narrativeImport.ts'

test('会社資料の整理は本文だけを送信し、対応する資料の原文で裏付けられる項目だけを残す', async (t) => {
  const model = {
    id: 'sim',
    protocol: 'LLM',
    model: 'sim',
    name: '試験',
    url: 'https://example.invalid/sim',
  }
  t.mock.property(process, 'env', { VIVANT_ENDPOINTS: JSON.stringify([model]) })
  const sources = [
    {
      name: '非公開資料名',
      text: '顧客の待ち時間を減らす。',
      url: 'https://example.invalid/overview?query=hidden#chapter',
    },
    { name: '非公開文書', text: '技術の透明性を保つ。' },
  ]
  let valid = true
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, model.url)
    const body = String(init.body)
    assert.doesNotMatch(body, /非公開|example\.invalid|hidden/)
    const payload = JSON.parse(JSON.parse(body).messages[1].content)
    assert.deepEqual(
      payload.資料.map((d: { 本文: string }) => d.本文),
      sources.map((s) => s.text),
    )
    const content = JSON.stringify({
      mission: { value: '待ち時間を減らす', source: valid ? 1 : 2, quote: '顧客の待ち時間を減らす。' },
      values: { value: '透明性', source: 1, quote: '技術の透明性を保つ。' },
      story: { value: '創業百年', source: 2, quote: '百年' },
      boundaries: { value: '不明', source: 99, quote: '不明' },
    })
    return Response.json({ choices: [{ message: { role: 'assistant', content } }] })
  })
  const run = () => organizeMaterials({ model: model.id, sources }, new AbortController().signal)
  assert.deepEqual(await run(), {
    fields: { mission: '待ち時間を減らす' },
    sources: [
      {
        name: sources[0].name,
        url: 'https://example.invalid/overview',
        quotes: { mission: sources[0].text },
      },
    ],
  })
  valid = false
  await assert.rejects(run(), /引用/)
})

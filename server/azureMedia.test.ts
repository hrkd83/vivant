import assert from 'node:assert/strict'
import test from 'node:test'
import timers from 'node:timers/promises'
import { analyzeMedia, probeMedia } from './azureMedia.ts'
import { requestURL } from './pluginRoute.ts'

const subdomain = 'test-' + crypto.randomUUID()
const origin = `https://${subdomain}.services.ai.azure.com`
const key = crypto.randomUUID()
const headers = { 'Ocp-Apim-Subscription-Key': key }
const vision = { url: requestURL(origin, 'vision')!, headers }
const content = { url: requestURL(origin, 'contentUnderstanding')!, headers }
const id = crypto.randomUUID()
const location = origin + '/contentunderstanding/analyzerResults/' + id + '?api-version=2025-11-01'
const png = {
  mime: 'image/png',
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKUlEQVR4nO3MQREAAAwCIPuX1hD77SAA6VEEAoFAIBAIBAKBQCAQfA8Gpwvw4pr3blgAAAAASUVORK5CYII=',
}
const jpeg = { mime: 'image/jpeg', base64: Buffer.from('ffd8ffe00100ffd9', 'hex').toString('base64') }
const pdf = { mime: 'application/pdf', base64: Buffer.from('%PDF-1.4\n%%EOF').toString('base64') }
const audio = { mime: 'audio/mpeg', base64: Buffer.from('ID3' + '\0'.repeat(12)).toString('base64') }
const video = { mime: 'video/mp4', base64: Buffer.from('\0\0\0\x10ftypisom0000').toString('base64') }

function accepted(path = location) {
  return new Response(null, { status: 202, headers: { 'Operation-Location': path, 'Retry-After': '3' } })
}

test('Vision はバイナリを送信し、タグの確信度と OCR の行を返す', async (t) => {
  const result = await analyzeMedia('vision', vision, png, t.signal, async (url, init) => {
    assert.equal(url, vision.url)
    assert.equal(init?.method, 'POST')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).get('Content-Type'), 'application/octet-stream')
    assert.equal(new Headers(init.headers).get('Ocp-Apim-Subscription-Key'), key)
    assert.deepEqual(init.body, new Uint8Array(Buffer.from(png.base64, 'base64')))
    return Response.json({
      tagsResult: { values: [{ name: 'book', confidence: 0.98 }] },
      readResult: { blocks: [{ lines: [{ text: '上段' }, { text: '下段' }] }] },
    })
  })
  assert.equal(result, 'book（98%）\n上段\n下段')
})

test('Custom Vision は指定した公開版を保存なしで呼び出し、検出時は位置も示す', async (t) => {
  for (const prediction of ['classify', 'detect'] as const) {
    const auth = {
      url: requestURL(origin, 'customVision', false, {
        projectId: id,
        prediction,
        publishedName: 'Line 1',
      })!,
      headers: { 'Prediction-Key': key },
    }
    const box = { left: 0.1, top: 0.2, width: 0.3, height: 0.4 }
    const boundingBox = prediction === 'detect' ? box : undefined
    const result = await analyzeMedia('customVision', auth, jpeg, t.signal, async (url, init) => {
      assert.ok(String(url).endsWith('/' + prediction + '/iterations/Line%201/image/nostore'))
      assert.equal(new Headers(init?.headers).get('Prediction-Key'), key)
      return Response.json({ predictions: [{ tagName: '商品', probability: 0.81, boundingBox }] })
    })
    assert.equal(result, '商品（81%）' + (boundingBox ? '　左・上・幅・高さ 10% / 20% / 30% / 40%' : ''))
    await probeMedia('customVision', auth, t.signal, async () => Response.json({ predictions: [] }))
  }
})

test('Content Understanding は入力ごとに固定の解析器を選び、受付先と同じホストで完了を待つ', async (t) => {
  const waits: number[] = []
  t.mock.method(timers, 'setTimeout', async (ms: number) => waits.push(ms))
  for (const [file, analyzerId] of [
    [pdf, 'prebuilt-layout'],
    [audio, 'prebuilt-audioSearch'],
    [video, 'prebuilt-videoSearch'],
  ] as const) {
    const calls: string[] = []
    const result = {
      analyzerId,
      apiVersion: '2025-11-01',
      contents: [{ markdown: '原文', fields: { Summary: { valueString: '概要' } } }],
    }
    const text = await analyzeMedia('contentUnderstanding', content, file, t.signal, async (url, init) => {
      calls.push(String(url))
      assert.equal(init?.redirect, 'error')
      assert.equal(new Headers(init?.headers).get('Ocp-Apim-Subscription-Key'), key)
      if (init?.method === 'POST') {
        assert.equal(new Headers(init.headers).get('Content-Type'), file.mime)
        return accepted()
      }
      assert.equal(init?.method, 'GET')
      assert.equal(init.body, undefined)
      return Response.json(
        calls.length === 2 ? { id, status: 'Running' } : { id, status: 'Succeeded', result },
      )
    })
    assert.deepEqual(calls, [content.url.replace('prebuilt-layout', analyzerId), location, location])
    assert.deepEqual(waits.splice(0), [3000, 2000])
    assert.equal(text, '概要\n\n原文')
  }
})

test('接続確認は合成画像を1度だけ送信し、別ホスト・別操作・別版には追跡しない', async (t) => {
  for (const operation of ['contentUnderstanding', 'vision'] as const) {
    let count = 0
    const auth = operation === 'vision' ? vision : content
    await probeMedia(operation, auth, t.signal, async (url, init) => {
      count++
      assert.equal(url, auth.url)
      assert.ok(init?.body instanceof Uint8Array)
      assert.equal(Buffer.from(init.body).toString('hex', 0, 8), '89504e470d0a1a0a')
      return operation === 'vision' ? Response.json({ tagsResult: { values: [] } }) : accepted()
    })
    assert.equal(count, 1)
  }
  for (const path of [
    location.replace(subdomain, 'other'),
    location.replace('analyzerResults', 'operations'),
    location.replace(id, 'not-a-guid'),
    location + '&api-version=2026-01-01',
    location + '#test',
  ]) {
    let count = 0
    await assert.rejects(
      analyzeMedia('contentUnderstanding', content, pdf, t.signal, async () => {
        count++
        return accepted(path)
      }),
    )
    assert.equal(count, 1)
  }
})

test('形式違い、上限超過、中断では送信せず、応答エラーや認証情報の反射を外に出さない', async (t) => {
  let count = 0
  const send = async () => {
    count++
    return Response.json({})
  }
  for (const file of [
    pdf,
    video,
    audio,
    { ...png, mime: jpeg.mime },
    { ...png, base64: 'A'.repeat(5_600_000) },
  ])
    await assert.rejects(analyzeMedia('vision', vision, file, t.signal, send))
  await assert.rejects(analyzeMedia('contentUnderstanding', content, pdf, AbortSignal.abort(), send))
  assert.equal(count, 0)
  for (const reply of [
    Response.json({ error: { message: key } }),
    new Response(key, { status: 401 }),
    new Response(key, { headers: { 'Content-Type': 'application/json' } }),
    Response.json({ tagsResult: { values: [{ name: key, confidence: 0.9 }] } }),
    Response.json({ tagsResult: { values: [] }, extra: 'x'.repeat(2 * 1024 * 1024) }),
  ])
    await assert.rejects(
      analyzeMedia('vision', vision, png, t.signal, async () => reply),
      (error) => error instanceof Error && !error.message.includes(key),
    )
})

test('完了待ちで中断した場合や別のジョブが返った場合に解析結果を返さない', async (t) => {
  const controller = new AbortController()
  const clock = t.mock.method(timers, 'setTimeout', async () => controller.abort())
  let count = 0
  const send = async () => {
    count++
    return count === 1 ? accepted() : Response.json({ id: crypto.randomUUID(), status: 'Succeeded' })
  }
  await assert.rejects(analyzeMedia('contentUnderstanding', content, pdf, controller.signal, send))
  assert.equal(count, 1)
  clock.mock.mockImplementation(async () => {})
  count = 0
  await assert.rejects(analyzeMedia('contentUnderstanding', content, pdf, t.signal, send))
  assert.equal(count, 2)
})

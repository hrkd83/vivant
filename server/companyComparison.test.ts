import assert from 'node:assert/strict'
import dns from 'node:dns/promises'
import test, { type TestContext } from 'node:test'
import timers from 'node:timers/promises'
import {
  aiTextId,
  initAIConfig,
  installLocalFoundry,
  legacyGrants,
  setSetup,
  setupOptions,
} from './ai-config.ts'
import { prepareCompanyImport } from './companyImport.ts'
import { routeHash, setBindings } from './pluginBindings.ts'
import { organizeMaterials } from './narrativeImport.ts'

const modelResource = 'company-test'
const sol = 'gpt-6.2-sol'
const luna = 'gpt-6-luna'
const mission = '地域の図書館を支える'
const source = '私たちの使命は' + mission + 'ことです。'

function configure(approved: boolean) {
  const route = { resource: modelResource, keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...route, deployment: luna },
      voice: { ...route, deployment: 'gpt-live-1' },
      organization: {
        text: modelResource + '/' + luna,
        voice: modelResource + '/gpt-live-1',
        ...(approved && { sol: modelResource + '/' + sol }),
      },
    }),
    'offline-test-key-no-real-account',
  )
}

function fixture(t: TestContext, name: string, approved = true) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  configure(approved)
  t.after(() => initAIConfig())
  const url = 'https://' + name + '.demo.com/'
  const pages: string[] = []
  const calls: { model: string; input: string; reasoning: { effort: string } }[] = []
  // Use a public DNS resolver's IPv6 address only in the lookup stub. HTTP is mocked below.
  t.mock.method(dns, 'lookup', async () => [{ address: '2606:4700:4700::1111', family: 6 }])
  t.mock.method(timers, 'setTimeout', async () => {})
  t.mock.method(globalThis, 'fetch', async (href: string, init: RequestInit) => {
    if (href.startsWith(url)) {
      const path = new URL(href).pathname
      pages.push(path)
      if (path === '/')
        return new Response('<main>' + source + '</main>', { headers: { 'Content-Type': 'text/html' } })
      return new Response('', { status: 404 })
    }
    assert.equal(href, `https://${modelResource}.openai.azure.com/openai/v1/responses`)
    const body = JSON.parse(String(init.body))
    calls.push(body)
    const passage = JSON.parse(body.input).資料[0]
    const reference = body.text.format.schema.properties.mission.properties.quote
      ? { quote: passage.本文 }
      : { support: [] }
    const text = JSON.stringify({ mission: { source: passage.番号, value: mission, ...reference } })
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  })
  return { url, calls, pages }
}

function savedSelection() {
  const bindings = Object.fromEntries(legacyGrants().map((g) => [g.id, g.binding!]))
  return { execution: luna, board: sol, bindings }
}

for (const [mode, title] of [
  ['saved', '運用開始前でも保存した経営ボードの配備を使う'],
  ['active', '運用開始後も保存した経営ボードの配備を使う'],
  ['legacy', 'セットアップ以前の環境は承認済みの経営ボードを使う'],
] as const) {
  test('企業調査は' + title, async (t) => {
    const { url, calls, pages } = fixture(t, mode)
    if (mode === 'saved') setSetup(savedSelection())
    if (mode === 'active') setSetup({ ...savedSelection(), completedAt: new Date().toISOString() })
    assert.deepEqual(setupOptions().researchModel, { id: sol, name: 'GPT-6.2 Sol', effort: 'high' })
    const result = await prepareCompanyImport({ url, model: sol })(t.signal, () => {})
    assert.deepEqual(pages, ['/robots.txt', '/', '/sitemap.xml'])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].model, sol)
    assert.equal(calls[0].reasoning.effort, 'high')
    assert.ok(calls[0].input.includes(source))
    assert.match(result.summary.modelName!, /Sol.*high/)
    assert.equal(result.fields.mission, mission)
    assert.equal(result.sources[0].quotes.mission, source)
    assert.ok(!Object.hasOwn(result.summary, 'comparison'))
  })
}

test('未承認、未選択、接続の不一致は巡回前に止める', (t) => {
  const { url, calls, pages } = fixture(t, 'unapproved', false)
  function denied() {
    assert.equal(setupOptions().researchModel, undefined)
    assert.throws(() => prepareCompanyImport({ url, model: sol }))
  }
  denied()
  configure(true)
  for (const setup of [
    {},
    { board: sol },
    { board: sol, bindings: { [sol]: 'changed' } },
    { ...savedSelection(), board: 'gpt-6.1-sol' },
  ]) {
    setSetup(setup)
    denied()
  }
  assert.deepEqual(pages, [])
  assert.deepEqual(calls, [])
})

test('他のモデルと廃止した比較・表示名の指定は巡回前に拒否する', (t) => {
  const { url, calls, pages } = fixture(t, 'invalid')
  setSetup(savedSelection())
  for (const model of [luna, aiTextId, 'company:sol', 'gpt-6.1-sol'])
    assert.throws(() => prepareCompanyImport({ url, model }))
  for (const extra of [{ compare: true }, { compare: false }, { solName: 'GPT-6.2 Sol' }])
    assert.throws(() => prepareCompanyImport({ url, model: sol, ...extra }))
  assert.deepEqual(pages, [])
  assert.deepEqual(calls, [])
})

test('企業調査は有効なサービスだけを使用し、表示後の接続変更や許可の取り消しを巡回前に検出する', async (t) => {
  const { url, pages, calls } = fixture(t, 'services')
  setSetup(savedSelection())
  const documents = 'azure:document-read'
  const language = 'azure:language'
  function grant(id: string, resource = 'example') {
    const connection = {
      endpoint: 'https://' + resource + '.cognitiveservices.azure.com',
      deployment: id,
      auth: 'entra' as const,
    }
    return { id, connection, enabled: true, binding: routeHash(id, connection) }
  }
  const doc = grant(documents)
  const terms = grant(language)
  const request = { url, model: sol }
  t.after(setBindings([{ ...doc, enabled: false }, terms]))
  assert.deepEqual(setupOptions().researchServices, { language: terms.binding })
  setBindings([doc, terms])
  const services = setupOptions().researchServices
  assert.deepEqual(services, { documents: doc.binding, language: terms.binding })
  assert.throws(() => prepareCompanyImport({ ...request, services, ocr: true }))
  assert.throws(() => prepareCompanyImport({ ...request, services: {} }))
  setBindings([grant(documents, 'changed'), terms])
  assert.throws(() => prepareCompanyImport({ ...request, services }))
  setBindings([doc])
  assert.throws(() => prepareCompanyImport({ ...request, services }))
  setBindings([])
  assert.deepEqual(setupOptions().researchServices, {})
  assert.deepEqual(pages, [])
  assert.deepEqual(calls, [])
  const result = await prepareCompanyImport({ ...request, services: {} })(t.signal, () => {})
  assert.equal(result.fields.mission, mission)
  assert.equal(calls.length, 1)
})

test('巡回中に経営ボードの利用許可がなくなったら本文の送信を止める', async (t) => {
  const { url, calls } = fixture(t, 'revoked')
  setSetup(savedSelection())
  const run = prepareCompanyImport({ url, model: sol })
  const result = await run(t.signal, (event) => {
    if (event.stage === 'organize') configure(false)
  })
  assert.equal(result.summary.read, 1)
  assert.equal(result.summary.passes, 0)
  assert.ok(result.summary.warnings?.length)
  assert.deepEqual(calls, [])
})

const materials = [
  { name: '非公開の資料名', url: 'https://materials.demo.com/about?query=hidden', text: source },
  { name: '社内文書.pdf', text: '図書館の利用案内。' },
]

test('手動資料も保存した経営ボードへ番号と本文だけを送り、引用を元の出典に戻す', async (t) => {
  const { calls, pages } = fixture(t, 'materials')
  setSetup(savedSelection())
  const result = await organizeMaterials({ model: sol, sources: materials }, t.signal)
  assert.deepEqual(pages, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, sol)
  assert.equal(calls[0].reasoning.effort, 'high')
  assert.deepEqual(JSON.parse(calls[0].input), {
    資料: materials.map((item, index) => ({ 番号: index + 1, 本文: item.text })),
  })
  assert.doesNotMatch(JSON.stringify(calls), /非公開の資料名|社内文書|materials\.demo\.com|query=hidden/)
  assert.deepEqual(result.fields, { mission })
  assert.deepEqual(result.sources, [
    { name: materials[0].name, url: 'https://materials.demo.com/about', quotes: { mission: source } },
  ])
})

test('手動資料は未設定や接続不一致のとき、または別モデルを指定したときに送信しない', async (t) => {
  const { calls, pages } = fixture(t, 'blocked')
  const run = (model: string) => organizeMaterials({ model, sources: materials }, t.signal)
  setSetup({})
  await assert.rejects(run(sol))
  await assert.rejects(run(aiTextId))
  setSetup({ ...savedSelection(), bindings: { [sol]: 'changed' } })
  await assert.rejects(run(sol))
  setSetup(savedSelection())
  for (const model of [luna, aiTextId, 'gpt-6.1-sol']) await assert.rejects(run(model))
  configure(false)
  await assert.rejects(run(sol))
  assert.deepEqual(pages, [])
  assert.deepEqual(calls, [])
})

test('セットアップ以前の環境は手動資料で既存のテキスト接続を利用できる', async (t) => {
  const { calls } = fixture(t, 'legacy-materials', false)
  const result = await organizeMaterials({ model: aiTextId, sources: materials }, t.signal)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, luna)
  assert.equal(result.sources[0].quotes.mission, source)
})

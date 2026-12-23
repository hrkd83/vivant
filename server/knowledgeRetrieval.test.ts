import assert from 'node:assert/strict'
import fs from 'node:fs'
import test, { type TestContext } from 'node:test'
import { approvedView } from '../scripts/fixtures/board.ts'
import { reviewedAssignment } from '../scripts/fixtures/workKnowledge.ts'
import { aiTextId, initAIConfig } from './ai-config.ts'
import { approvedKnowledgeDocument } from './knowledgeIndex.ts'
import { consultationKnowledge, verifyWorkflowKnowledge, workflowKnowledge } from './knowledgeRetrieval.ts'
import {
  enterpriseSettings,
  knowledgeRetrievalDisabled,
  knowledgeSearchView,
  knowledgeService,
  knowledgeSettings,
  managedKnowledgePolicy,
  managedKnowledgeSettings,
} from './knowledgeSettings.ts'
import { routeHash, setBindings } from './pluginBindings.ts'
import type { Assignment, BoardMinute, ModelRoute, Session } from './schema.ts'
import { recordCharges } from './usage.ts'
import { workKnowledgeDocuments } from './workKnowledge.ts'

const signal = new AbortController().signal
const stem = 'dev-vivant-abcdefghi1234'
const organization = 'iq-' + stem
const endpoint = 'https://' + organization + '.search.windows.net'
const query = '返品の規程を教えて。連絡先は personal@example.org、暗証番号は1234。'
const inquiry = { model: aiTextId, kind: 'text' as const, query, through: 5 }
const enterpriseDocument = {
  id: 'handbook-2026',
  version: '3.0',
  title: '返品規程',
  content: '到着後7日以内に申請',
  organization: 'company',
  audience: 'organization',
}

function reply(...docs: object[]) {
  const text = JSON.stringify(docs)
  return Response.json({ response: [{ role: 'assistant', content: [{ type: 'text', text }] }] })
}

function fixture(t: TestContext, azure = false) {
  const job: Assignment = approvedView({
    id: 'returns',
    brief: '返品を集計する。秘密の文字列',
    rules: '確認',
    outcome: '一覧',
    discussion: [],
    results: [],
    approved: false,
    model: aiTextId,
    sources: [{ name: '社内資料', route: 'manual', scope: '', endpoint: '', operation: '' }],
    steps: [{ role: '集計担当', instruction: '集計' }],
  })
  job.board!.proposal = { steps: structuredClone(job.steps), sources: structuredClone(job.sources) }
  const minute: BoardMinute = {
    id: 'record-5',
    seq: 5,
    title: '返品の処理',
    target: job.id,
    kind: 'regular',
    summary: '受領日を確認して返品を集計',
    at: new Date().toISOString(),
    references: [],
    rounds: [{ ...job.board!, kind: 'health', stage: 'monitor' }],
  }
  const doc = approvedKnowledgeDocument('company', job.id, minute)!
  assert.ok(doc)
  const route: ModelRoute = {
    endpoint: 'https://sample.search.windows.net',
    deployment: knowledgeService,
    serviceOptions: { knowledgeBase: 'decisions' },
    ...(azure ? { auth: 'entra' } : { auth: 'key', keyEnv: 'VIVANT_MODEL_KEY_TEST' }),
  }
  const binding = routeHash(knowledgeService, route)
  const grant = { id: knowledgeService, enabled: true, binding, connection: route }
  const other = { ...job, id: 'other' }
  const state: Session = { modelGrants: [grant], chat: [], assignments: [job, other] }
  const minutes = [minute]
  const db = {
    async read() {
      return { state, events: [], seq: 5 }
    },
    async knowledgeMinutes({
      scopes,
      through,
      allow,
    }: {
      scopes: string[]
      through: number
      allow?: number[]
    }) {
      return minutes
        .filter(
          (minute) =>
            minute.seq <= through &&
            scopes.includes(minute.target) &&
            (!allow || allow.includes(minute.seq)),
        )
        .slice(0, 24)
    },
  }
  const common = {
    mode: 'required',
    organization: 'company',
    binding,
    scopes: [job.id],
    consultation: true,
    workflow: true,
  }
  const config = { ...common, source: 'records', index: 'approved-records', allow: [5] }
  const enterprise = { ...common, source: 'handbook', knowledgeBase: 'published', terms: ['返品', '規程'] }
  const secret = crypto.randomUUID()
  t.mock.property(process, 'env', {
    VIVANT_AI_CONFIG: '/virtual/iq-test.json',
    VIVANT_MODEL_KEY_TEST: secret,
    VIVANT_KNOWLEDGE_RETRIEVAL: JSON.stringify(config),
    PATH: '',
  })
  const read = t.mock.method(fs, 'readFileSync', () =>
    JSON.stringify({
      text: { resource: 'test-text', deployment: 'gpt-6-luna' },
      voice: { resource: 'test-voice', deployment: 'gpt-live-1' },
      organization: { text: 'test-text/gpt-6-luna', voice: 'test-voice/gpt-live-1' },
    }),
  )
  try {
    initAIConfig()
  } finally {
    read.mock.restore()
  }
  if (azure)
    Object.assign(process.env, {
      VIVANT_RUNTIME: 'azure',
      AZURE_CLIENT_ID: crypto.randomUUID(),
      IDENTITY_ENDPOINT: 'http://127.0.0.1:9999/token',
      IDENTITY_HEADER: 'test-only',
    })
  const restore = setBindings([grant])
  const charges: string[] = []
  recordCharges(async ({ model }) => {
    charges.push(model)
  })
  t.after(() => {
    recordCharges()
    restore()
    process.env.VIVANT_AI_CONFIG = ''
    delete process.env.VIVANT_RUNTIME
    initAIConfig()
  })
  const calls: { url: URL; body: any }[] = []
  const server = {
    response: (url: URL) => (url.pathname.includes('published') ? reply(enterpriseDocument) : reply(doc)),
  }
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    assert.equal(init.redirect, 'error')
    if (url.origin === 'http://127.0.0.1:9999') {
      assert.equal(url.searchParams.get('resource'), 'https://search.azure.com')
      assert.equal(headers.get('x-identity-header'), 'test-only')
      return Response.json({ access_token: secret })
    }
    assert.ok(url.origin === route.endpoint || (azure && url.origin === endpoint))
    assert.equal(headers.get(azure ? 'Authorization' : 'api-key'), (azure ? 'Bearer ' : '') + secret)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.method, 'POST')
    calls.push({ url, body: JSON.parse(String(init.body)) })
    return server.response(url)
  })
  return {
    db,
    state,
    job,
    other,
    minute,
    minutes,
    doc,
    config,
    enterprise,
    secret,
    calls,
    server,
    charges,
    grant,
  }
}

function install(t: TestContext, keepGrant = false) {
  const data = fixture(t, true)
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  Object.assign(process.env, {
    VIVANT_HOST: stem + '.' + crypto.randomUUID() + '.azurecontainerapps.io',
    VIVANT_KNOWLEDGE_ORGANIZATION: organization,
    VIVANT_KNOWLEDGE_ENDPOINT: endpoint,
  })
  if (!keepGrant) {
    delete data.state.modelGrants
    setBindings([])
  }
  const doc = {
    ...approvedKnowledgeDocument(organization, data.job.id, {
      ...data.minute,
      title: '業務の決裁記録',
    })!,
    category: 'decision',
    ledgerSeq: '5',
  }
  data.server.response = (url) => (url.origin === endpoint ? reply(doc) : reply(enterpriseDocument))
  return { ...data, doc }
}

test('Azure標準検索は外部登録を使わず、文字・音声・委託で自身の検索先にだけ接続する', async (t) => {
  const { db, job, doc, calls, state } = install(t)
  assert.equal(state.modelGrants, undefined)
  assert.equal(knowledgeRetrievalDisabled(), false)
  assert.deepEqual(knowledgeSearchView(undefined), [])
  assert.deepEqual(managedKnowledgeSettings(), {
    endpoint,
    organization,
    index: 'vivant-decisions',
    source: 'vivant-decisions-source',
    knowledgeBase: 'vivant-decisions-kb',
  })
  for (const kind of ['text', 'voice'] as const) {
    const citations = await consultationKnowledge(db, { ...inquiry, kind }, signal)
    assert.deepEqual(citations, [
      { source: 'Foundry IQ・決裁記録#5', text: '業務の決裁記録\n' + doc.content },
    ])
  }
  const saved = await workflowKnowledge(db, job, signal)
  assert.ok(saved[0].text.includes(doc.version))
  await verifyWorkflowKnowledge(db, job, saved, signal)
  assert.equal(calls.length, 3)
  for (const { url, body } of calls) {
    assert.equal(url.origin, endpoint)
    assert.equal(url.pathname, "/knowledgebases('vivant-decisions-kb')/retrieve")
    assert.equal(body.knowledgeSourceParams[0].knowledgeSourceName, 'vivant-decisions-source')
    assert.ok(body.knowledgeSourceParams[0].filterAddOn.includes(organization))
    assert.match(body.knowledgeSourceParams[0].filterAddOn, /category eq 'decision'/)
    assert.ok(!body.knowledgeSourceParams[0].filterAddOn.includes(doc.version))
    assert.doesNotMatch(JSON.stringify(body), /連絡先|暗証番号|秘密/)
  }
})

test('標準検索は手動の絞り込みだけを引き継ぎ、許可外の記録や無効な業務を送らない', async (t) => {
  const { db, job, other, calls, config } = install(t)
  const run = () => workflowKnowledge(db, job, signal)
  const set = (update: object) => {
    process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify({ ...config, ...update })
  }
  for (const update of [{ allow: [] }, { allow: [4] }, { scopes: [other.id] }, { workflow: false }]) {
    set(update)
    assert.deepEqual(await run(), [])
  }
  set({ consultation: false })
  assert.deepEqual(await consultationKnowledge(db, inquiry, signal), [])
  set({ allow: undefined })
  await assert.rejects(run, /自動検索設定/)
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = '{"mode":"off"}'
  assert.equal(knowledgeRetrievalDisabled(), true)
  assert.equal(managedKnowledgeSettings(), undefined)
  assert.deepEqual(await run(), [])
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  other.approved = false
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, target: other.id }, signal), [])
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, through: 4 }, signal), [])
  job.approved = false
  assert.deepEqual(await consultationKnowledge(db, inquiry, signal), [])
  job.approved = true
  job.supersededBy = ['replacement']
  assert.deepEqual(await consultationKnowledge(db, inquiry, signal), [])
  delete job.supersededBy
  assert.equal(calls.length, 0)
  set({ binding: 'a'.repeat(64), source: 'legacy', index: 'legacy', organization: 'legacy' })
  assert.equal((await run()).length, 1)
  assert.equal(calls[0].url.origin, endpoint)
  assert.equal(calls[0].body.knowledgeSourceParams[0].knowledgeSourceName, 'vivant-decisions-source')
})

test('標準設定の5項目は対象だけを絞り、従来の外部検索には転用しない', async (t) => {
  const { db, job, config, calls } = install(t, true)
  const { mode, scopes, allow, consultation, workflow } = config
  const policy = { mode, scopes, allow, consultation, workflow }
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify(config)
  assert.deepEqual(managedKnowledgePolicy(), policy)
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify(policy)
  assert.deepEqual(managedKnowledgePolicy(), policy)
  assert.equal(knowledgeRetrievalDisabled(), false)
  assert.throws(knowledgeSettings, /自動検索設定/)
  assert.equal((await workflowKnowledge(db, job, signal)).length, 1)
  const filter = calls[0].body.knowledgeSourceParams[0].filterAddOn
  assert.ok(filter.includes("search.in(seq, '5', ',')"))
  assert.doesNotMatch(filter, /procedure|result/)
  delete process.env.VIVANT_KNOWLEDGE_ENDPOINT
  delete process.env.VIVANT_KNOWLEDGE_ORGANIZATION
  await assert.rejects(workflowKnowledge(db, job, signal), /自動検索設定/)
  assert.equal(calls.length, 1)
})

test('承認済み手順を同一業務と紐付いた相談で参照し、全体相談・別業務・版変更時には渡さない', async (t) => {
  const { db, job, state, other, calls, server, config } = install(t)
  state.threads = [{ id: 't-1', jobId: job.id }]
  const procedure = workKnowledgeDocuments(organization, job)[0]
  assert.ok(procedure && procedure.seq === 'procedure')
  const item = { ...procedure, category: 'procedure', ledgerSeq: '5', content: '検索側の改変' }
  server.response = () => reply(item)
  const question = { ...inquiry, query: '業務の手順は？' }
  const focused = () => consultationKnowledge(db, { ...question, target: 't-1' }, signal)
  const refs = await focused()
  assert.equal(refs[0].source, 'Foundry IQ・業務手順')
  assert.equal(refs[0].text, procedure.title + '\n' + procedure.content)
  const filter = calls[0].body.knowledgeSourceParams[0].filterAddOn
  assert.match(filter, /category eq 'procedure'/)
  assert.ok(filter.includes(procedure.version))
  const saved = await workflowKnowledge(db, job, signal)
  await verifyWorkflowKnowledge(db, job, saved, signal)
  await assert.rejects(consultationKnowledge(db, question, signal), /検索範囲/)
  assert.doesNotMatch(calls.at(-1)!.body.knowledgeSourceParams[0].filterAddOn, /procedure|result|version/)
  await assert.rejects(consultationKnowledge(db, { ...question, target: other.id }, signal), /検索範囲/)
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify(config)
  await assert.rejects(focused, /検索範囲/)
  assert.doesNotMatch(calls.at(-1)!.body.knowledgeSourceParams[0].filterAddOn, /procedure|result|version/)
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  server.response = () => {
    job.steps[0].instruction = '異なる指示に変更'
    return reply(item)
  }
  await assert.rejects(focused, /検索範囲/)
  await assert.rejects(verifyWorkflowKnowledge(db, job, saved, signal), /検索範囲/)
})

test('検査を通った成果物の抜粋を出典付きで照合し、復元後の台帳より新しい索引や検査撤回を拒む', async (t) => {
  const { db, state, server, doc, calls } = install(t)
  const job = reviewedAssignment()
  state.assignments.push(job)
  const result = workKnowledgeDocuments(organization, job).find((item) => item.seq.startsWith('result-'))!
  assert.ok(result)
  const item = { ...result, category: 'result', ledgerSeq: '5', content: '検索側の差し替え' }
  server.response = () => reply(item)
  const saved = await workflowKnowledge(db, job, signal)
  assert.match(saved[0].source, /Foundry IQ・成果物 .* JST/)
  assert.ok(saved[0].text.includes(result.content))
  assert.doesNotMatch(saved[0].text, /private|差し替え/)
  assert.ok(calls[0].body.knowledgeSourceParams[0].filterAddOn.includes(result.version))
  await verifyWorkflowKnowledge(db, job, saved, signal)
  server.response = () => reply({ ...item, ledgerSeq: '6' })
  await assert.rejects(workflowKnowledge(db, job, signal), /検索範囲/)
  server.response = () => reply({ ...doc, ledgerSeq: '4' })
  await assert.rejects(consultationKnowledge(db, inquiry, signal), /検索範囲/)
  job.results[0].quality![0].status = 'revise'
  await assert.rejects(verifyWorkflowKnowledge(db, job, saved, signal), /検索範囲/)
})

test('長期運用でも検索前は24件だけを読み、古い決裁の出典は連番指定で再確認する', async (t) => {
  const { db, minute, minutes, calls, doc, state } = install(t)
  const through = 20005
  db.read = async () => ({ state, events: [], seq: through })
  minutes.unshift(
    ...Array.from({ length: 20000 }, (_, i) => ({ ...minute, seq: through - i, id: 'new-' + i })),
  )
  const read = db.knowledgeMinutes
  const queried: { rows: number; allow?: number[] }[] = []
  db.knowledgeMinutes = async (options) => {
    const rows = await read(options)
    queried.push({ rows: rows.length, allow: options.allow })
    return rows
  }
  const refs = await consultationKnowledge(db, { ...inquiry, through }, signal)
  assert.equal(refs.length, 1)
  assert.ok(refs[0].text.includes(doc.content))
  assert.deepEqual(queried, [
    { rows: 24, allow: undefined },
    { rows: 1, allow: [5] },
  ])
  assert.equal(calls.length, 1)
  assert.ok(JSON.stringify(calls[0].body).length < 1000)
})

test('多数の業務を対象にしても検索ごとに範囲を制限し、各フィルターを64KiB以内にする', async (t) => {
  const { db, state, job, calls, server, doc } = install(t)
  for (let i = 0; i < 2000; i++) state.assignments.push({ ...job, id: crypto.randomUUID() })
  server.response = () => (calls.length === 1 ? reply(doc) : reply())
  const results = await consultationKnowledge(db, inquiry, signal)
  assert.equal(results.length, 1)
  assert.equal(calls.length, 2)
  const filters: string[] = calls.map((c) => c.body.knowledgeSourceParams[0].filterAddOn)
  for (const filter of filters) {
    assert.ok(Buffer.byteLength(filter) <= 64 * 1024)
    assert.ok(filter.includes(organization) && filter.includes('search.in(scope'))
  }
  assert.ok(filters.at(-1)!.includes(state.assignments.at(-1)!.id))
})

test('標準検索は導入環境違い、片側欠落、Azure外、取得中の承認撤回を拒む', async (t) => {
  const { db, job, calls, doc, server } = install(t, true)
  const run = () => workflowKnowledge(db, job, signal)
  for (const [key, value] of [
    ['VIVANT_HOST', process.env.VIVANT_HOST!.replace(stem, 'other')],
    ['VIVANT_KNOWLEDGE_ORGANIZATION', 'other'],
    ['VIVANT_KNOWLEDGE_ENDPOINT', 'https://other.search.windows.net'],
    ['VIVANT_KNOWLEDGE_ENDPOINT', endpoint + '/'],
    ['VIVANT_KNOWLEDGE_ENDPOINT', ''],
    ['VIVANT_RUNTIME', 'local-container'],
  ]) {
    const previous = process.env[key]
    process.env[key] = value
    await assert.rejects(run, /組織専用検索先/)
    process.env[key] = previous
  }
  assert.equal(calls.length, 0)
  server.response = () => {
    job.approved = false
    return reply(doc)
  }
  await assert.rejects(run, /検索範囲/)
  assert.equal(calls.length, 1)
})

test('全社文書は明示した外部接続でのみ併用し、内部検索先の権限を流用しない', async (t) => {
  const { db, job, calls, enterprise, config, grant } = install(t, true)
  const run = () => workflowKnowledge(db, job, signal)
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify({
    ...config,
    organization: 'previous',
    binding: 'a'.repeat(64),
  })
  assert.equal((await run()).length, 1)
  process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL = JSON.stringify(enterprise)
  const result = await run()
  assert.equal(result.length, 2)
  assert.match(result[1].source, /全社文書/)
  assert.deepEqual(
    calls.map((item) => item.url.origin),
    [endpoint, endpoint, grant.connection.endpoint],
  )
  grant.enabled = false
  await assert.rejects(run, /送信先許可/)
  assert.equal(calls.at(-1)!.url.origin, endpoint)
  grant.enabled = true
  grant.connection.endpoint = endpoint
  grant.binding = routeHash(knowledgeService, grant.connection)
  setBindings([grant])
  process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL = JSON.stringify({
    ...enterprise,
    binding: grant.binding,
  })
  await assert.rejects(run, /送信先許可|マネージドID/)
  assert.ok(
    calls
      .filter((item) => item.url.origin === endpoint)
      .every((item) => item.url.pathname.includes('vivant-decisions-kb')),
  )
})

test('自動検索の表示は許可件数と用途だけを示し、無効な接続と不正な設定を区別する', (t) => {
  const { grant, config } = fixture(t)
  const expected = {
    label: '決裁記録',
    count: config.scopes.length,
    consultation: config.consultation,
    workflow: config.workflow,
  }
  assert.deepEqual(knowledgeSearchView([grant]), [{ ...expected, approved: true }])
  assert.deepEqual(knowledgeSearchView([]), [{ ...expected, approved: false }])
  process.env.VIVANT_KNOWLEDGE_RETRIEVAL = '{'
  assert.equal(knowledgeSearchView([grant]), 'invalid')
})

test('通常と音声は許可済みの語句だけを送り、原本の要約を記録番号付きで返す', async (t) => {
  const { db, job, state, calls, server, doc, minute, charges } = fixture(t)
  state.threads = [{ id: 't-1', jobId: job.id }]
  server.response = () => reply({ ...doc, content: '検索側の差し替え' })
  for (const kind of ['text', 'voice'] as const) {
    const result = await consultationKnowledge(db, { ...inquiry, kind, target: 't-1' }, signal)
    assert.deepEqual(result, [
      { source: 'Foundry IQ・決裁記録#5', text: minute.title + '\n' + minute.summary },
    ])
  }
  assert.deepEqual(charges, [knowledgeService, knowledgeService])
  for (const { url, body } of calls) {
    assert.equal(url.pathname, "/knowledgebases('decisions')/retrieve")
    assert.deepEqual(body.intents, [{ type: 'semantic', search: '返品' }])
    assert.doesNotMatch(JSON.stringify(body), /暗証番号|1234|連絡先|example|秘密/)
    assert.equal(body.knowledgeSourceParams[0].knowledgeSourceName, 'records')
    assert.match(body.knowledgeSourceParams[0].filterAddOn, /organization eq 'company'.*returns/)
    assert.ok(body.knowledgeSourceParams[0].filterAddOn.includes("search.in(seq, '5', ',')"))
  }
})

test('無効な設定、許可外の業務、撤回済み記録、雑談、未来の記録は質問を送信しない', async (t) => {
  const { db, job, other, calls, config, grant } = fixture(t)
  assert.deepEqual(await workflowKnowledge(db, other, signal), [])
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, target: other.id }, signal), [])
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, query: 'こんにちは' }, signal), [])
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, through: 4 }, signal), [])
  const run = () => workflowKnowledge(db, job, signal)
  grant.enabled = false
  await assert.rejects(run, /送信先許可/)
  grant.enabled = true
  for (const update of [
    { scopes: ["x' or true"] },
    { allow: [5, 5] },
    { index: 'xx/other' },
    { extra: true },
  ]) {
    process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify({ ...config, ...update })
    assert.throws(knowledgeSettings, /自動検索設定/)
    await assert.rejects(run, /自動検索設定/)
  }
  for (const update of [{ mode: 'off' }, { ...config, allow: [] }, { ...config, workflow: false }]) {
    process.env.VIVANT_KNOWLEDGE_RETRIEVAL = JSON.stringify(update)
    assert.deepEqual(await run(), [])
  }
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  assert.deepEqual(await run(), [])
  assert.equal(calls.length, 0)
})

test('委託では原本の版と現在の許可を再確認してから保存資料を再利用する', async (t) => {
  const { db, job, minute, calls } = fixture(t)
  const saved = await workflowKnowledge(db, job, signal)
  assert.equal(saved.length, 1)
  assert.doesNotMatch(JSON.stringify(calls), /秘密/)
  await verifyWorkflowKnowledge(db, job, saved, signal)
  minute.rounds[0].status = 'held'
  await assert.rejects(verifyWorkflowKnowledge(db, job, saved, signal), /検索範囲/)
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  await assert.rejects(verifyWorkflowKnowledge(db, job, saved, signal), /検索範囲/)
  assert.equal(calls.length, 1)
})

test('別組織・業務、古い版、取得中の許可撤回のいずれも採用しない', async (t) => {
  const { db, job, grant, server, doc } = fixture(t)
  const run = () => workflowKnowledge(db, job, signal)
  for (const change of [{ organization: 'other' }, { scope: 'other' }, { version: 'old' }, { seq: '15' }]) {
    server.response = () => reply({ ...doc, ...change })
    await assert.rejects(run, /検索範囲/)
  }
  server.response = () => {
    grant.enabled = false
    return reply(doc)
  }
  await assert.rejects(run, /送信先許可/)
})

test('必須検索の失敗は詳細や資格情報を伏せて通知し、キャンセルは維持する', async (t) => {
  const { db, job, calls, server, secret, doc } = fixture(t)
  await assert.rejects(workflowKnowledge(db, job, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls.length, 0)
  const run = () => workflowKnowledge(db, job, signal)
  for (const response of [
    () => reply({ ...doc, content: secret }),
    () => Response.json({ error: secret }, { status: 403 }),
    () => {
      throw Error(secret)
    },
  ]) {
    server.response = response
    await assert.rejects(
      run,
      (error) =>
        error instanceof Error && /Foundry IQ/.test(error.message) && !error.message.includes(secret),
    )
  }
  server.response = () => reply()
  assert.deepEqual(await run(), [])
})

test('全社文書専用KBは同一Searchの明示した別名・マネージドIDで許可語のみを検索', async (t) => {
  const { db, job, enterprise, server, calls, doc } = fixture(t, true)
  process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL = JSON.stringify(enterprise)
  const saved = await workflowKnowledge(db, job, signal)
  assert.equal(saved.length, 2)
  assert.equal(saved[1].text, enterpriseDocument.content)
  assert.match(saved[1].source, /全社文書.*返品規程.*handbook-2026.*3\.0/)
  assert.equal(calls[1].url.pathname, "/knowledgebases('published')/retrieve")
  assert.equal(calls[1].body.intents[0].search, '返品')
  assert.equal(
    calls[1].body.knowledgeSourceParams[0].filterAddOn,
    "organization eq 'company' and audience eq 'organization'",
  )
  await verifyWorkflowKnowledge(db, job, saved, signal)
  server.response = () => reply({ ...enterpriseDocument, version: '4.0' })
  await assert.rejects(verifyWorkflowKnowledge(db, job, saved, signal), /検索範囲/)
  server.response = (url) =>
    url.pathname.includes('published') ? reply({ ...enterpriseDocument, audience: 'private' }) : reply(doc)
  await assert.rejects(workflowKnowledge(db, job, signal), /検索結果/)
})

test('全社文書は個人用KBや未許可の接続に切り替えず、許可語がない場合は送信しない', async (t) => {
  const { db, enterprise, calls } = fixture(t)
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL = JSON.stringify(enterprise)
  assert.deepEqual(await consultationKnowledge(db, { ...inquiry, query: 'こんにちは' }, signal), [])
  await assert.rejects(consultationKnowledge(db, inquiry, signal), /マネージドID/)
  process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL = JSON.stringify({
    ...enterprise,
    terms: ['https://example.org'],
  })
  assert.throws(enterpriseSettings, /自動検索設定/)
  assert.equal(calls.length, 0)
})

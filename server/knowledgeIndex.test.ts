import test from 'node:test'
import assert from 'node:assert/strict'
import { boardNames } from './headquarters.ts'
import { approvedKnowledgeDocument, approvedKnowledgeDocuments } from './knowledgeIndex.ts'
import {
  knowledgeIndexSchema,
  provisionManagedKnowledge,
  syncKnowledgeIndex,
  syncManagedKnowledgeIndex,
  type ManagedKnowledge,
} from './knowledgeIndexSync.ts'
import { runKnowledgeIndex } from './knowledgeIndexCli.ts'
import { runManagedKnowledgeJob } from './knowledgeIndexJob.ts'
import { reviewedAssignment } from '../scripts/fixtures/workKnowledge.ts'
import { initializeKnowledgeSync, readKnowledgeSyncStatus } from './knowledgeSyncStatus.ts'
import type { Query } from './ledger.ts'
import type { BoardMinute } from './schema.ts'
import type { KnowledgeSettings } from './knowledgeSettings.ts'

const endpoint = 'https://example-knowledge.search.windows.net'
const managed: ManagedKnowledge = {
  endpoint,
  organization: 'example-knowledge',
  index: 'vivant-decisions',
  source: 'vivant-decisions-source',
  knowledgeBase: 'vivant-decisions-kb',
}
const settings: KnowledgeSettings = {
  mode: 'required',
  organization: 'installation-1',
  source: 'decisions-source',
  index: 'vivant-decisions',
  scopes: ['billing'],
  allow: [11, 13],
  consultation: true,
  workflow: false,
  binding: 'a'.repeat(64),
}
function minute(seq = 11): BoardMinute {
  return {
    id: 'meeting-' + seq,
    seq,
    at: '2026-01-01T00:00:00Z',
    kind: 'launch',
    title: '月末請求の確認',
    target: 'billing',
    summary: '独立検査を経て運用開始を承認',
    rounds: [
      {
        id: 'decision-' + seq,
        status: 'approved',
        stage: 'post',
        trial: { passed: true, evidence: 'confidential-evidence' },
        fingerprint: 'confidential-fingerprint',
        votes: Object.keys(boardNames).map((role) => ({
          role,
          approve: true,
          reason: 'confidential-vote',
        })),
      },
    ],
    references: [],
  } as unknown as BoardMinute
}
const project = (m: BoardMinute) => approvedKnowledgeDocument(settings.organization, 'billing', m)
const doc = project(minute())!

test('議事録の原本から公開項目だけを抽出し、承認と共有範囲を別々に確認する', async () => {
  assert.ok(doc)
  assert.deepEqual(Object.keys(doc).sort(), [
    'content',
    'id',
    'organization',
    'scope',
    'seq',
    'title',
    'version',
  ])
  assert.doesNotMatch(JSON.stringify(doc), /confidential|meeting-|decision-/)
  const changed = project({ ...minute(), summary: '変更した要約' })!
  assert.equal(changed.id, doc.id)
  assert.notEqual(changed.version, doc.version)
  assert.notEqual(approvedKnowledgeDocument('other', 'billing', minute())!.id, doc.id)
  assert.equal(approvedKnowledgeDocument('other', 'unrelated', minute()), undefined)
  for (const edit of [
    (m: BoardMinute) => {
      m.kind = 'human'
    },
    (m: BoardMinute) => {
      m.rounds[0].stage = 'pre'
    },
    (m: BoardMinute) => {
      m.rounds[0].status = 'held'
    },
    (m: BoardMinute) => {
      m.rounds[0].trial!.passed = false
    },
    (m: BoardMinute) => {
      m.rounds[0].votes[0].approve = false
    },
    (m: BoardMinute) => {
      m.rounds[0].votes[0] = m.rounds[0].votes[1]
    },
    (m: BoardMinute) => {
      m.portfolio = { status: 'applied', before: [], after: [], moves: [] }
    },
    (m: BoardMinute) => {
      m.title = 'bad\nvalue'
    },
  ]) {
    const item = minute()
    edit(item)
    assert.equal(project(item), undefined)
  }
  const current = [minute(14), { ...minute(13), target: 'other' }, minute(12), minute(11)]
  const db = {
    async boardKnowledge(before = Infinity) {
      return {
        minutes: current.filter((item) => item.seq < before).slice(0, 1),
        policies: [],
        total: current.length,
      }
    },
  }
  assert.deepEqual(await approvedKnowledgeDocuments(db, settings), [doc])
  current.pop()
  assert.deepEqual(await approvedKnowledgeDocuments(db, settings), [])
})

type Metadata = Omit<typeof doc, 'title' | 'content'>
function search(organization = settings.organization) {
  const stored = new Map<string, Metadata>()
  const calls: { path: string; text: string }[] = []
  const transport = {
    authorize: async () => 'fixture-only',
    send: (async (url, init) => {
      assert.equal(init?.redirect, 'error')
      assert.equal(init?.method, 'POST')
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-only')
      const target = new URL(String(url))
      assert.equal(target.origin, endpoint)
      assert.match(target.pathname, /^\/indexes\/vivant-decisions\/docs\/(search|index)$/)
      const text = String(init?.body)
      const body = JSON.parse(text)
      calls.push({ path: target.pathname, text })
      if (target.pathname.endsWith('/search')) {
        assert.equal(body.filter, "organization eq '" + organization + "'")
        assert.equal(
          body.select,
          'id,organization,scope,version,seq' +
            (organization === managed.organization ? ',category,ledgerSeq' : ''),
        )
        const values = [...stored.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
        const start = body.skip ?? 0
        return Response.json({ '@odata.count': stored.size, value: values.slice(start, start + 1000) })
      }
      return Response.json({
        value: body.value.map((row: Record<string, string>) => {
          const { id, organization, scope, seq, version } = row
          if (row['@search.action'] === 'delete') stored.delete(id)
          else
            stored.set(id, {
              id,
              organization,
              scope,
              seq,
              version,
              ...(row.category && { category: row.category, ledgerSeq: row.ledgerSeq }),
            })
          return { status: true, key: id, statusCode: 200 }
        }),
      })
    }) as typeof fetch,
  }
  return { transport, stored, calls }
}

test('プレビューは記録本文を送らず、承認した差分だけを反映。変更・撤回と再実行は重複しない', async () => {
  const { transport, stored, calls } = search()
  const sync = (docs: (typeof doc)[], approval?: string, config = settings) =>
    syncKnowledgeIndex(endpoint, config, docs, transport, approval)
  const first = await sync([doc])
  assert.equal(first.mode, 'preview')
  assert.equal(calls.length, 1)
  assert.ok(!calls[0].text.includes(doc.title) && !calls[0].text.includes(doc.content))
  await assert.rejects(sync([], first.planHash))
  await assert.rejects(sync([doc], first.planHash, { ...settings, source: 'new-source' }))
  assert.equal(stored.size, 0)
  const extra = { ...doc, trace: 'confidential-input' }
  await sync([extra], first.planHash)
  assert.equal(stored.size, 1)
  assert.doesNotMatch(JSON.stringify(calls), /confidential/)
  const repeat = await sync([doc])
  assert.equal(repeat.mode, 'preview')
  assert.equal(repeat.unchanged, 1)
  assert.equal(repeat.upload.length, 0)
  const modified = project({ ...minute(), summary: '新しい要約' })!
  const next = await sync([modified])
  assert.equal(next.mode, 'preview')
  await sync([modified], next.planHash)
  assert.equal(stored.get(doc.id)?.version, modified.version)
  const revoke = { ...settings, allow: [] }
  const empty = await sync([], undefined, revoke)
  assert.equal(empty.mode, 'preview')
  assert.equal(empty.remove.length, 1)
  await sync([], empty.planHash, revoke)
  assert.equal(stored.size, 0)
})

test('異なる組織・送信先・不正な権限・不完全な応答では索引処理を中止する', async () => {
  const { transport, stored, calls } = search()
  for (const wrong of ['https://example.invalid', endpoint + '/other', endpoint + '?redirect=1'])
    await assert.rejects(syncKnowledgeIndex(wrong, settings, [doc], transport))
  for (const wrong of [
    { ...doc, scope: 'unshared' },
    { ...doc, organization: 'other' },
    project(minute(99))!,
  ])
    await assert.rejects(syncKnowledgeIndex(endpoint, settings, [wrong], transport))
  assert.equal(calls.length, 0)
  stored.set(doc.id, { ...doc, organization: 'other' })
  await assert.rejects(syncKnowledgeIndex(endpoint, settings, [], transport))
  stored.clear()
  const plan = await syncKnowledgeIndex(endpoint, settings, [doc], transport)
  assert.equal(plan.mode, 'preview')
  for (const response of [
    Response.json({ value: [] }, { status: 207 }),
    Response.json({ value: [{ key: doc.id, status: false, statusCode: 400 }] }),
    Response.json({ value: [{ key: 'other', status: true, statusCode: 200 }] }),
  ]) {
    const send: typeof fetch = (url, init) =>
      String(url).includes('/docs/index?') ? Promise.resolve(response) : transport.send(url, init)
    await assert.rejects(
      syncKnowledgeIndex(endpoint, settings, [doc], { ...transport, send }, plan.planHash),
    )
  }
  let checked = 0
  const authorize = async () => {
    if (++checked > 1) throw Error('revoked')
    return 'fixture-only'
  }
  await assert.rejects(
    syncKnowledgeIndex(endpoint, settings, [doc], { ...transport, authorize }, plan.planHash),
    /revoked/,
  )
  assert.equal(stored.size, 0)
})

test('管理CLIは操作未指定時に停止し、索引スキーマはオフラインで確認可能', async () => {
  await assert.rejects(runKnowledgeIndex([]))
  await assert.rejects(runKnowledgeIndex(['--sync', '--plan']))
  await assert.rejects(runKnowledgeIndex(['--apply', 'unapproved']))
  assert.deepEqual(await runKnowledgeIndex(['--schema']), knowledgeIndexSchema())
  for (const field of knowledgeIndexSchema().fields) {
    assert.equal(field.retrievable, true)
    assert.equal(field.filterable, !['title', 'content'].includes(field.name))
  }
})

function service() {
  const base = search(managed.organization)
  const resources = new Map<string, Record<string, unknown>>()
  const writes: string[] = []
  const send: typeof fetch = async (url, init) => {
    const target = new URL(String(url))
    if (init?.method === 'POST') return base.transport.send(url, init)
    assert.equal(target.origin, endpoint)
    assert.equal(
      target.searchParams.get('api-version'),
      target.pathname.startsWith('/indexes') ? '2024-07-01' : '2026-10-01',
    )
    assert.equal(init?.redirect, 'error')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer fixture-only')
    const path = target.pathname
    if (init?.method === 'GET') {
      const resource = resources.get(path)
      return resource
        ? Response.json({ '@odata.etag': 'opaque', ...resource })
        : new Response(null, { status: 404 })
    }
    assert.equal(init?.method, 'PUT')
    assert.equal(headers.get('If-None-Match'), '*')
    assert.ok(!resources.has(path))
    writes.push(path)
    resources.set(path, JSON.parse(String(init.body)))
    // Simulate a concurrent creator committing the same definition.
    return new Response(null, { status: writes.length === 2 ? 412 : 201 })
  }
  return { ...base, resources, writes, transport: { ...base.transport, send } }
}

test('初回だけ3資源を作成し、別の索引や追加資料が混在する既存の設定は上書きしない', async () => {
  const { transport, writes, resources } = service()
  await assert.rejects(provisionManagedKnowledge({ ...managed, organization: 'different' }, transport))
  assert.equal(writes.length, 0)
  await provisionManagedKnowledge(managed, transport)
  await provisionManagedKnowledge(managed, transport)
  assert.deepEqual(writes, [
    "/indexes('vivant-decisions')",
    "/knowledgesources('vivant-decisions-source')",
    "/knowledgebases('vivant-decisions-kb')",
  ])
  const [index, source, base] = writes.map((key) => resources.get(key)!)
  assert.deepEqual(index, knowledgeIndexSchema(managed.index, true))
  assert.deepEqual(source.searchIndexParameters, {
    searchIndexName: managed.index,
    baseFilter: "organization eq 'example-knowledge'",
    sourceDataFields: knowledgeIndexSchema(managed.index, true).fields.map(({ name }) => ({ name })),
    searchFields: [{ name: 'title' }, { name: 'content' }],
    semanticConfigurationName: 'decisions',
  })
  assert.deepEqual(base.retrievalReasoningEffort, { kind: 'minimal' })
  const changed = structuredClone(base)
  base.knowledgeSources = [{ name: managed.source }, { name: 'company' }]
  await assert.rejects(provisionManagedKnowledge(managed, transport))
  resources.set(writes[2], changed)
  source.searchIndexParameters = { searchIndexName: 'others' }
  await assert.rejects(provisionManagedKnowledge(managed, transport))
  index.fields = []
  await assert.rejects(provisionManagedKnowledge(managed, transport))
  assert.equal(writes.length, 3)
})

test('全件をページで取得して連番上限・業務名を照合し、許可の明示的な空配列を尊重する', async () => {
  const raw = { ...minute(15), title: '依頼文は非公開' }
  const records = [minute(16), raw, { ...minute(14), target: 'unshared' }, minute(13)]
  const board = {
    async boardKnowledge(before = Infinity) {
      return {
        minutes: records.filter((item) => item.seq < before).slice(0, 1),
        policies: [],
        total: records.length,
      }
    },
  }
  const selection = {
    organization: managed.organization,
    scopes: ['billing'],
    titles: new Map([['billing', doc.title]]),
    through: 15,
  }
  const docs = await approvedKnowledgeDocuments(board, selection)
  assert.deepEqual(
    docs.map(({ seq, title }) => [seq, title]),
    [
      ['15', '業務の決裁記録'],
      ['13', doc.title],
    ],
  )
  assert.deepEqual(await approvedKnowledgeDocuments(board, { ...selection, allow: [] }), [])
  assert.deepEqual(await approvedKnowledgeDocuments(board, { ...selection, allow: [16] }), [])
  await assert.rejects(approvedKnowledgeDocuments(board, { ...selection, through: -1 }))
  await assert.rejects(approvedKnowledgeDocuments(board, { ...selection, completeSnapshot: true }), /欠け/)
})

test('千件を超える一覧を照合し、欠損ページや古い復元台帳があれば削除前に止める', async () => {
  const { transport, calls, stored } = service()
  const docs = Array.from({ length: 1002 }, (_, i) =>
    approvedKnowledgeDocument(managed.organization, 'billing', minute(i + 1))!,
  )
  const selection = { through: 1002, scopes: ['billing'] }
  const sync = (docs: (typeof doc)[]) => syncManagedKnowledgeIndex(managed, selection, docs, transport)
  assert.deepEqual(await sync(docs), { total: 1002, uploaded: 1002, deleted: 0 })
  assert.deepEqual(await sync(docs), { total: 1002, uploaded: 0, deleted: 0 })
  assert.ok(calls.some(({ text }) => JSON.parse(text).skip === 1000))
  await assert.rejects(syncManagedKnowledgeIndex(managed, { ...selection, through: 1001 }, [], transport))
  await assert.rejects(
    syncManagedKnowledgeIndex(managed, selection, [], {
      ...transport,
      send: async (url, init) =>
        JSON.parse(String(init?.body)).skip
          ? Response.json({ '@odata.count': 1002, value: [] })
          : transport.send(url, init),
    }),
  )
  assert.equal(stored.size, 1002)
  assert.deepEqual(await sync([]), { total: 0, uploaded: 0, deleted: 1002 })
})

test('同期ジョブは初期台帳を待ち、原本の撤回と同期失敗を組織ごとに記録する', async (t) => {
  const { PGlite } = await import('@electric-sql/pglite')
  const sql = new PGlite('memory://')
  t.after(() => sql.close())
  const live: Query = (statement, args) => sql.query(statement, args)
  // PGlite has only one session. Keep the status updates in autocommit.
  const pinned: Query = async (statement, args) =>
    statement.startsWith('BEGIN ') ? { rows: [] } : live(statement, args)
  const status = (organization = managed.organization) =>
    readKnowledgeSyncStatus({ transaction: (run) => run(live) }, organization)
  await initializeKnowledgeSync(live)
  await live(
    'CREATE TABLE vivant_platform_snapshot (singleton boolean PRIMARY KEY, seq integer, state jsonb)',
  )
  await live('CREATE TABLE vivant_board_minutes(seq integer)')
  await live('CREATE TABLE vivant_threads(assignment_id text, trashed boolean)')
  await live('CREATE TABLE vivant_knowledge_links(seq integer)')
  const jobs = [
    { id: 'billing', approved: true, title: doc.title },
    { id: 'unapproved', approved: false },
    { id: 'previous', approved: true, supersededBy: ['billing'] },
  ]
  const records = [
    { ...minute(14), target: 'unapproved' },
    { ...minute(13), target: 'previous' },
    { ...minute(12), title: 'private-request' },
    minute(11),
  ]
  const { transport, calls, writes, stored } = service()
  let waits = 0
  const runtime = {
    pinned,
    live,
    transport,
    pause: async () => {
      waits++
    },
    board: {
      async boardKnowledge(before = Infinity) {
        return { minutes: records.filter((item) => item.seq < before), policies: [], total: records.length }
      },
    },
  }
  assert.equal(await status(), null)
  await assert.rejects(runManagedKnowledgeJob(managed, undefined, runtime), /初期設定/)
  assert.equal(waits, 5)
  assert.equal(writes.length, 0)
  assert.equal((await status())?.state, 'failed')
  // A deployment can race its first scheduled job while the web app still
  // has no replicas. Only the lock holder can initialize the ledger once.
  let busy = true
  let prepared = 0
  const run = (policy?: KnowledgeSettings) =>
    runManagedKnowledgeJob(managed, policy, {
      ...runtime,
      pinned: async (statement, args) => {
        if (busy && statement.includes('pg_try_advisory_lock')) {
          busy = false
          return { rows: [] }
        }
        return pinned(statement, args)
      },
      async prepareLedger() {
        assert.equal(busy, false)
        prepared++
        await live('INSERT INTO vivant_platform_snapshot VALUES (true, 20, $1::jsonb)', [
          JSON.stringify({ assignments: jobs }),
        ])
      },
    })
  assert.deepEqual(await run(), { total: 2, uploaded: 2, deleted: 0 })
  assert.equal(waits, 6)
  assert.equal(prepared, 1)
  assert.doesNotMatch(JSON.stringify(calls), /private-request|confidential|unapproved|previous/)
  const success = await status()
  assert.equal(success?.state, 'succeeded')
  assert.equal(success?.total, 2)
  assert.ok(success?.lastSucceededAt && success.finishedAt)
  assert.equal(await status('other'), null)
  assert.deepEqual(await run(settings), { total: 1, uploaded: 0, deleted: 1 })
  assert.equal(prepared, 1)
  const before = (await status())!.lastSucceededAt
  await assert.rejects(
    runManagedKnowledgeJob(managed, undefined, {
      ...runtime,
      transport: {
        ...transport,
        authorize: async () => {
          throw Error('confidential-token')
        },
      },
    }),
    /検索先/,
  )
  assert.equal((await status())?.state, 'failed')
  assert.equal((await status())?.lastSucceededAt, before)
  assert.doesNotMatch(
    JSON.stringify(await live('SELECT * FROM vivant_knowledge_sync')),
    /confidential-token|private-request/,
  )
  await assert.rejects(
    runManagedKnowledgeJob(managed, undefined, {
      ...runtime,
      transport: {
        ...transport,
        authorize: async () => {
          await live('UPDATE vivant_platform_snapshot SET seq=seq+1')
          return 'fixture-only'
        },
      },
    }),
    /台帳が更新/,
  )
  assert.equal(stored.size, 1)
  assert.deepEqual(await run({ ...settings, allow: [] }), { total: 0, uploaded: 0, deleted: 1 })
  assert.equal(stored.size, 0)
  assert.equal((await status())?.deleted, 1)

  // Real ledger shape through SQL projection, initial sync, scope change,
  // removal from the visible thread set, restoration and withdrawal.
  const monthly = reviewedAssignment()
  const saveJob = async () => {
    await live(`UPDATE vivant_platform_snapshot SET state=$1::jsonb,seq=seq+1`, [
      JSON.stringify({ assignments: [monthly] }),
    ])
  }
  await saveJob()
  const startAt = calls.length
  assert.deepEqual(await run(), { total: 2, uploaded: 2, deleted: 0 })
  const changed = calls.slice(startAt).find((call) => call.path.endsWith('/index'))!
  const indexed = JSON.parse(changed.text).value as { scope: string; category: string }[]
  assert.deepEqual(indexed.map((row) => row.category).sort(), ['procedure', 'result'])
  assert.ok(indexed.every((row) => row.scope === monthly.id))
  assert.doesNotMatch(changed.text, /private-|private_|confidential/)
  assert.deepEqual(await run(), { total: 2, uploaded: 0, deleted: 0 })
  assert.deepEqual(await run({ ...settings, scopes: [monthly.id] }), { total: 0, uploaded: 0, deleted: 2 })
  assert.deepEqual(await run(), { total: 2, uploaded: 2, deleted: 0 })
  await live('INSERT INTO vivant_threads(assignment_id,trashed) VALUES ($1,true)', [monthly.id])
  assert.deepEqual(await run(), { total: 0, uploaded: 0, deleted: 2 })
  await live('UPDATE vivant_threads SET trashed=false')
  assert.deepEqual(await run(), { total: 2, uploaded: 2, deleted: 0 })
  monthly.approved = false
  await saveJob()
  assert.deepEqual(await run(), { total: 0, uploaded: 0, deleted: 2 })
})

test('定期同期は無効化時または専用の書き込み ID 不在時に外部接続しない', async (t) => {
  t.mock.property(process, 'env', { VIVANT_KNOWLEDGE_RETRIEVAL: JSON.stringify({ mode: 'off' }) })
  assert.deepEqual(await runKnowledgeIndex(['--sync']), { mode: 'off' })
  delete process.env.VIVANT_KNOWLEDGE_RETRIEVAL
  const stem = 'dev-vivant-abcdefghi1234'
  Object.assign(process.env, {
    VIVANT_RUNTIME: 'azure',
    VIVANT_KNOWLEDGE_ENDPOINT: 'https://iq-' + stem + '.search.windows.net',
    VIVANT_KNOWLEDGE_ORGANIZATION: 'iq-' + stem,
    VIVANT_HOST: stem + '.' + crypto.randomUUID() + '.azurecontainerapps.io',
    AZURE_CLIENT_ID: crypto.randomUUID(),
  })
  await assert.rejects(runKnowledgeIndex(['--sync']), /同期専用/)
  process.env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID = process.env.AZURE_CLIENT_ID
  await assert.rejects(runKnowledgeIndex(['--sync']), /同期専用/)
  await assert.rejects(runKnowledgeIndex(['--plan']), /標準環境/)
  await assert.rejects(runKnowledgeIndex(['--apply', 'a'.repeat(64)]), /標準環境/)
})

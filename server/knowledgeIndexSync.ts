import { knowledgeHash, type KnowledgeIndexDocument } from './knowledgeIndex.ts'
import type { KnowledgeSettings, managedKnowledgeSettings } from './knowledgeSettings.ts'
import { directEndpoint } from './pluginRoute.ts'
import { workKnowledgeId } from './workKnowledge.ts'

const identifiers = ['id', 'organization', 'scope', 'version', 'seq']
const api = '?api-version=2024-07-01'
const hash = /^[0-9a-f]{64}$/
const label = /^[a-zA-Z0-9_-]{1,128}$/
type Entry = Omit<KnowledgeIndexDocument, 'title' | 'content'>
export type ManagedKnowledge = NonNullable<ReturnType<typeof managedKnowledgeSettings>>
export type SearchTransport = {
  authorize: (signal: AbortSignal) => Promise<string>
  send?: typeof fetch
  signal?: AbortSignal
}

export function knowledgeIndexSchema(name = 'vivant-decisions', managed = false) {
  const metadata = managed ? [...identifiers, 'category', 'ledgerSeq'] : identifiers
  return {
    name,
    fields: [...metadata, 'title', 'content'].map((field) => {
      const searchable = !metadata.includes(field)
      return {
        name: field,
        type: 'Edm.String',
        key: field === 'id',
        searchable,
        retrievable: true,
        filterable: !searchable,
        sortable: field === 'id',
        ...(searchable && { analyzer: 'ja.microsoft' }),
      }
    }),
    semantic: {
      defaultConfiguration: 'decisions',
      configurations: [
        {
          name: 'decisions',
          prioritizedFields: {
            titleField: { fieldName: 'title' },
            prioritizedContentFields: [{ fieldName: 'content' }],
          },
        },
      ],
    },
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('索引の対象、件数、またはAzure AI Searchの応答が一致しません。')
}

function category(seq: string) {
  if (seq === 'procedure') return 'procedure'
  return seq.startsWith('result-') ? 'result' : 'decision'
}

function checkKey(row: Entry, org: string, managed: boolean) {
  check(
    row?.organization === org &&
      typeof row.scope === 'string' &&
      label.test(row.scope) &&
      typeof row.seq === 'string' &&
      typeof row.id === 'string' &&
      (/^[1-9][0-9]{0,9}$/.test(row.seq)
        ? row.id === knowledgeHash(['vivant.board.v1', org, row.seq])
        : managed && row.id === workKnowledgeId(org, row.scope, row.seq)) &&
      typeof row.version === 'string' &&
      hash.test(row.version),
  )
}

async function json(response: Response) {
  check(
    response.status === 200 &&
      !response.redirected &&
      response.body &&
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
  )
  let length = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of response.body) {
    length += chunk.byteLength
    check(length <= 2 * 1024 * 1024)
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

async function request(
  transport: SearchTransport,
  url: string,
  method: 'GET' | 'PUT' | 'POST',
  body?: unknown,
) {
  const timeout = AbortSignal.timeout(20000)
  const signal = transport.signal ? AbortSignal.any([timeout, transport.signal]) : timeout
  signal.throwIfAborted()
  const token = await transport.authorize(signal)
  check(token && !signal.aborted)
  const response = await (transport.send ?? fetch)(url, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      ...(method === 'PUT' && { 'If-None-Match': '*' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  })
  check(!response.redirected)
  return response
}

// Search returns additional default properties and ETags. Match all declared
// fields and array members, in particular the entire list of knowledge sources.
function matches(expected: unknown, actual: unknown): boolean {
  if (Array.isArray(expected))
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((item, i) => matches(item, actual[i]))
    )
  if (expected && typeof expected === 'object')
    return (
      !!actual &&
      typeof actual === 'object' &&
      !Array.isArray(actual) &&
      Object.entries(expected).every(([key, value]) =>
        matches(value, (actual as Record<string, unknown>)[key]),
      )
    )
  return expected === actual
}

function checkManaged(target: ManagedKnowledge) {
  check(
    target.endpoint === directEndpoint(target.endpoint, 'foundryIQ') &&
      target.endpoint === 'https://' + target.organization + '.search.windows.net' &&
      target.index === 'vivant-decisions' &&
      target.source === 'vivant-decisions-source' &&
      target.knowledgeBase === 'vivant-decisions-kb',
  )
}

export async function provisionManagedKnowledge(target: ManagedKnowledge, transport: SearchTransport) {
  checkManaged(target)
  const { endpoint, organization, index, source, knowledgeBase } = target
  const schema = knowledgeIndexSchema(index, true)
  const knowledgeApi = '?api-version=2026-10-01'
  const resources = [
    { path: "/indexes('" + index + "')" + api, definition: schema },
    {
      path: "/knowledgesources('" + source + "')" + knowledgeApi,
      definition: {
        name: source,
        kind: 'searchIndex',
        searchIndexParameters: {
          searchIndexName: index,
          semanticConfigurationName: schema.semantic.defaultConfiguration,
          sourceDataFields: schema.fields.map(({ name }) => ({ name })),
          searchFields: [{ name: 'title' }, { name: 'content' }],
          baseFilter: "organization eq '" + organization + "'",
        },
      },
    },
    {
      path: "/knowledgebases('" + knowledgeBase + "')" + knowledgeApi,
      definition: {
        name: knowledgeBase,
        knowledgeSources: [{ name: source }],
        retrievalReasoningEffort: { kind: 'minimal' },
        outputMode: 'extractiveData',
      },
    },
  ]
  // Never replace an existing resource. A concurrent creator must have
  // installed exactly the same contract before the first upload is allowed.
  for (const { path, definition } of resources) {
    const url = endpoint + path
    let existing = await request(transport, url, 'GET')
    if (existing.status === 404) {
      await existing.body?.cancel()
      const created = await request(transport, url, 'PUT', definition)
      await created.body?.cancel()
      check([200, 201, 204, 409, 412].includes(created.status))
      existing = await request(transport, url, 'GET')
    }
    const current = await json(existing)
    check(
      matches(definition, current) &&
        !current.corsOptions &&
        (!current.models || matches([], current.models)),
    )
  }
}

const automatic = Symbol()
type Selection = Pick<KnowledgeSettings, 'organization' | 'index' | 'source' | 'scopes'> & {
  allow?: number[]
  through?: number
}

// Only the organization-specific inventory and stable keys travel during preview.
// The CLI authorizes against the current ledger revision before every request.
async function reconcile(
  endpoint: string,
  settings: Selection,
  documents: KnowledgeIndexDocument[],
  transport: SearchTransport,
  approval?: string | typeof automatic,
) {
  const { organization, index } = settings
  const origin = directEndpoint(endpoint, 'foundryIQ')
  check(
    origin &&
      label.test(organization) &&
      /^[a-z0-9][a-z0-9_-]{1,127}$/.test(index) &&
      !index.includes('--'),
  )
  const scopes = new Set(settings.scopes)
  const permitted = settings.allow && new Set(settings.allow)
  const desired = new Map<string, KnowledgeIndexDocument>()
  for (const doc of documents) {
    checkKey(doc, organization, approval === automatic)
    check(
      !desired.has(doc.id) &&
        scopes.has(doc.scope) &&
        (permitted === undefined || permitted.has(Number(doc.seq))),
    )
    check(typeof doc.title === 'string' && !!doc.title && typeof doc.content === 'string' && !!doc.content)
    // Do not serialize a caller's object. Extra fields could contain source material.
    const { id, scope, seq, version, title, content } = doc
    desired.set(id, { id, organization, scope, seq, version, title, content })
  }
  async function post(path: 'search' | 'index', body: unknown) {
    const url = origin + '/indexes/' + index + '/docs/' + path + api
    return json(await request(transport, url, 'POST', body))
  }
  const existing = new Map<string, Entry>()
  let count: number | undefined
  let previous = ''
  do {
    // Keep the same origin and filter. Never follow a service-supplied URL.
    const list = await post('search', {
      search: '*',
      filter: "organization eq '" + organization + "'",
      select:
        approval === automatic
          ? [...identifiers, 'category', 'ledgerSeq'].join(',')
          : identifiers.join(','),
      orderby: 'id asc',
      count: true,
      top: 1000,
      ...(existing.size && { skip: existing.size }),
    })
    const total = list?.['@odata.count']
    check(Number.isSafeInteger(total) && total >= 0 && (count === undefined || total === count))
    count = total
    check(Array.isArray(list.value) && list.value.length === Math.min(1000, total - existing.size))
    for (const item of list.value as (Entry & { category?: string; ledgerSeq?: string })[]) {
      checkKey(item, organization, approval === automatic)
      check(item.id > previous)
      // A restored or newly initialized database must not erase newer records.
      if (settings.through !== undefined) {
        check(item.category === category(item.seq))
        check(typeof item.ledgerSeq === 'string' && /^[1-9][0-9]{0,9}$/.test(item.ledgerSeq))
        check(Number(item.ledgerSeq) <= settings.through)
        if (item.category === 'decision') check(Number(item.seq) <= settings.through)
      }
      const { id, scope, seq, version } = item
      previous = id
      existing.set(id, { id, organization, scope, seq, version })
    }
    if (existing.size === count) check(!list['@odata.nextLink'] && !list['@search.nextPageParameters'])
  } while (existing.size !== count)
  const byId = (a: Entry, b: Entry) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1)
  const prior = [...existing.values()].sort(byId)
  const remove = prior.filter((item) => !desired.has(item.id))
  const upload = [...desired.values()]
    .filter((doc) => {
      const before = existing.get(doc.id)
      return before?.scope !== doc.scope || before.version !== doc.version
    })
    .sort(byId)
  const target = { origin, index, organization, source: settings.source }
  const report = {
    target,
    unchanged: desired.size - upload.length,
    removed: remove.length,
    uploaded: upload.length,
  }
  if (approval !== automatic) {
    const planHash = knowledgeHash([target, settings, prior, upload])
    if (approval === undefined) return { mode: 'preview' as const, ...report, remove, upload, planHash }
    if (!hash.test(approval) || approval !== planHash)
      throw Error('計画が変わりました。送信内容と削除対象を再確認してください。')
  }

  // Revocations precede replacements. No automatic retry of an ambiguous write.
  for (const actions of [
    remove.map(({ id }) => ({ '@search.action': 'delete', id })),
    upload.map((doc) => ({
      '@search.action': 'upload',
      ...doc,
      ...(approval === automatic && { category: category(doc.seq), ledgerSeq: String(settings.through) }),
    })),
  ]) {
    for (let i = 0; i < actions.length; i += 100) {
      const value = actions.slice(i, i + 100)
      const pending = new Set(value.map((action) => action.id))
      const response = await post('index', { value })
      check(Array.isArray(response?.value) && response.value.length === value.length)
      for (const row of response.value)
        check(row?.status === true && [200, 201].includes(row.statusCode) && pending.delete(row.key))
      check(!pending.size)
    }
  }
  return { mode: 'applied' as const, ...report }
}

export async function syncKnowledgeIndex(
  endpoint: string,
  settings: KnowledgeSettings,
  documents: KnowledgeIndexDocument[],
  transport: SearchTransport,
  approval?: string,
) {
  check(settings.mode === 'required' && Array.isArray(settings.allow) && documents.length <= 1000)
  return reconcile(endpoint, settings, documents, transport, approval)
}

export async function syncManagedKnowledgeIndex(
  target: ManagedKnowledge,
  selection: Pick<Selection, 'scopes' | 'allow'> & { through: number },
  documents: KnowledgeIndexDocument[],
  transport: SearchTransport,
) {
  checkManaged(target)
  const { scopes, allow, through } = selection
  check(
    Number.isSafeInteger(through) &&
      through > 0 &&
      documents.every((doc) => category(doc.seq) !== 'decision' || Number(doc.seq) <= through),
  )
  const report = await reconcile(
    target.endpoint,
    { ...target, scopes, allow, through },
    documents,
    transport,
    automatic,
  )
  check(report.mode === 'applied')
  return { total: report.unchanged + report.uploaded, uploaded: report.uploaded, deleted: report.removed }
}

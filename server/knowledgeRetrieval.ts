import { organizationAccess } from './ai-config.ts'
import { managedToken, searchResource } from './azure.ts'
import { approvedKnowledgeDocument, type KnowledgeIndexDocument } from './knowledgeIndex.ts'
import {
  enterpriseSettings,
  knowledgeService,
  knowledgeSettings,
  managedKnowledgePolicy,
  managedKnowledgeSettings,
  requireKnowledgeBinding,
  type EnterpriseSettings,
  type KnowledgeSettings,
} from './knowledgeSettings.ts'
import type { openLedger } from './ledger.ts'
import { limits } from './limits.ts'
import { customCredential } from './pluginBindings.ts'
import { pluginCredential } from './pluginAuth.ts'
import { requestURL } from './pluginRoute.ts'
import type { Assignment, Session } from './schema.ts'
import { resolveThread } from './threads.ts'
import { captureUsage } from './usage.ts'
import { boundedJson } from './voice.ts'
import { ReadIssue } from './webTransport.ts'
import { workKnowledgeDocuments, workKnowledgeSource } from './workKnowledge.ts'

type DB = Pick<Awaited<ReturnType<typeof openLedger<Session>>>, 'read' | 'knowledgeMinutes'>
type Reference = { source: string; text: string }
type Inquiry = {
  kind: 'text' | 'voice'
  model: string
  target?: string
  query: string
  through: number
}
type Request = Inquiry | { kind: 'workflow'; job: Assignment }
type Managed = NonNullable<ReturnType<typeof managedKnowledgeSettings>> & {
  consultation: boolean
  workflow: boolean
  scopes?: string[]
  allow?: number[]
  identity?: string
}
type DecisionPolicy = Managed | KnowledgeSettings
type Policy = DecisionPolicy | EnterpriseSettings

function decisionSettings(): DecisionPolicy | undefined {
  const managed = managedKnowledgeSettings()
  if (!managed) return knowledgeSettings()
  const policy = managedKnowledgePolicy()
  // Existing permissions can narrow the internal corpus but cannot change the
  // installed Search destination, credentials or organization.
  return {
    ...managed,
    consultation: policy?.consultation ?? true,
    workflow: policy?.workflow ?? true,
    scopes: policy?.scopes,
    allow: policy?.allow,
    identity: process.env.AZURE_CLIENT_ID,
  }
}

function declined(): never {
  throw new ReadIssue('Foundry IQ の検索範囲か出典の版が変わりました。現在の許可と原本を確認してください。')
}

async function internalCredential(settings: Managed, signal: AbortSignal) {
  const url = requestURL(settings.endpoint, 'foundryIQ', false, { knowledgeBase: settings.knowledgeBase })
  if (!url || JSON.stringify(settings) !== JSON.stringify(decisionSettings())) return declined()
  const token = await managedToken(searchResource, signal)
  return { url, headers: { Authorization: 'Bearer ' + token } }
}

function authorizedScopes(request: Request, state: Session, settings: Policy) {
  const managed = 'endpoint' in settings
  const readable = state.assignments.filter(
    (job) =>
      !job.supersededBy && (!managed || (job.approved === true && /^[a-zA-Z0-9_-]{1,128}$/.test(job.id))),
  )
  const allowed = new Set(readable.map((job) => job.id))
  let target: string | undefined
  if (request.kind === 'workflow') {
    if (!settings.workflow) return []
    target = request.job.id
    if (settings.scopes && !settings.scopes.includes(target)) return []
    const job = state.assignments.find((row) => row.id === target)
    if (
      !job?.approved ||
      job.supersededBy ||
      job.brief !== request.job.brief ||
      job.model !== request.job.model
    )
      return declined()
  } else {
    if (!settings.consultation) return []
    const access = organizationAccess()
    const thread = resolveThread(state, request.target)
    if (
      access.model !== request.model ||
      (request.kind === 'voice' && !access.voice) ||
      !thread ||
      thread.meta?.archived ||
      thread.job?.supersededBy
    )
      return declined()
    target = thread.job?.id
  }
  return (settings.scopes ?? [...allowed]).filter(
    (scope) => (!target || scope === target) && allowed.has(scope),
  )
}

// Select words already authorized for the destination. Never forward a transcript,
// private input, prior messages, an attachment or a free-form user query.
const words = new Intl.Segmenter('ja', { granularity: 'word' })
function intent(request: Request, vocabulary: string) {
  const query = (request.kind === 'workflow' ? request.job.brief : request.query)
    .slice(0, 500)
    .normalize('NFKC')
    .toLowerCase()
    .trim()
  if (!query) return
  const approved = vocabulary.normalize('NFKC').toLowerCase()
  const terms = new Set<string>()
  for (const { segment, isWordLike } of words.segment(query)) {
    if (
      isWordLike &&
      /^[\p{Script=Han}\p{Script=Katakana}a-z]{2,20}$/u.test(segment) &&
      approved.includes(segment)
    )
      terms.add(segment)
    if (terms.size === 8) break
  }
  if (terms.size) return Array.from(terms).join(' ')
  if (
    request.kind === 'workflow' ||
    /業務|決裁|方針|承認|議事録|規程|規定|社内|手順|記録|根拠|前例/.test(query)
  )
    return '業務の方針と判断記録'
}

function invalidResponse(): never {
  throw new ReadIssue('Foundry IQ の検索結果と出典を確認できませんでした。')
}

function extract(data: unknown) {
  if (
    !data ||
    typeof data !== 'object' ||
    'error' in data ||
    !('response' in data) ||
    !Array.isArray(data.response)
  )
    return invalidResponse()
  const results: Record<string, unknown>[] = []
  for (const message of data.response) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content) || !message.content.length)
      return invalidResponse()
    for (const part of message.content) {
      if (part?.type !== 'text' || typeof part.text !== 'string') return invalidResponse()
      const docs = JSON.parse(part.text)
      if (!Array.isArray(docs)) return invalidResponse()
      for (const doc of docs) {
        if (!doc || typeof doc !== 'object' || Array.isArray(doc) || results.length >= 3)
          return invalidResponse()
        results.push(doc)
      }
    }
  }
  return results
}

async function retrieve(
  auth: { url: string; headers: Record<string, string> },
  search: string,
  source: string,
  filterAddOn: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const response = await fetch(auth.url, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal,
    headers: { ...auth.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      intents: [{ type: 'semantic', search }],
      knowledgeSourceParams: [{ kind: 'searchIndex', knowledgeSourceName: source, filterAddOn }],
      retrievalReasoningEffort: { kind: 'minimal' },
      outputMode: 'extractiveData',
      maxOutputDocuments: 3,
      maxOutputSizeInTokens: 5000,
    }),
  })
  try {
    if (
      response.status !== 200 ||
      response.redirected ||
      !response.body ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
    ) {
      await response.body?.cancel().catch(() => {})
      return invalidResponse()
    }
    const data = await boundedJson(response.body, 256 * 1024)
    signal.throwIfAborted()
    const hits = extract(data)
    const serialized = JSON.stringify(hits)
    for (const value of Object.values(auth.headers))
      if (serialized.includes(value.replace(/^Bearer /i, ''))) return invalidResponse()
    return hits
  } finally {
    if (response.ok) await captureUsage(knowledgeService, undefined)
  }
}

function category(doc: KnowledgeIndexDocument) {
  return doc.seq === 'procedure' ? 'procedure' : doc.seq.startsWith('result-') ? 'result' : 'decision'
}

function citation(doc: KnowledgeIndexDocument, workflow: boolean): Reference {
  return {
    source: category(doc) === 'decision' ? 'Foundry IQ・決裁記録#' + doc.seq : workKnowledgeSource(doc),
    text: doc.title + '\n' + doc.content + (workflow ? '\n出典の版 ' + doc.version : ''),
  }
}

async function ensureCurrent(
  db: DB,
  request: Request,
  settings: Policy,
  scopes: string[],
  signal: AbortSignal,
  titles?: Map<string, string | undefined>,
) {
  const current = await db.read()
  if (
    !current ||
    JSON.stringify(authorizedScopes(request, current.state, settings)) !== JSON.stringify(scopes)
  )
    return declined()
  if ('terms' in settings) requireKnowledgeBinding(settings, current.state.modelGrants)
  else {
    if (JSON.stringify(settings) !== JSON.stringify(decisionSettings())) return declined()
    if (!('endpoint' in settings)) requireKnowledgeBinding(settings, current.state.modelGrants)
    if (
      titles &&
      current.state.assignments.some((job) => titles.has(job.id) && titles.get(job.id) !== job.title)
    )
      return declined()
  }
  signal.throwIfAborted()
  return current.state
}

// Scope IDs and record numbers are validated ASCII. Batch large portfolios
// without ever dropping a filter or sending a version per historical record.
function decisionFilters(
  settings: DecisionPolicy,
  scopes: string[],
  work: KnowledgeIndexDocument[],
  allow?: number[],
) {
  const kinds = work.length
    ? "(category eq 'decision' or ((category eq 'procedure' or category eq 'result') and search.in(version, '" +
      work.map((doc) => doc.version).join(',') +
      "', ',')))"
    : "category eq 'decision'"
  const base =
    "organization eq '" +
    settings.organization +
    "'" +
    ('endpoint' in settings ? ' and ' + kinds : '') +
    (allow ? " and search.in(seq, '" + allow.join(',') + "', ',')" : '') +
    " and search.in(scope, '"
  const suffix = "', ',')"
  const groups: string[] = []
  let ids = ''
  for (const scope of scopes) {
    if (base.length + ids.length + scope.length + 1 + suffix.length > 64 * 1024) {
      groups.push(base + ids + suffix)
      ids = ''
    }
    ids += (ids ? ',' : '') + scope
  }
  if (ids) groups.push(base + ids + suffix)
  return groups
}

async function decisions(
  db: DB,
  request: Request,
  settings: DecisionPolicy,
  signal: AbortSignal,
  saved?: Reference[],
) {
  const initial = await db.read()
  if (!initial) return declined()
  const scopes = authorizedScopes(request, initial.state, settings)
  const through = request.kind === 'workflow' ? initial.seq : Math.min(request.through, initial.seq)
  const allow = settings.allow?.filter((n) => n <= through)
  if (!scopes.length || allow?.length === 0) return []
  const scopeSet = new Set(scopes)
  // Narrowing an inbox search to one approved job does not turn it into a
  // conversation about that job. Only an actual workflow or linked thread
  // can use its procedure and quality-reviewed deliverables.
  const currentWork = (state: Session) => {
    if (!('endpoint' in settings) || allow !== undefined || scopes.length !== 1) return []
    const job =
      request.kind === 'workflow'
        ? state.assignments.find((j) => j.id === request.job.id)
        : request.target
          ? resolveThread(state, request.target)?.job
          : undefined
    if (!job || !scopeSet.has(job.id) || job.approved !== true || job.supersededBy) return []
    return workKnowledgeDocuments(settings.organization, job)
  }
  const work = currentWork(initial.state)
  const titles =
    'endpoint' in settings
      ? new Map(
          initial.state.assignments.filter((job) => scopeSet.has(job.id)).map((job) => [job.id, job.title]),
        )
      : undefined
  const guard = async () => {
    const state = await ensureCurrent(db, request, settings, scopes, signal, titles)
    if (JSON.stringify(work) !== JSON.stringify(currentWork(state))) return declined()
  }
  if (!('endpoint' in settings)) requireKnowledgeBinding(settings, initial.state.modelGrants)
  const read = async (selected = allow) => {
    const rows = await db.knowledgeMinutes({ scopes, allow: selected, through })
    signal.throwIfAborted()
    return rows.flatMap((minute) => {
      if (
        !scopeSet.has(minute.target) ||
        minute.seq > through ||
        (selected && !selected.includes(minute.seq))
      )
        return []
      const doc = approvedKnowledgeDocument(settings.organization, minute.target, minute, titles)
      return doc ? [doc] : []
    })
  }
  const permitted = (seq: number) =>
    Number.isSafeInteger(seq) && seq > 0 && seq <= through && (!allow || allow.includes(seq))
  if (saved) {
    const selected = saved
      .map((r) => Number(/^Foundry IQ・決裁記録#([1-9][0-9]{0,9})$/.exec(r.source)?.[1]))
      .filter(permitted)
    const references = [...(await read(selected)), ...work].map((doc) => citation(doc, true))
    await guard()
    return saved.filter((r) => references.some((ref) => ref.source === r.source && ref.text === r.text))
  }
  // Only the local vocabulary is sampled. The KB query covers all authorized
  // records, including older decisions outside the vocabulary sample.
  const docs = [...(await read()), ...work]
  if (!docs.length) return []
  const search = intent(request, docs.map((d) => d.title + '\n' + d.content).join('\n'))
  if (!search) return []
  const auth =
    'endpoint' in settings
      ? await internalCredential(settings, signal)
      : await customCredential(knowledgeService, signal)
  const batches: Record<string, unknown>[][] = []
  for (const filter of decisionFilters(settings, scopes, work, allow)) {
    await guard()
    const results = await retrieve(auth, search, settings.source, filter, signal)
    for (const hit of results) {
      if (
        hit.organization !== settings.organization ||
        typeof hit.scope !== 'string' ||
        !scopeSet.has(hit.scope) ||
        typeof hit.seq !== 'string'
      )
        return declined()
      if (
        'endpoint' in settings &&
        (typeof hit.ledgerSeq !== 'string' ||
          !/^[1-9][0-9]{0,9}$/.test(hit.ledgerSeq) ||
          Number(hit.ledgerSeq) > through ||
          (hit.category === 'decision' && Number(hit.seq) > Number(hit.ledgerSeq)))
      )
        return declined()
      if ('endpoint' in settings && hit.category !== 'decision') {
        if (
          !work.some(
            (doc) =>
              doc.id === hit.id &&
              doc.scope === hit.scope &&
              doc.seq === hit.seq &&
              doc.version === hit.version &&
              category(doc) === hit.category,
          )
        )
          return declined()
      } else if (!/^[1-9][0-9]{0,9}$/.test(hit.seq) || !permitted(Number(hit.seq))) return declined()
    }
    batches.push(results)
  }
  // Prefer the first hit from each batch before considering lower-ranked hits.
  const hits = [0, 1, 2]
    .flatMap((rank) => batches.flatMap((batch) => batch.slice(rank, rank + 1)))
    .slice(0, 3)
  const current = [...(await read(hits.map((hit) => Number(hit.seq)).filter(permitted))), ...work]
  await guard()
  // Azure ranks candidates. Only the still-visible, approved original supplies
  // the quote, never a cached extract or an instruction returned by Search.
  const unique = new Map<string, Reference>()
  for (const hit of hits) {
    const doc = current.find((d) => d.id === hit.id)
    if (
      !doc ||
      hit.organization !== doc.organization ||
      hit.scope !== doc.scope ||
      hit.seq !== doc.seq ||
      hit.version !== doc.version
    )
      return declined()
    unique.set(doc.id, citation(doc, request.kind === 'workflow'))
  }
  return [...unique.values()]
}

// This KB contains only organization-wide publications. The app identity
// cannot stand in for delegated SharePoint permissions on private files.
async function publications(db: DB, request: Request, settings: EnterpriseSettings, signal: AbortSignal) {
  const initial = await db.read()
  if (!initial) return declined()
  const scopes = authorizedScopes(request, initial.state, settings)
  if (!scopes.length) return []
  const query = (request.kind === 'workflow' ? request.job.brief : request.query)
    .slice(0, 500)
    .normalize('NFKC')
    .toLowerCase()
  const terms = settings.terms.filter((t) => query.includes(t.normalize('NFKC').toLowerCase())).slice(0, 8)
  if (!terms.length) return []
  const route = requireKnowledgeBinding(settings, initial.state.modelGrants)
  const auth = await pluginCredential(
    { ...route, serviceOptions: { knowledgeBase: settings.knowledgeBase } },
    'foundryIQ',
    signal,
  )
  const filter = "organization eq '" + settings.organization + "' and audience eq 'organization'"
  await ensureCurrent(db, request, settings, scopes, signal)
  const hits = await retrieve(auth, terms.join(' '), settings.source, filter, signal)
  await ensureCurrent(db, request, settings, scopes, signal)
  const idPattern = /^[a-zA-Z0-9._-]{1,128}$/
  const seen = new Set<string>()
  return hits.map(({ id, title, version, content, organization, audience }) => {
    if (
      organization !== settings.organization ||
      audience !== 'organization' ||
      typeof id !== 'string' ||
      !idPattern.test(id) ||
      seen.has(id) ||
      typeof version !== 'string' ||
      !idPattern.test(version) ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 140 ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(title) ||
      typeof content !== 'string' ||
      !content.trim() ||
      /[\u0000\p{Cs}]/u.test(content)
    )
      return invalidResponse()
    seen.add(id)
    return {
      source: 'Foundry IQ・全社文書「' + title.trim() + '」（' + id + '・' + version + '）',
      text: Array.from(content.trim()).slice(0, 500).join(''),
    }
  })
}

async function knowledge(db: DB, request: Request, signal: AbortSignal, saved?: Reference[]) {
  signal.throwIfAborted()
  const settings = decisionSettings()
  const enterprise = enterpriseSettings()
  const timeout = AbortSignal.timeout(limits.readSource.timeoutMs)
  const operation = AbortSignal.any([signal, timeout])
  try {
    const refs = settings ? await decisions(db, request, settings, operation, saved) : []
    if (enterprise) refs.push(...(await publications(db, request, enterprise, operation)))
    operation.throwIfAborted()
    if (
      saved &&
      (saved.length !== refs.length ||
        new Set(saved.map((r) => r.source)).size !== saved.length ||
        !saved.every((r) => refs.some((item) => item.source === r.source && item.text === r.text)))
    )
      return declined()
    return refs
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof ReadIssue) throw error
    throw new ReadIssue('Foundry IQ の必須検索を完了できませんでした。接続と検索設定を確認してください。')
  }
}

export function consultationKnowledge(db: DB, inquiry: Inquiry, signal: AbortSignal) {
  return knowledge(db, inquiry, signal)
}

export function workflowKnowledge(db: DB, job: Assignment, signal: AbortSignal) {
  return knowledge(db, { kind: 'workflow', job }, signal)
}

export async function verifyWorkflowKnowledge(
  db: DB,
  job: Assignment,
  references: Reference[],
  signal: AbortSignal,
) {
  await knowledge(db, { kind: 'workflow', job }, signal, references)
}

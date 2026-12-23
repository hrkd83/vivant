import { interactiveServices } from './azureServices.ts'
import { azureNames } from './azureNames.ts'
import { connectionDigest, routeHash } from './pluginBindings.ts'
import { directEndpoint } from './pluginRoute.ts'
import type { Dashboard, ModelGrant } from './schema.ts'
import { ReadIssue } from './webTransport.ts'

export const knowledgeService = interactiveServices.foundryIQ.id
type Settings = {
  mode: 'required'
  organization: string
  source: string
  binding: string
  scopes: string[]
  consultation: boolean
  workflow: boolean
}
export type KnowledgeSettings = Settings & { index: string; allow: number[] }
export type ManagedKnowledgePolicy = Pick<
  KnowledgeSettings,
  'mode' | 'scopes' | 'allow' | 'consultation' | 'workflow'
>
export type EnterpriseSettings = Settings & { knowledgeBase: string; terms: string[] }

function invalid(): never {
  throw new ReadIssue('Foundry IQ の自動検索設定と検索対象の許可を確認してください。')
}

const identifier = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const sourceName = (value: unknown) =>
  typeof value === 'string' &&
  /^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(value) &&
  !value.includes('--')

// This is a separate opt-in. An enabled interactive plugin is insufficient
// permission to send conversation or assignment information automatically.
function validated(raw?: string, managed = false) {
  if (!raw) return
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return invalid()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid()
  if (parsed.mode === 'off' && Object.keys(parsed).length === 1) return
  const { mode, organization, source, binding, scopes, consultation, workflow } = parsed
  const count = Object.keys(parsed).length
  const restricted = managed && count === 5 && !!managedDestination()
  if (
    (!restricted &&
      (count !== 9 ||
        !identifier(organization) ||
        !sourceName(source) ||
        typeof binding !== 'string' ||
        !/^[a-f0-9]{64}$/.test(binding))) ||
    mode !== 'required' ||
    !Array.isArray(scopes) ||
    !scopes.length ||
    scopes.length > 100 ||
    !scopes.every(identifier) ||
    new Set(scopes).size !== scopes.length ||
    typeof consultation !== 'boolean' ||
    typeof workflow !== 'boolean'
  )
    return invalid()
  return parsed
}

function decisionPolicy(managed: boolean) {
  const settings = validated(process.env.VIVANT_KNOWLEDGE_RETRIEVAL, managed)
  if (!settings) return
  const { index, allow } = settings
  if (
    (Object.keys(settings).length === 9 &&
      (typeof index !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,127}$/.test(index) || index.includes('--'))) ||
    !Array.isArray(allow) ||
    allow.length > 1000 ||
    !allow.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 2147483647) ||
    new Set(allow).size !== allow.length
  )
    return invalid()
  return settings
}

export function knowledgeSettings(): KnowledgeSettings | undefined {
  return decisionPolicy(false)
}

export function managedKnowledgePolicy(): ManagedKnowledgePolicy | undefined {
  const policy = decisionPolicy(true)
  if (!policy) return
  const { mode, scopes, allow, consultation, workflow } = policy
  return { mode, scopes, allow, consultation, workflow }
}

export function knowledgeRetrievalDisabled() {
  return !!process.env.VIVANT_KNOWLEDGE_RETRIEVAL && !managedKnowledgePolicy()
}

// Dedicated internal Search is provisioned with this Azure installation. Its
// destination must never be selected by a catalog entry, grant or request.
export function managedKnowledgeSettings() {
  if (knowledgeRetrievalDisabled()) return
  return managedDestination()
}

function managedDestination() {
  const endpoint = process.env.VIVANT_KNOWLEDGE_ENDPOINT
  const organization = process.env.VIVANT_KNOWLEDGE_ORGANIZATION
  if (!endpoint && !organization) return
  const host = process.env.VIVANT_HOST ?? ''
  const stem = host.split('.')[0]
  if (
    process.env.VIVANT_RUNTIME !== 'azure' ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.azurecontainerapps\.io$/.test(host) ||
    !azureNames(stem) ||
    !endpoint ||
    !organization ||
    organization !== 'iq-' + stem ||
    endpoint !== 'https://' + organization + '.search.windows.net' ||
    directEndpoint(endpoint, 'foundryIQ') !== endpoint
  )
    throw new ReadIssue('Foundry IQ の組織専用検索先と Azure 環境を確認してください。')
  return {
    endpoint,
    organization,
    index: 'vivant-decisions',
    source: 'vivant-decisions-source',
    knowledgeBase: 'vivant-decisions-kb',
  } as const
}

export function enterpriseSettings(): EnterpriseSettings | undefined {
  const settings = validated(process.env.VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL)
  if (!settings) return
  const { knowledgeBase, terms, organization, binding } = settings
  const legacy = managedKnowledgeSettings() ? undefined : knowledgeSettings()
  if (
    (legacy && (legacy.organization !== organization || legacy.binding !== binding)) ||
    !sourceName(knowledgeBase) ||
    !Array.isArray(terms) ||
    !terms.length ||
    terms.length > 100 ||
    !terms.every(
      (term) =>
        typeof term === 'string' &&
        /^[a-zA-Z0-9\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}ー・]{2,24}$/u.test(term),
    ) ||
    new Set(terms).size !== terms.length
  )
    return invalid()
  return settings
}

// Display only the scope of authorization, never the actual terms or internal IDs.
// This checks configuration, not availability of the remote service.
export function knowledgeSearchView(grants: ModelGrant[] | undefined): Dashboard['knowledgeSearch'] {
  try {
    const policies = [managedKnowledgeSettings() ? undefined : knowledgeSettings(), enterpriseSettings()]
    return policies.flatMap((policy) => {
      if (!policy) return []
      const { consultation, workflow, scopes } = policy
      let approved = false
      try {
        requireKnowledgeBinding(policy, grants)
        approved = true
      } catch (error) {
        if (!(error instanceof ReadIssue)) throw error
      }
      return [
        {
          label: 'terms' in policy ? '全社文書' : '決裁記録',
          consultation,
          workflow,
          count: scopes.length,
          approved,
        },
      ]
    })
  } catch {
    return 'invalid'
  }
}

export function requireKnowledgeBinding(
  settings: KnowledgeSettings | EnterpriseSettings,
  grants: ModelGrant[] | undefined,
) {
  const grant = grants?.find((g) => g.id === knowledgeService)
  const current = 'terms' in settings ? enterpriseSettings() : knowledgeSettings()
  if (
    JSON.stringify(settings) !== JSON.stringify(current) ||
    !grant?.enabled ||
    !grant.connection ||
    grant.binding !== settings.binding ||
    routeHash(knowledgeService, grant.connection) !== settings.binding ||
    connectionDigest(knowledgeService) !== settings.binding
  )
    throw new ReadIssue('Foundry IQ の有効な接続と自動検索の送信先許可を確認してください。')
  if (
    'terms' in settings &&
    (grant.connection.gateway ||
      grant.connection.endpoint === process.env.VIVANT_KNOWLEDGE_ENDPOINT ||
      process.env.VIVANT_RUNTIME !== 'azure' ||
      grant.connection.auth !== 'entra' ||
      grant.connection.serviceOptions?.knowledgeBase === settings.knowledgeBase)
  )
    throw new ReadIssue('Foundry IQ の全社文書専用ナレッジベースとマネージドIDを確認してください。')
  return grant.connection
}

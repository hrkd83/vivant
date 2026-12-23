import type { IncomingHttpHeaders } from 'node:http'
import type { PoolConfig } from 'pg'
import { azureNames } from './azureNames.ts'

type Env = Record<string, string | undefined>
const pgResource = 'https://ossrdbms-aad.database.windows.net'
export const foundryResource = 'https://ai.azure.com'
export const cognitiveResource = 'https://cognitiveservices.azure.com'
export const searchResource = 'https://search.azure.com'
export const graphResource = 'https://graph.microsoft.com'
export const powerPlatformResource = 'https://api.powerplatform.com'
const id = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
function setting(value: string | undefined, pattern: RegExp) {
  if (!value || !pattern.test(value)) throw Error('VIVANTのAzure設定を確認してください。')
  return value.toLowerCase()
}

// The URL and rotating header belong to Container Apps, never to the caller.
// No Azure CLI, saved passwords, or chained developer credentials in Azure.
async function identityToken(
  env: Env,
  clientId: string,
  resource: string,
  request: typeof fetch,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const endpoint = URL.parse(env.IDENTITY_ENDPOINT ?? '')
  const secret = env.IDENTITY_HEADER
  if (
    !endpoint ||
    !secret ||
    endpoint.protocol !== 'http:' ||
    endpoint.username ||
    endpoint.password ||
    !/^(localhost|127\.0\.0\.1|\[::1\]|169\.254\.\d{1,3}\.\d{1,3})$/.test(endpoint.hostname) ||
    endpoint.search ||
    endpoint.hash
  )
    throw Error('Container AppsのマネージドIDが使用できません。')
  endpoint.search = new URLSearchParams({
    resource,
    'api-version': '2019-08-01',
    client_id: clientId,
  }).toString()
  const timeout = AbortSignal.timeout(5000)
  try {
    const result = await request(endpoint, {
      headers: { 'X-IDENTITY-HEADER': secret },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    })
    if (result.ok) {
      const value = await result.json()
      const expires = value.expires_on === undefined ? undefined : Number(value.expires_on) * 1000
      if (
        typeof value.access_token === 'string' &&
        /^[!-~]{1,32768}$/.test(value.access_token) &&
        (value.client_id === undefined || value.client_id.toLowerCase() === clientId) &&
        (value.resource === undefined || value.resource === resource) &&
        (value.token_type === undefined || value.token_type.toLowerCase() === 'bearer') &&
        (expires === undefined || (Number.isSafeInteger(expires) && expires > Date.now()))
      )
        return { token: value.access_token as string, expires }
    }
  } catch {
    /* Identity service diagnostics must never include a credential. */
  }
  signal?.throwIfAborted()
  throw Error('マネージドIDの接続用トークンを取得できません。')
}

// Keep the live path fast. Cache only in process, for at most five minutes
// and never across identity changes. DB connections obtain their own token.
const tokens = new Map<string, { token: string; clientId: string; until: number }>()
export async function managedToken(resource: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  if (
    process.env.VIVANT_RUNTIME !== 'azure' ||
    ![foundryResource, cognitiveResource, searchResource, graphResource, powerPlatformResource].includes(resource)
  )
    throw Error('マネージドIDの接続先を確認してください。')
  // Only the indexing job has a second identity. Its database connections
  // and calls to other services continue to use the application identity.
  const syncIdentity = resource === searchResource ? process.env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID : undefined
  const clientId = setting(syncIdentity ?? process.env.AZURE_CLIENT_ID, id)
  const saved = tokens.get(resource)
  if (saved?.clientId === clientId && saved.until > Date.now()) return saved.token
  const { token, expires } = await identityToken(process.env, clientId, resource, fetch, signal)
  signal?.throwIfAborted()
  if (expires && expires > Date.now() + 60000)
    tokens.set(resource, { token, clientId, until: Math.min(expires - 60000, Date.now() + 300000) })
  return token
}

export function azureRuntime(env: Env = process.env, request: typeof fetch = fetch) {
  if (!env.VIVANT_RUNTIME && !env.CONTAINER_APP_NAME) return
  if (env.VIVANT_RUNTIME !== 'azure' || env.VIVANT_DATABASE_URL || env.VIVANT_DATA || env.VIVANT_AI_CONFIG)
    throw Error('Azureでは専用のDB設定が必要です。')
  const clientId = setting(env.AZURE_CLIENT_ID, id)
  const operator = setting(env.VIVANT_OPERATOR_ID, id)
  const tenant = setting(env.VIVANT_TENANT_ID, id)
  const host = setting(env.VIVANT_HOST, /^[a-z\d-]+\.[a-z\d.-]+\.azurecontainerapps\.io$/i)
  const names = azureNames(host.split('.')[0])
  if (!names || names.dbHost !== env.VIVANT_PG_HOST?.toLowerCase())
    throw Error('アプリとDBの環境が一致しません。')
  const dbHost = names.dbHost
  const database: PoolConfig = {
    host: dbHost,
    port: 5432,
    user: 'vivant_app',
    database: 'vivant',
    password: async () => (await identityToken(env, clientId, pgResource, request)).token,
    keepAlive: true,
    keepAliveInitialDelayMillis: 30000,
    ssl: { rejectUnauthorized: true },
    max: 5,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    application_name: 'vivant',
    options: '-c search_path=vivant',
  }
  // Only behind the platform's authenticated HTTPS ingress. Never trust a
  // forwarded host or a browser-supplied user ID to choose the tenant.
  function permits(headers: IncomingHttpHeaders, method?: string) {
    if (headers.host !== host || headers['x-ms-client-principal-id']?.toString().toLowerCase() !== operator)
      return false
    if (method !== 'GET' || headers.origin !== undefined) return headers.origin === 'https://' + host
    return true
  }
  return { tenant, host, database, permits }
}

import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { isAbsolute } from 'node:path'
import { cognitiveResource, foundryResource, managedToken } from './azure.ts'
import { paths, cognitive, pluginRoute, type PluginRoute, type PluginOperation } from './pluginRoute.ts'
export { pluginRoute, type PluginRoute, type PluginOperation } from './pluginRoute.ts'
type Credential = { url: string; model: string; headers: Record<string, string> }

const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const printable = (s: unknown): s is string => typeof s === 'string' && /^[!-~]{1,32768}$/.test(s)

function requestURL(endpoint: string, operation: PluginOperation) {
  // Live, Speech and Decision use different published APIs on the same resource.
  const resource = new URL(endpoint).hostname.split('.')[0]
  const service = cognitive(operation)
    ? 'cognitiveservices'
    : operation === 'voice'
      ? 'openai'
      : operation === 'decision'
        ? 'services.ai'
        : undefined
  return (service ? 'https://' + resource + '.' + service + '.azure.com' : endpoint) + paths[operation]
}

async function cliToken(resource: string, signal?: AbortSignal) {
  const homebrew = '/opt/homebrew/bin/az'
  const cli = process.platform === 'darwin' && fs.existsSync(homebrew) ? homebrew : 'az'
  return new Promise<string>((resolve, reject) => {
    childProcess.execFile(
      cli,
      [
        'account',
        'get-access-token',
        '--resource',
        resource,
        '--query',
        'accessToken',
        '--output',
        'tsv',
        '--only-show-errors',
      ],
      { timeout: 15000, maxBuffer: 65536, encoding: 'utf8', signal },
      (error, stdout) => {
        if (error || !printable(stdout.trim())) reject(Error())
        else resolve(stdout.trim())
      },
    )
  })
}

type Token = { identity: string; value: string; until: number }
const cache = new Map<string, Token>()

// Only trusted server settings can select the tenant, identity or token file.
// A configured workload identity must not fall through to a secret or the CLI.
async function containerToken(resource: string, signal?: AbortSignal) {
  const {
    AZURE_CLIENT_ID: client,
    AZURE_TENANT_ID: tenant,
    AZURE_CLIENT_SECRET: secret,
    AZURE_FEDERATED_TOKEN_FILE: file,
  } = process.env
  if (!client || !tenant || !guid.test(client) || !guid.test(tenant)) throw Error()
  const data = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: client,
    scope: resource + '/.default',
  })
  if (file) {
    if (!isAbsolute(file)) throw Error()
    const stat = await fs.promises.stat(file)
    if (!stat.isFile() || stat.size > 32768) throw Error()
    const jwt = (await fs.promises.readFile(file, { encoding: 'utf8', signal })).trim()
    if (!printable(jwt) || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(jwt)) throw Error()
    data.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    data.set('client_assertion', jwt)
  } else {
    if (!printable(secret)) throw Error()
    data.set('client_secret', secret)
  }
  signal?.throwIfAborted()
  const identity = createHash('sha256').update(tenant).update(data.toString()).digest('hex')
  const now = Date.now()
  const prior = cache.get(resource)
  if (prior?.identity === identity && prior.until > now) return prior.value
  const timeout = AbortSignal.timeout(15000)
  const res = await fetch('https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token', {
    method: 'POST',
    body: data,
    redirect: 'error',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!res.ok) {
    await res.body?.cancel()
    throw Error()
  }
  const out = await res.json()
  const ttl = Number(out.expires_in)
  if (
    !printable(out.access_token) ||
    out.token_type?.toLowerCase() !== 'bearer' ||
    !Number.isSafeInteger(ttl) ||
    ttl <= 0 ||
    out.error
  )
    throw Error()
  signal?.throwIfAborted()
  if (ttl > 60)
    cache.set(resource, { identity, value: out.access_token, until: now + Math.min(ttl - 60, 300) * 1000 })
  return out.access_token as string
}

async function entraToken(operation: PluginOperation, signal?: AbortSignal) {
  const resource =
    operation === 'text' || operation === 'image' || operation === 'embedding'
      ? foundryResource
      : cognitiveResource
  const runtime = process.env.VIVANT_RUNTIME
  try {
    if (runtime === 'azure') return await managedToken(resource, signal)
    if (
      process.env.IDENTITY_ENDPOINT ||
      process.env.CONTAINER_APP_NAME ||
      process.env.CONTAINER_APP_ENV_DNS_SUFFIX
    )
      throw Error()
    if (runtime === 'local-container') return await containerToken(resource, signal)
    if (!runtime) return await cliToken(resource, signal)
    throw Error()
  } catch {
    // Neither token provider diagnostics nor file names belong in browser errors.
    signal?.throwIfAborted()
    throw Error('Microsoft Entra ID の認証に失敗しました。サーバーのIDとアクセス権を確認してください。')
  }
}

// The caller checks the enabled model binding, then sends this server-only
// credential directly to its fixed operation URL with redirect: 'error'.
export async function pluginCredential(
  route: PluginRoute,
  operation: PluginOperation,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<Credential> {
  signal?.throwIfAborted()
  const checked = pluginRoute(route, operation)
  const url = requestURL(checked.endpoint, operation)
  const headers: Record<string, string> = {}
  if (checked.auth === 'key') {
    if (checked.keyEnv && apiKey !== undefined) throw Error('APIキーの指定方法を一つ選んでください。')
    const key = checked.keyEnv ? process.env[checked.keyEnv] : apiKey
    if (!printable(key)) throw Error('指定したAPIキーをサーバーで確認できません。')
    if (operation === 'voice') headers.Authorization = 'Bearer ' + key
    else headers[cognitive(operation) ? 'Ocp-Apim-Subscription-Key' : 'api-key'] = key
  } else {
    if (apiKey !== undefined) throw Error('Microsoft Entra ID 接続にAPIキーは指定できません。')
    headers.Authorization = 'Bearer ' + (await entraToken(operation, signal))
  }
  signal?.throwIfAborted()
  return { url, model: checked.deployment, headers }
}

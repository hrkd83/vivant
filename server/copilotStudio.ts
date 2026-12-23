import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { graphResource, managedToken, powerPlatformResource } from './azure.ts'
import { invokeStudioSdk } from './copilotStudioSdk.ts'
import { limits } from './limits.ts'

export type CopilotMode = 'delegated' | 's2s'
export type CopilotTarget = { id: string; name: string; mode: CopilotMode }
type Binding = CopilotTarget & {
  connectionUrl: string
  objectId: string
  appId: string
  harness: 'standard' | 'copilot'
  authentication: 'entra' | 'none'
}

type Dependencies = {
  credential?: typeof managedToken
  keys?: JWTVerifyGetKey
  request?: typeof fetch
  run?: typeof invokeStudioSdk
}

export class CopilotStudioError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const invokePermission = 'CopilotStudio.Copilots.Invoke'
// Microsoft public cloud only. A legacy service principal must not pass the typed Graph GET.
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const studioUrl =
  /^https:\/\/[a-z0-9]{1,63}\.[a-z0-9]{1,4}\.environment\.api\.powerplatform\.com\/copilotstudio\/[a-z0-9-]+\/authenticated\/(?:bots|agents)\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,255}\/conversations\?api-version=\d{4}-\d{2}-\d{2}(?:-preview)?$/
const fields = 'appId,authentication,connectionUrl,harness,id,mode,name,objectId'
const configuration = () => new CopilotStudioError(503, 'Copilot Studio の配備設定を確認してください。')
const denied = () =>
  new CopilotStudioError(403, 'Copilot Studio の本人確認、共有または呼び出し権限を確認してください。')

function configured(env: NodeJS.ProcessEnv) {
  const bindings = new Map<string, Binding>()
  const raw = env.VIVANT_COPILOT_STUDIO_BINDINGS
  if (!raw) return bindings
  try {
    if (Buffer.byteLength(raw) > 65536) throw configuration()
    const data: unknown = JSON.parse(raw)
    if (!Array.isArray(data) || data.length > 64) throw configuration()
    if (
      data.length &&
      (env.VIVANT_RUNTIME !== 'azure' ||
        !guid.test(env.VIVANT_TENANT_ID ?? '') ||
        !guid.test(env.VIVANT_COPILOT_STUDIO_BLUEPRINT_ID ?? '') ||
        !guid.test(env.VIVANT_POWER_PLATFORM_APP_ID ?? ''))
    )
      throw configuration()
    for (const value of data) {
      if (
        !value ||
        Object.keys(value).sort().join(',') !== fields ||
        !Object.values(value).every((s) => typeof s === 'string')
      )
        throw configuration()
      const { id, name, mode, connectionUrl, harness, authentication } = value as Binding
      const objectId = value.objectId.toLowerCase()
      const appId = value.appId.toLowerCase()
      if (
        !idPattern.test(id) ||
        bindings.has(id) ||
        !name ||
        name.trim() !== name ||
        name.length > 80 ||
        /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
        !studioUrl.test(connectionUrl) ||
        new URL(connectionUrl).href !== connectionUrl ||
        !guid.test(objectId) ||
        !guid.test(appId) ||
        !['standard', 'copilot'].includes(harness) ||
        !(
          (mode === 'delegated' &&
            authentication === 'entra' &&
            guid.test(env.VIVANT_COPILOT_STUDIO_CLIENT_ID ?? '') &&
            guid.test(env.VIVANT_OPERATOR_ID ?? '')) ||
          (mode === 's2s' &&
            harness === 'copilot' &&
            authentication === 'none' &&
            guid.test(env.AZURE_CLIENT_ID ?? ''))
        )
      )
        throw configuration()
      // Two modes may address one published agent. Do not give it conflicting identities.
      const endpoint = connectionUrl.split('?')[0]
      for (const other of bindings.values()) {
        const sameEndpoint = other.connectionUrl.split('?')[0] === endpoint
        if (
          sameEndpoint !== (objectId === other.objectId) ||
          sameEndpoint !== (appId === other.appId) ||
          (sameEndpoint && (other.mode === mode || other.harness !== harness))
        )
          throw configuration()
      }
      bindings.set(id, { id, name, mode, connectionUrl, objectId, appId, harness, authentication })
    }
  } catch {
    throw configuration()
  }
  return bindings
}

async function confirmIdentity(
  target: Binding,
  studioBlueprint: string,
  signal: AbortSignal,
  credential: typeof managedToken,
  request: typeof fetch,
) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)])
  const bearer = await credential(graphResource, deadline)
  const response = await request(
    graphResource +
      '/v1.0/servicePrincipals/' +
      target.objectId +
      '/microsoft.graph.agentIdentity?$select=id,appId,agentIdentityBlueprintId,accountEnabled',
    {
      signal: deadline,
      headers: { Authorization: 'Bearer ' + bearer },
      redirect: 'error',
      credentials: 'omit',
    },
  )
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw denied()
  }
  const entry = await response.json()
  if (
    entry?.accountEnabled !== true ||
    entry.id !== target.objectId ||
    entry.appId !== target.appId ||
    entry.agentIdentityBlueprintId !== studioBlueprint ||
    (entry['@odata.type'] !== undefined && entry['@odata.type'] !== '#microsoft.graph.agentIdentity')
  )
    throw denied()
}

export function createCopilotStudio(env: NodeJS.ProcessEnv = process.env, dependencies: Dependencies = {}) {
  const targets = configured(env)
  const platformApp = (env.VIVANT_POWER_PLATFORM_APP_ID ?? '').toLowerCase()
  const studioBlueprint = (env.VIVANT_COPILOT_STUDIO_BLUEPRINT_ID ?? '').toLowerCase()
  const tenant = env.VIVANT_TENANT_ID?.toLowerCase()
  const operatorId = env.VIVANT_OPERATOR_ID?.toLowerCase()
  const app = env.AZURE_CLIENT_ID?.toLowerCase()
  const spa = env.VIVANT_COPILOT_STUDIO_CLIENT_ID?.toLowerCase()
  const credential = dependencies.credential ?? managedToken
  const run = dependencies.run ?? invokeStudioSdk
  let provider: JWTVerifyGetKey | undefined = dependencies.keys

  async function authorize(mode: CopilotMode, signal: AbortSignal, delegated?: string) {
    if (mode === 's2s' && delegated !== undefined) throw denied()
    const token = mode === 's2s' ? await credential(powerPlatformResource, signal) : delegated
    if (!tenant || typeof token !== 'string' || !token || token.length > 32768) throw denied()
    provider ??= createRemoteJWKSet(
      new URL('https://login.microsoftonline.com/' + tenant + '/discovery/v2.0/keys'),
      { timeoutDuration: 8000 },
    )
    const { payload } = await jwtVerify(token, provider, {
      issuer: [
        'https://login.microsoftonline.com/' + tenant + '/v2.0',
        'https://sts.windows.net/' + tenant + '/',
      ],
      audience: [powerPlatformResource, powerPlatformResource + '/', platformApp],
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'tid', 'oid'],
    })
    if (
      payload.tid !== tenant ||
      typeof payload.aud !== 'string' ||
      typeof payload.oid !== 'string' ||
      !guid.test(payload.oid)
    )
      throw denied()
    if (mode === 'delegated') {
      if (
        !spa ||
        (payload.azp ?? payload.appid) !== spa ||
        payload.oid !== operatorId ||
        payload.idtyp === 'app' ||
        typeof payload.scp !== 'string' ||
        !payload.scp.split(' ').includes(invokePermission)
      )
        throw denied()
    } else if (
      !app ||
      (payload.azp ?? payload.appid) !== app ||
      payload.scp !== undefined ||
      (payload.idtyp !== undefined && payload.idtyp !== 'app') ||
      !Array.isArray(payload.roles) ||
      !payload.roles.includes(invokePermission)
    )
      throw denied()
    return token
  }

  async function invoke(
    id: string,
    mode: CopilotMode,
    text: string,
    owner: AbortSignal,
    userToken?: string,
  ) {
    const target = targets.get(id)
    if (!target || target.mode !== mode) throw denied()
    if (typeof text !== 'string' || !text.trim() || text.length > 8000 || /[\0\p{Cs}]/u.test(text))
      throw new CopilotStudioError(400, '依頼文は1～8,000文字で入力してください。')
    const signal = AbortSignal.any([owner, AbortSignal.timeout(limits.modelRequestMs)])
    let token: string
    try {
      signal.throwIfAborted()
      token = await authorize(mode, signal, userToken)
      signal.throwIfAborted()
      await confirmIdentity(target, studioBlueprint, signal, credential, dependencies.request ?? fetch)
    } catch {
      owner.throwIfAborted()
      throw denied()
    }
    try {
      signal.throwIfAborted()
      const result = await run(target.connectionUrl, token, text, signal)
      signal.throwIfAborted()
      return result
    } catch {
      owner.throwIfAborted()
      throw new CopilotStudioError(
        signal.aborted ? 504 : 502,
        'Copilot Studio の応答を確認できません。共有先と実行履歴を確認してください。自動再送はしていません。',
      )
    }
  }
  function list(): CopilotTarget[] {
    return Array.from(targets.values(), ({ id, name, mode }) => ({ id, name, mode }))
  }
  return { list, invoke }
}

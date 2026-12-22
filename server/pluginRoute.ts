import { gatewayBase, gatewayPaths, supportsGateway } from './modelGateway.ts'
import { serviceOperations } from './azureServices.ts'
import { isModelApi, modelApis } from './modelApi.ts'
import type { ModelApi, ModelRoute } from './schema.ts'

export type PluginRoute = ModelRoute
export type PluginOperation =
  'text' | 'voice' | 'decision' | 'image' | 'embedding' | keyof typeof serviceOperations

export const paths = {
  text: '/openai/v1/responses',
  image: '/openai/v1/images/generations',
  embedding: '/openai/v1/embeddings',
  voice: '/openai/v1/live/sessions',
  decision: '/providers/microsoft/v1/systemone',
  read: '/documentintelligence/documentModels/prebuilt-read:analyze?api-version=2024-11-30',
  language: '/language/:analyze-text?api-version=2024-11-01',
  tts: '/tts/cognitiveservices/v1',
  stt: '/stt/speech/recognition/conversation/cognitiveservices/v1?language=ja-JP&format=simple',
} as const

// Match the literal string *before* URL parsing so normalization cannot turn
// userinfo, ports, escaped separators or dot segments into acceptable inputs.
export const root =
  /^https:\/\/([a-z0-9][a-z0-9-]{0,61}[a-z0-9])\.(openai|services\.ai|cognitiveservices)\.azure\.com(\/openai\/v1)?\/?$/i
export const deploymentName = /^[a-z0-9][a-z0-9._-]{0,63}$/i
export const keyReference = /^VIVANT_MODEL_KEY_[A-Z0-9_]{1,64}$/
export const gatewayKeyReference = /^VIVANT_APIM_KEY_[A-Z0-9_]{1,64}$/
export const fixedGatewayDeployment = { voice: 'gpt-live-1', decision: 'decision-1.1' } as const

// Only split published paths that this transport can reconstruct exactly.
// Never take an arbitrary action URL or authentication parameter from a paste.
export function modelEndpoint(raw: string, gateway: boolean): { endpoint: string; api?: ModelApi } {
  const endpoint = raw.trim()
  for (const api of modelApis) {
    const path = gateway ? gatewayPaths[api] : paths[api]
    if (!path || !endpoint.endsWith(path)) continue
    const base = endpoint.slice(0, -path.length)
    if (!base || base.endsWith('/')) continue
    const normalized = gateway ? gatewayBase(base) : normalizedEndpoint(base, false)
    if (normalized && requestURL(base, api, gateway) === normalized + path) return { endpoint: base, api }
  }
  return { endpoint }
}
export const cognitive = (op: PluginOperation): op is keyof typeof serviceOperations =>
  Object.hasOwn(serviceOperations, op)

function normalizedEndpoint(endpoint: string, isService: boolean) {
  const parts = typeof endpoint === 'string' && root.exec(endpoint)
  if (
    !parts ||
    /^xn--/i.test(parts[1]) ||
    (parts[2].toLowerCase() === 'cognitiveservices' && (!isService || parts[3]))
  )
    return
  return 'https://' + parts[1].toLowerCase() + '.' + parts[2].toLowerCase() + '.azure.com'
}

export function validEndpoint(endpoint: string, isService: boolean) {
  return !!normalizedEndpoint(endpoint, isService)
}

export type DocumentModel = 'read' | 'layout' | 'invoice'
export function isDocumentModel(value: unknown): value is DocumentModel {
  return value === 'read' || value === 'layout' || value === 'invoice'
}
// Keep one saved service binding. Only vary the fixed model identifier.
export function documentURL(readUrl: string, model: DocumentModel): string {
  if (!isDocumentModel(model)) throw Error('文書解析モデルを確認してください。')
  if (readUrl.endsWith(paths.read) || readUrl.endsWith(gatewayPaths.read!))
    return readUrl.replace(/prebuilt-read(?=:analyze\?|$)/, 'prebuilt-' + model)
  throw Error('文書解析の接続先を確認してください。')
}

export function requestURL(raw: string, operation: PluginOperation, gateway = false) {
  if (!Object.hasOwn(paths, operation)) return
  if (gateway) {
    const base = gatewayBase(raw)
    const path = gatewayPaths[operation]
    return base && path ? base + path : undefined
  }
  const endpoint = normalizedEndpoint(raw, cognitive(operation))
  if (!endpoint) return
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

// Older APIM definitions predate the explicit route discriminator. Azure
// endpoints and gateway hosts have disjoint validation rules.
export function isGatewayRoute(route?: ModelRoute) {
  return !!route && (route.gateway === true || !!gatewayBase(route.endpoint))
}

export function pluginRoute(
  route: PluginRoute,
  operation: PluginOperation | undefined,
  gateway?: string,
  id?: string,
): PluginRoute {
  if (
    !route ||
    typeof route !== 'object' ||
    (operation !== undefined && (typeof operation !== 'string' || !Object.hasOwn(paths, operation))) ||
    (route.api !== undefined && (!isModelApi(route.api) || route.api !== operation)) ||
    Object.keys(route).some(
      (k) => !['endpoint', 'deployment', 'auth', 'keyEnv', 'gateway', 'api'].includes(k),
    )
  )
    throw Error('モデル接続の設定項目を確認してください。')
  const { endpoint, deployment, auth = 'entra', keyEnv } = route
  if (route.gateway !== undefined && route.gateway !== true) throw Error('接続経路を確認してください。')
  // A custom destination must be explicitly selected. Legacy definitions
  // without a route type could only have used the configured origin.
  const viaGateway = route.gateway === true || (!!gateway && gatewayBase(endpoint) === gateway)
  const service = operation !== undefined && cognitive(operation) ? serviceOperations[operation] : undefined
  const normalized = viaGateway ? gatewayBase(endpoint) : normalizedEndpoint(endpoint, !!service)
  if (!normalized || (viaGateway && operation && !supportsGateway(operation, id)))
    throw Error('接続経路とURLを確認してください。')
  if (viaGateway && keyEnv !== undefined && normalized !== gateway)
    throw Error('このURLではサーバー設定の購読キーを使用できません。')
  if (
    typeof deployment !== 'string' ||
    (viaGateway &&
      !route.api &&
      (operation === 'voice' || operation === 'decision') &&
      deployment !== fixedGatewayDeployment[operation]) ||
    (service ? deployment !== '' && deployment !== service.id : !deploymentName.test(deployment))
  )
    throw Error('配備名を確認してください。')
  const reference = viaGateway ? gatewayKeyReference : keyReference
  if (
    (viaGateway && auth !== 'key') ||
    (auth !== 'entra' && auth !== 'key') ||
    (keyEnv !== undefined && (auth !== 'key' || typeof keyEnv !== 'string' || !reference.test(keyEnv)))
  )
    throw Error('認証方式とAPIキーの参照先を確認してください。')
  return {
    endpoint: normalized,
    ...(viaGateway && { gateway: true as const }),
    deployment: service?.id ?? deployment,
    ...(route.api && { api: route.api }),
    auth,
    ...(keyEnv && { keyEnv }),
  }
}

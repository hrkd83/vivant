import { gatewayBase, gatewayPaths, supportsGateway } from './modelGateway.ts'
import { serviceOperations, translationCode, type InteractiveService } from './azureServices.ts'
import { isModelApi, modelApis } from './modelApi.ts'
import type { ModelApi, ModelRoute, ServiceOptions } from './schema.ts'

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
  translator: '/translator/text/v3.0/translate?api-version=3.0',
  contentUnderstanding:
    '/contentunderstanding/analyzers/prebuilt-layout:analyzeBinary?api-version=2025-11-01',
  vision: '/computervision/imageanalysis:analyze?api-version=2024-02-01&features=tags,read',
  foundryIQ: '/knowledgebases',
  contentSafety: '/contentsafety/text:analyze?api-version=2024-09-01',
  customVision: '/customvision/v3.0/Prediction',
  immersiveReader: '/immersivereader/webapp/v1.0/reader',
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

export function directEndpoint(raw: string, operation?: PluginOperation) {
  if (operation !== 'foundryIQ') return normalizedEndpoint(raw, !!operation && cognitive(operation))
  const match =
    typeof raw === 'string' &&
    /^https:\/\/([a-z0-9][a-z0-9-]{0,58}[a-z0-9])\.search\.windows\.net\/?$/i.exec(raw)
  if (match && !match[1].includes('--')) return 'https://' + match[1].toLowerCase() + '.search.windows.net'
}

export function validServiceOptions(operation?: PluginOperation, options?: ServiceOptions) {
  if (options === undefined) return operation !== 'customVision' && operation !== 'foundryIQ'
  if (!options || typeof options !== 'object' || Array.isArray(options)) return false
  const keys = Object.keys(options)
  const { region, knowledgeBase, projectId, publishedName, prediction } = options
  switch (operation) {
    case 'translator':
      return keys.length === 1 && typeof region === 'string' && /^[a-z][a-z0-9]{1,62}$/.test(region)
    case 'foundryIQ':
      return (
        keys.length === 1 &&
        typeof knowledgeBase === 'string' &&
        /^[a-z0-9](?:[a-z0-9-]{0,126}[a-z0-9])?$/.test(knowledgeBase) &&
        !knowledgeBase.includes('--')
      )
    case 'customVision':
      return (
        keys.length === 3 &&
        typeof projectId === 'string' &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(projectId) &&
        typeof publishedName === 'string' &&
        /^[a-z0-9][a-z0-9._ -]{0,127}$/i.test(publishedName) &&
        (prediction === 'detect' || prediction === 'classify')
      )
    default:
      return false
  }
}

export function requestURL(
  raw: string,
  operation: PluginOperation,
  gateway = false,
  options?: ServiceOptions,
) {
  if (!Object.hasOwn(paths, operation)) return
  if (!validServiceOptions(operation, options)) return
  if (gateway) {
    const base = gatewayBase(raw)
    const path = gatewayPaths[operation]
    return base && path ? base + path : undefined
  }
  const endpoint = directEndpoint(raw, operation)
  if (!endpoint) return
  if (operation === 'foundryIQ')
    return endpoint + paths.foundryIQ + "('" + options!.knowledgeBase + "')/retrieve?api-version=2026-10-01"
  // Live, Speech and Decision use different published APIs on the same resource.
  const resource = new URL(endpoint).hostname.split('.')[0]
  if (operation === 'customVision') {
    const { projectId, prediction, publishedName } = options!
    return (
      'https://' +
      resource +
      '.cognitiveservices.azure.com' +
      paths.customVision +
      '/' +
      projectId +
      '/' +
      prediction +
      '/iterations/' +
      encodeURIComponent(publishedName!) +
      '/image/nostore'
    )
  }
  if (operation === 'contentUnderstanding')
    return 'https://' + resource + '.services.ai.azure.com' + paths.contentUnderstanding
  const service = cognitive(operation)
    ? 'cognitiveservices'
    : operation === 'voice'
      ? 'openai'
      : operation === 'decision'
        ? 'services.ai'
        : undefined
  return (service ? 'https://' + resource + '.' + service + '.azure.com' : endpoint) + paths[operation]
}

export function contentAnalyzer(mime?: string) {
  if (mime?.startsWith('audio/')) return 'prebuilt-audioSearch'
  return mime === 'video/mp4' ? 'prebuilt-videoSearch' : 'prebuilt-layout'
}

// Use the same fixed input variants for the preview and the actual request.
export function serviceURL(url: string, operation: InteractiveService, mime?: string, to?: string) {
  if (operation === 'translator' && to && translationCode.test(to)) {
    const endpoint = new URL(url)
    endpoint.searchParams.set('to', to)
    return endpoint.href
  }
  if (operation === 'contentSafety' && mime)
    return url.replace('/contentsafety/text:analyze?', '/contentsafety/image:analyze?')
  if (operation === 'contentUnderstanding')
    return url.replace('/prebuilt-layout:', '/' + contentAnalyzer(mime) + ':')
  return url
}

// Older APIM definitions predate the explicit route discriminator. Azure
// endpoints and gateway hosts have disjoint validation rules.
export function isGatewayRoute(route?: ModelRoute) {
  return !!route && (route.gateway === true || (!route.serviceOptions && !!gatewayBase(route.endpoint)))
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
      (k) => !['endpoint', 'deployment', 'auth', 'keyEnv', 'gateway', 'api', 'serviceOptions'].includes(k),
    )
  )
    throw Error('モデル接続の設定項目を確認してください。')
  const { endpoint, deployment, auth = 'entra', keyEnv, serviceOptions } = route
  if (!validServiceOptions(operation, serviceOptions)) throw Error('サービスの設定項目を確認してください。')
  if (operation === 'customVision' && auth !== 'key') throw Error('予測キーを指定してください。')
  if (operation === 'immersiveReader' && auth !== 'entra') throw Error('専用の Entra ID が必要です。')
  if (route.gateway !== undefined && route.gateway !== true) throw Error('接続経路を確認してください。')
  // A custom destination must be explicitly selected. Legacy definitions
  // without a route type could only have used the configured origin.
  const viaGateway = route.gateway === true || (!!gateway && gatewayBase(endpoint) === gateway)
  const service = operation !== undefined && cognitive(operation) ? serviceOperations[operation] : undefined
  const normalized = viaGateway ? gatewayBase(endpoint) : directEndpoint(endpoint, operation)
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
    ...(serviceOptions && { serviceOptions }),
    ...(viaGateway && { gateway: true as const }),
    deployment: service?.id ?? deployment,
    ...(route.api && { api: route.api }),
    auth,
    ...(keyEnv && { keyEnv }),
  }
}

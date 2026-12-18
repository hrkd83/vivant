import { serviceOperations } from './azureServices.ts'
import type { ModelRoute } from './schema.ts'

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

export function pluginRoute(route: PluginRoute, operation: PluginOperation): PluginRoute {
  if (
    !route ||
    typeof route !== 'object' ||
    typeof operation !== 'string' ||
    !Object.hasOwn(paths, operation) ||
    Object.keys(route).some((k) => !['endpoint', 'deployment', 'auth', 'keyEnv'].includes(k))
  )
    throw Error('モデル接続の設定項目を確認してください。')
  const { endpoint, deployment, auth = 'entra', keyEnv } = route
  const normalized = normalizedEndpoint(endpoint, cognitive(operation))
  if (!normalized) throw Error('公開AzureのリソースURLを指定してください。')
  if (
    typeof deployment !== 'string' ||
    (cognitive(operation)
      ? deployment !== '' && deployment !== serviceOperations[operation].id
      : !deploymentName.test(deployment))
  )
    throw Error('配備名を確認してください。')
  if (
    (auth !== 'entra' && auth !== 'key') ||
    (keyEnv !== undefined && (auth !== 'key' || typeof keyEnv !== 'string' || !keyReference.test(keyEnv)))
  )
    throw Error('認証方式とAPIキーの参照先を確認してください。')
  return {
    endpoint: normalized,
    deployment: cognitive(operation) ? serviceOperations[operation].id : deployment,
    auth,
    ...(keyEnv && { keyEnv }),
  }
}

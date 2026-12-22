import type { PluginOperation } from './pluginRoute.ts'

// A company may expose its gateway under a path prefix. Never take a
// credential, query string, port or an operation override from this field.
export function gatewayBase(raw: string) {
  if (typeof raw !== 'string' || raw.length > 1024 || /\s/.test(raw)) return
  const match = /^(?:https:\/\/)?([a-z0-9.-]{1,253})((?:\/[a-z0-9_.~-]+)*)\/?$/i.exec(raw)
  if (!match) return
  const host = match[1].toLowerCase()
  if (
    !/\.[a-z]{2,63}$/.test(host) ||
    match[2].split('/').some((part) => part === '.' || part === '..') ||
    /\.(?:local|localhost|internal|home\.arpa|openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/.test(
      host,
    ) ||
    host.split('.').some((label) => !/^(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return
  return 'https://' + host + match[2]
}

// This is the optional default and the only destination for server secrets.
export function gatewayOrigin(env: NodeJS.ProcessEnv = process.env) {
  const raw = env.VIVANT_MODEL_GATEWAY_ORIGIN
  if (!raw || !/^https:\/\/[a-z0-9.-]+\/?$/i.test(raw)) return
  return gatewayBase(raw)
}

export const gatewayPaths: Readonly<Partial<Record<PluginOperation, string>>> = {
  text: '/models/openai/v1/responses',
  image: '/models/openai-images/v1/generations',
  embedding: '/models/openai-embeddings/v1/embeddings',
  decision: '/models/microsoft-decision/v1/systemone',
  voice: '/models/openai-live/v1/sessions',
  tts: '/models/azure-speech/v1/synthesize',
  stt: '/models/azure-speech/v1/recognize',
  read: '/tools/documents/v1/analyze?model=prebuilt-read',
}

export function supportsGateway(operation?: PluginOperation, _id?: string) {
  return !!operation && Object.hasOwn(gatewayPaths, operation)
}

export function gatewayFor(operation?: PluginOperation, id?: string) {
  return supportsGateway(operation, id) ? gatewayOrigin() : undefined
}

import type { AzureService, ModelGrant, ModelPlugin } from './schema.ts'

// Transport capabilities, never a source of candidates or consent. The
// available services and their lifecycle come from the dated Microsoft feed.
// The two Speech operations keep separate grants and billing identities.
export const serviceOperations = {
  tts: { service: 'speech', id: 'speech:tts', label: ' TTS', purpose: '音声合成' },
  stt: { service: 'speech', id: 'speech:stt', label: ' STT', purpose: '音声認識' },
  read: {
    service: 'document-intelligence',
    id: 'azure:document-read',
    label: '',
    purpose: '文書解析・Read（文字認識・OCR）、Layout（表と段組み）、Invoice（請求書）',
  },
  language: {
    service: 'language',
    id: 'azure:language',
    label: '',
    purpose: '文書解析・長い企業資料から重要な語句を抽出',
  },
} as const

// One Document Intelligence grant owns all three models and a single credential.
// Older grants covered the same three operations without listing them.
export const documentModels = Object.freeze(['read', 'layout', 'invoice'] as const)
export function documentBundle(id: string) {
  return id === serviceOperations.read.id ? { documentModels: [...documentModels] } : {}
}
export function validDocumentBundle({ id, documentModels: saved }: ModelGrant) {
  return (
    saved === undefined ||
    (id === serviceOperations.read.id &&
      Array.isArray(saved) &&
      saved.length === documentModels.length &&
      documentModels.every((model, index) => model === saved[index]))
  )
}

type Operation = keyof typeof serviceOperations
const operations = Object.keys(serviceOperations) as Operation[]
export function serviceOperation(id: string) {
  return operations.find((op) => serviceOperations[op].id === id)
}
export function serviceKey(id: string) {
  const op = serviceOperation(id)
  return op && serviceOperations[op].service
}

type Entry = Pick<ModelPlugin, 'id' | 'name' | 'kind' | 'purpose' | 'service'> & {
  state: AzureService['state']
}
export function serviceEntries(services: AzureService[] = []) {
  const entries = new Map<string, Entry>()
  for (const { id: service, name, state } of services) {
    const supported = operations.map((op) => serviceOperations[op]).filter((c) => c.service === service)
    if (!supported.length) {
      // Keep unimplemented service IDs out of the adapter namespace.
      const id = 'azure:catalog:' + service
      entries.set(id, {
        id,
        service,
        state,
        name: 'Azure ' + name,
        kind: 'other',
        purpose: 'Azure AI サービス（公式一覧）',
      })
    }
    for (const { id, label, purpose } of supported) {
      entries.set(id, {
        id,
        service,
        state,
        name: 'Azure ' + name + label,
        kind: service === 'speech' ? 'speech' : 'other',
        purpose,
      })
    }
  }
  return entries
}

// Keep saved connections manageable before the first services refresh and
// after a delisting. A saved ID never creates other candidates.
export function savedService(id: string) {
  const op = serviceOperation(id)
  if (!op) return
  const { service, label, purpose } = serviceOperations[op]
  const title = service
    .split('-')
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join(' ')
  return {
    id,
    service,
    name: 'Azure ' + title + label,
    kind: service === 'speech' ? ('speech' as const) : ('other' as const),
    purpose,
  }
}

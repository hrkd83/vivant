import type { ModelApi } from './schema.ts'

export const modelApis = ['text', 'image', 'embedding', 'voice', 'decision'] as const

export function isModelApi(value: unknown): value is ModelApi {
  return modelApis.some((api) => api === value)
}

// A provider ID is only a label. It is never interpolated into a request URL.
// Keep the service and internal namespaces separate from user-supplied IDs.
export function validModelId(id: string) {
  return (
    typeof id === 'string' &&
    /^[a-z0-9][a-z0-9._+() /:-]{0,159}$/i.test(id) &&
    id.trim() === id &&
    !/^(?:azure:|speech:|vivant-|constructor$|prototype$|toString$|valueOf$)|\/\/|(?:^|\/)\.\.?(?:\/|$)/i.test(
      id,
    ) &&
    !id.endsWith('/')
  )
}

// Recognise the API contract first. Family names are editable suggestions,
// never evidence of an available deployment or permission to invoke one.
export function inferModelApi(id: string, interfaces?: string[]): ModelApi | undefined {
  const possible = new Set<ModelApi>()
  for (const name of interfaces ?? []) {
    const label = name.trim().toLowerCase()
    if (/^(?:openai )?responses(?: api)?$|\/responses\/?$/.test(label)) possible.add('text')
    if (/^images?(?: api| generation)?$|\/images\/generations\/?$/.test(label)) possible.add('image')
    if (/^embeddings?(?: api)?$|\/embeddings\/?$/.test(label)) possible.add('embedding')
    if (/^live(?: webrtc| api)?$|\/live\/sessions\/?$/.test(label)) possible.add('voice')
    if (/^decision(?: api)?$|\/systemone\/?$/.test(label)) possible.add('decision')
  }
  if (possible.size || interfaces?.length) return possible.size === 1 ? [...possible][0] : undefined
  const family = id.toLowerCase().replace(/[-_ ]+/g, '-')
  if (/^(?:gpt-?image|dall-e)(?:-|\d|$)/.test(family)) return 'image'
  if (/^text-embedding(?:-|$)/.test(family)) return 'embedding'
  if (/^gpt-?live-?\d+(?:\.\d+)?$/.test(family)) return 'voice'
  if (/^microsoft-?decision-?\d+(?:\.\d+)?$/.test(family)) return 'decision'
  if (
    /^gpt-?\d+(?:\.\d+)?(?:-[a-z0-9.]+)*$/.test(family) &&
    !/-(?:audio|image|realtime|transcribe|tts|live|embedding)/.test(family)
  )
    return 'text'
}

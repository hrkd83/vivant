import { definitions, versionedModel } from './modelCatalog.ts'
import { inferModelApi, validModelId } from './modelApi.ts'
import type { ExecutionChoice, ModelApi } from './schema.ts'

// This module is also used by the browser to render past plans. On the
// server resolve an explicit connection's API without exposing credentials.
let apiOf: (id: string) => ModelApi | undefined = () => undefined
export function bindModelApi(resolve: typeof apiOf) {
  apiOf = resolve
}

// Resolve the selected ID's protocol. Never substitute today's default
// decision role for a planner named in an already approved workflow.
export function nativeDecision(id: string) {
  if (typeof id !== 'string') return false
  const api = apiOf(id)
  if (api) return api === 'decision'
  const spec = versionedModel(id)
  return spec?.kind === 'decision' && spec.id === id
}
export function modelName(id: string) {
  return definitions.find((d) => d.id === id)?.name ?? versionedModel(id)?.name ?? id
}
export function routerId(name: string) {
  if (typeof name !== 'string') return
  const id = definitions.find((d) => d.kind === 'text' && (d.name === name || d.id === name))?.id
  if (id) return id
  const canonical = name.replace(/^Microsoft Decision-/, 'microsoft-decision-')
  if (canonical && nativeDecision(canonical)) return canonical
  // Unlisted connections keep their original ID as their display name.
  // Parsing historical labels does not grant permission to use them.
  if (validModelId(name)) return name
}
export function classifierId(choice: ExecutionChoice, router?: string) {
  return choice.evaluation?.winner ?? (router && routerId(router))
}
export function classifierName(choice: ExecutionChoice, router?: string) {
  const id = classifierId(choice, router)
  return id ? modelName(id) : '未選定'
}
export function textClassifier(model: string): ExecutionChoice | undefined {
  if (typeof model !== 'string') return
  const api = apiOf(model) ?? inferModelApi(model)
  if (api === 'text') return { model, name: modelName(model), effort: 'low', reason: '専用の分類器' }
}

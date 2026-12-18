import { definitions, versionedModel } from './modelCatalog.ts'
import type { ExecutionChoice } from './schema.ts'

// Existing plans store the planner's display name. Resolve it against known
// protocols, never against today's active route (which can change independently).
export function nativeDecision(id: string) {
  if (typeof id !== 'string') return false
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
}
export function classifierId(choice: ExecutionChoice, router?: string) {
  return choice.evaluation?.winner ?? (router && routerId(router))
}
export function classifierName(choice: ExecutionChoice, router?: string) {
  const id = classifierId(choice, router)
  return id ? modelName(id) : '未選定'
}
export function textClassifier(model: string): ExecutionChoice | undefined {
  const spec = definitions.find((d) => d.kind === 'text' && d.id === model)
  if (spec) return { model, name: spec.name, effort: 'low', reason: '専用の分類器' }
}

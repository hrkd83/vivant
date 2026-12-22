import {
  advisorModels,
  advisorName,
  decisionEndpoint,
  modelCatalog,
  modelPlugins,
  legacyGrants,
  voiceConfigured,
  voiceNameForDisplay,
} from './ai-config.ts'
import { registeredModel } from './modelRegistry.ts'
import { modelKey } from './foundryCatalog.ts'
import type { Endpoint } from './gateway.ts'
import { officialTools } from './webTools.ts'

// This allowlist is only for presentation keys, never for routing or credentials.

export function knownConnection(target: string, available: Endpoint[], grants: { id: string }[] = []) {
  if (typeof target !== 'string') return false
  if (officialTools.some(({ id }) => target === 'official:' + id)) return true
  if (target.startsWith('endpoint:')) return available.some((ep) => target === 'endpoint:' + ep.id)
  if (!target.startsWith('model:')) return false
  const key = target.slice('model:'.length)
  if (!key) return false
  if (registeredModel(key) && modelKey(key) === key) return true
  const matches = (name: string) => modelKey(name) === key
  if (grants.some((grant) => matches(grant.id))) return true
  if (available.some((ep) => ep.protocol === 'LLM' && matches(ep.name))) return true
  if (modelCatalog().some((m) => matches(m.id) || matches(m.name))) return true
  if (advisorModels().some((model) => matches(advisorName(model)))) return true
  const decision = decisionEndpoint()
  if (decision && matches(decision.name)) return true
  if (voiceConfigured() && matches(voiceNameForDisplay() ?? '音声モデル')) return true
  return modelPlugins(legacyGrants()).some((p) => p.service && (matches(p.id) || matches(p.name)))
}

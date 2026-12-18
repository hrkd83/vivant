import { createHash } from 'node:crypto'
import { pluginCredential, pluginRoute, type PluginOperation } from './pluginAuth.ts'
import { definitions, versionedModel } from './modelCatalog.ts'
import { serviceOperation } from './azureServices.ts'
import { registeredModel, individualBindings, serviceRetired } from './modelRegistry.ts'
import type { ModelGrant, ModelRoute } from './schema.ts'
import type { PluginVault } from './pluginSecrets.ts'

export const textId = 'gpt-6-luna',
  liveId = 'gpt-live-1',
  decisionId = 'microsoft-decision-1.1'
export function pluginOperation(id: string): PluginOperation | undefined {
  const versioned = versionedModel(id)
  if (versioned?.id === id) return versioned.kind
  return serviceOperation(id) ?? definitions.find((d) => d.id === id)?.kind
}
export function routeHash(id: string, c: ModelRoute) {
  return createHash('sha256')
    .update(JSON.stringify([id, c.endpoint, c.deployment, c.auth, c.keyEnv ?? null]))
    .digest('hex')
}
export function validCustomVersion(id: string) {
  // A deployment in a different resource must not inherit the version of a
  // similarly named deployment in the administrator's Foundry inventory.
  if (serviceRetired(id)) return false
  const entry = registeredModel(id)
  if (new Set(entry?.retirements?.map((x) => x.date)).size > 1) return true
  const until = entry?.retirement
  return !until || Date.parse(until) > Date.now()
}

let vault: PluginVault | undefined
let keyRow: ((id: string) => Promise<string | undefined>) | undefined
export function registerKeyStore(
  store: PluginVault | undefined,
  read?: (id: string) => Promise<string | undefined>,
) {
  vault = store
  keyRow = read
}
export const directKeys = () => !!vault && !!keyRow
export function protectKey(grant: ModelGrant, value: string) {
  if (
    !grant.connection ||
    grant.connection.auth !== 'key' ||
    grant.connection.keyEnv ||
    !vault ||
    !keyRow ||
    typeof value !== 'string' ||
    !/^[!-~]{16,512}$/.test(value)
  )
    return
  return vault.seal(value, routeHash(grant.id, grant.connection))
}

let active = new Map<string, ModelRoute>()
export function setBindings(grants: ModelGrant[]) {
  const previous = active
  active = new Map()
  for (const { id, connection, enabled, binding } of grants) {
    if (!connection || !enabled || binding !== routeHash(id, connection)) continue
    const op = pluginOperation(id)
    if (!op) continue
    const verified = pluginRoute(connection, op)
    if (routeHash(id, verified) === binding) active.set(id, verified)
  }
  individualBindings(active.keys())
  return () => {
    active = previous
    individualBindings(active.keys())
  }
}
export const customRoute = (id: string) => (validCustomVersion(id) ? active.get(id) : undefined)
export const connectionDigest = (id: string) => {
  const route = customRoute(id)
  return route ? routeHash(id, route) : undefined
}
export const customIds = () => new Set([...active.keys()].filter((id) => customRoute(id)))
// Keep the billing identifier separate from the operator-defined deployment
// alias. No custom header is sent to providers.
const meters = new WeakMap<object, string>()
export function billingModel(headers: object | string | undefined, fallback: string) {
  return (typeof headers === 'object' && headers && meters.get(headers)) || fallback
}
export async function customCredential(id: string, signal?: AbortSignal) {
  const c = customRoute(id),
    op = pluginOperation(id)
  const denied = () => new Error('接続の利用許可と認証設定を確認してください。')
  if (!c || !op) throw denied()
  let key: string | undefined
  if (c.auth === 'key' && !c.keyEnv) {
    const token = await keyRow?.(id)
    if (!token || !vault) throw denied()
    key = vault.open(token, routeHash(id, c))
  }
  const result = await pluginCredential(c, op, signal, key)
  if (connectionDigest(id) !== routeHash(id, c)) throw denied()
  meters.set(result.headers, id)
  return result
}

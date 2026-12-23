import { createHash } from 'node:crypto'
import { pluginCredential, pluginRoute, type PluginOperation } from './pluginAuth.ts'
import { inferModelApi, isModelApi } from './modelApi.ts'
import { serviceOperation, validDocumentBundle } from './azureServices.ts'
import { registeredModel, individualBindings, serviceRetired } from './modelRegistry.ts'
import type { ModelGrant, ModelRoute } from './schema.ts'
import type { PluginVault } from './pluginSecrets.ts'

export const textId = 'gpt-6-luna',
  liveId = 'gpt-live-1',
  decisionId = 'microsoft-decision-1.1'
export function pluginOperation(id: string, connection = active.get(id)): PluginOperation | undefined {
  const service = serviceOperation(id)
  if (service) return service
  if (connection?.api !== undefined) return isModelApi(connection.api) ? connection.api : undefined
  // Saved routes predating the API field keep their original transport even
  // if a later catalog refresh changes the advertised capabilities.
  return inferModelApi(id, connection ? undefined : registeredModel(id)?.interfaces)
}
export function routeHash(id: string, c: ModelRoute) {
  // JSONB can reorder fields. Bind the exact destination using a stable tuple,
  // keeping existing bindings and encrypted keys valid for routes without options.
  const options = c.serviceOptions
  const extra = options
    ? [options.region, options.knowledgeBase, options.projectId, options.publishedName, options.prediction]
    : []
  return createHash('sha256')
    .update(
      JSON.stringify([
        id,
        c.endpoint,
        c.deployment,
        c.auth,
        c.keyEnv ?? null,
        ...(c.api ? [c.api] : []),
        ...extra,
      ]),
    )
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
// The server may have removed or changed its gateway after registration.
// Keep affected grants editable without accepting a different destination.
export function verifiedConnection(id: string, connection: ModelRoute) {
  const op = pluginOperation(id, connection)
  if (!op) return
  try {
    const checked = pluginRoute(connection, op, id)
    if (routeHash(id, checked) === routeHash(id, connection)) return checked
  } catch {
    return
  }
}
export function setBindings(grants: ModelGrant[]) {
  const previous = active
  active = new Map()
  for (const grant of grants) {
    const { id, connection, enabled, binding } = grant
    if (!connection || !enabled || !validDocumentBundle(grant) || binding !== routeHash(id, connection))
      continue
    const verified = verifiedConnection(id, connection)
    if (verified) active.set(id, verified)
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
// A saved connection can be checked before it is enabled. Only read a
// key sealed for that exact saved definition, never for an edited draft.
export async function savedCredential(id: string, connection: ModelRoute, signal?: AbortSignal) {
  const op = pluginOperation(id, connection)
  const c = verifiedConnection(id, connection)
  if (!c || !op) throw Error('接続を再確認してください。')
  let key: string | undefined
  if (c.auth === 'key' && !c.keyEnv) {
    const token = await keyRow?.(id)
    if (!token || !vault) throw Error('保存したキーを確認できません。')
    key = vault.open(token, routeHash(id, c))
  }
  return pluginCredential(c, op, signal, key)
}
export async function customCredential(id: string, signal?: AbortSignal) {
  const c = customRoute(id),
    op = pluginOperation(id)
  const denied = () => new Error('接続の利用許可と認証設定を確認してください。')
  if (!c || !op) throw denied()
  const result = await savedCredential(id, c, signal)
  if (connectionDigest(id) !== routeHash(id, c)) throw denied()
  meters.set(result.headers, id)
  return result
}

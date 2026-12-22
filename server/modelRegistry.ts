import { serviceKey, serviceEntries } from './azureServices.ts'
import { modelKey } from './foundryCatalog.ts'
import { classifierId, nativeDecision, routerId } from './decisionModels.ts'
import type { OfficialCatalog, OfficialRate, ModelAvailability, ExecutionPlan } from './schema.ts'

export type Deployment = { name: string; id: string; version: string; sku: string; state: string }
let inventory: { items: Deployment[]; at: string } | undefined
export function acceptInventory(items: Deployment[] | undefined) {
  if (items === undefined) {
    inventory = undefined
    return
  }
  if (
    !Array.isArray(items) ||
    items.some(
      (d) =>
        !d ||
        ![d.id, d.name, d.version, d.sku, d.state].every((v) => typeof v === 'string' && v.length < 180),
    )
  )
    throw Error('配備一覧に不正な形式があります。')
  inventory = { items, at: new Date().toISOString() }
}
type Entry = OfficialCatalog['models'][number]
const emptyCatalog: OfficialCatalog = { models: [], source: '', asOf: '', region: 'global' }
// Individual connections can point to a different account with the same deployment
// name. Only the shared profile can use its own inventory as evidence.
let independent = new Set<string>()
export function individualBindings(ids: Iterable<string>) {
  independent = new Set(ids)
}
let current = emptyCatalog
let index = new Map<string, Entry>()
let rates: OfficialRate[] = []
let rateDate = ''
export const registeredModel = (id: string) => index.get(modelKey(id))
export const currentRates = () => rates
export const pricedAt = () => rateDate
export const currentCatalog = () => current

export function mergeCatalog(prior: OfficialCatalog, update: OfficialCatalog): OfficialCatalog {
  const map = new Map<string, Entry>()
  // A listing is a snapshot. Never report stale regions or deployment types
  // when a model vanishes from the next edition of the availability table.
  for (const { globalStandard, offerings, interfaces, deployed, ...m } of prior.models)
    map.set(modelKey(m.id), { ...m, regions: [] })
  for (const m of update.models) {
    const key = modelKey(m.id)
    const old = map.get(key)
    const versions = new Map((old?.retirements ?? []).map((x) => [x.version, x]))
    for (const x of m.retirements ?? []) versions.set(x.version, x)
    // Keep retirement history even after removal from current listings.
    const row = { ...old, ...m, ...(versions.size ? { retirements: [...versions.values()] } : {}) }
    if (!m.version && m.offerings?.length) {
      delete row.version
      if (!m.retirement) delete row.retirement
    } else if (m.version && old?.version !== m.version && !m.retirement) delete row.retirement
    delete row.deployed
    map.set(key, row)
  }
  return { ...update, models: [...map.values()] }
}
export function publishCatalog(data: OfficialCatalog) {
  current = mergeCatalog(emptyCatalog, data)
  index = new Map(current.models.map((m) => [modelKey(m.id), m]))
}
export function publishRates(rows: OfficialRate[], asOf: string) {
  rates = rows
  rateDate = asOf.slice(0, 10)
}
export function meterRate(model: string, kind: OfficialRate['kind'], time = Date.now(), source = rates) {
  const records = source.filter(
    (r) =>
      r.model === model && r.kind === kind && Date.parse(r.effective) <= time && r.perMillion !== undefined,
  )
  const latest = records.sort((a, b) => Date.parse(b.effective) - Date.parse(a.effective))[0]
  return latest?.perMillion
}
const day = 86400000
function deployment(id: string, name?: string) {
  return inventory?.items.find((d) => modelKey(d.id) === modelKey(id) && (!name || d.name === name))
}
// Asset prices currently cover Global Standard only. The shared profile's
// SKU cannot identify a deployment on an individually configured account.
export function globalAssetRates(id: string) {
  const entry = registeredModel(id)
  if (entry?.globalStandard === false || (entry?.offerings?.length && !entry.globalStandard)) return false
  const sku = independent.has(id) ? undefined : deployment(id, id)?.sku
  return !sku || sku.toLowerCase() === 'globalstandard'
}
export function retirement(id: string, name?: string) {
  const entry = registeredModel(id)
  if (!entry) return
  const version = !name && independent.has(id) ? undefined : deployment(id, name)?.version
  const date = version ? entry.retirements?.find((x) => x.version === version)?.date : undefined
  if (date) return date
  if (version && entry.version && entry.version !== version) return
  if (!version && new Set(entry.retirements?.map((x) => x.date)).size > 1) return
  return entry.retirement
}
export function serviceRetired(id: string) {
  const key = serviceKey(id)
  return !!key && current.services?.some((s) => s.id === key && s.state === 'retired') === true
}
export function availableForUse(id: string, name?: string, now = Date.now()): boolean {
  if (serviceRetired(id)) return false
  if (inventory && !serviceKey(id)) {
    const deployed = deployment(id, name)
    if (!deployed || deployed.state !== 'Succeeded') return false
  }
  const date = retirement(id, name)
  return !date || Date.parse(date) > now
}
// Only new selections are affected during the migration window.
export function forNewPlan(id: string, now = Date.now()) {
  const key = serviceKey(id)
  if (key && current.services && !current.services.some((s) => s.id === key && s.state === 'available'))
    return false
  const date = retirement(id)
  return !date || Date.parse(date) > now + 30 * day
}
export function planModels(plan?: ExecutionPlan, defaultModel?: string) {
  const models = new Set<string>()
  // A plan supersedes the installation default for the entire assignment,
  // including both quality checks. Never count that old default again.
  if (!plan && defaultModel) models.add(defaultModel)
  const planner = plan && routerId(plan.router)
  if (planner) models.add(planner)
  for (const c of [...(plan?.steps ?? []), ...Object.values(plan?.quality ?? {})]) {
    models.add(c.model)
    for (const t of c.tools ?? []) models.add(t.model)
    const classifier = c.decision && classifierId(c, plan?.router)
    if (classifier) models.add(classifier)
  }
  return [...models]
}
export function migrationNotices(plan?: ExecutionPlan, defaultModel?: string) {
  return planModels(plan, defaultModel)
    .filter((id) => !forNewPlan(id))
    .map((id) => ({ model: id, retirement: retirement(id) }))
}
export function environmentView(configured: Map<string, string>) {
  const names = new Map<string, string>()
  for (const name of [
    ...configured.keys(),
    ...current.models.map((m) => m.id),
    ...serviceEntries(current.services).keys(),
  ])
    if (!names.has(modelKey(name))) names.set(modelKey(name), name)
  const availability: ModelAvailability[] = []
  for (const model of names.values()) {
    const target = configured.get(model)
    const custom = independent.has(model)
    const date = retirement(model, custom ? undefined : target)
    const active =
      !!target && (custom ? !date || Date.parse(date) > Date.now() : availableForUse(model, target))
    const service = serviceKey(model)
    const ready = !custom && deployment(model, target)
    const expired = date && Date.parse(date) <= Date.now()
    const reason = serviceRetired(model)
      ? '廃止済み'
      : expired
        ? '廃止済み ' + date
        : !target
          ? deployment(model)
            ? '配備あり・利用未許可'
            : '接続未設定'
          : !active
            ? '対象配備を確認できません'
            : service
              ? 'サービス接続設定済み'
              : (ready ? '配備・利用許可を確認' : '接続設定済み・配備の照合なし') +
                (date ? ' ／ 廃止予定 ' + date : '')
    availability.push({
      model,
      available: active,
      reason,
      ...(inventory && !service && !custom && { checkedAt: inventory.at }),
    })
  }
  return { availability, officialCatalog: current, rates }
}
// Small isolated probes use the short-context meters from the last official refresh.
// Unknown rates/usage never count as zero-cost inference.
export function charge(model: string, raw: unknown, source = rates, at = Date.now()): number | undefined {
  const u = raw as {
    input_tokens: number
    output_tokens: number
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  }
  if (!u || !Number.isSafeInteger(u.input_tokens) || u.input_tokens <= 0) return
  const price = (kind: OfficialRate['kind']) => meterRate(model, kind, at, source)
  const input = price('input')
  if (input === undefined) return
  if (nativeDecision(model)) return (u.input_tokens * input) / 1e6
  const output = price('output'),
    cr = price('cacheRead'),
    cw = price('cacheWrite')
  const read = u.input_tokens_details?.cached_tokens ?? 0,
    write = u.input_tokens_details?.cache_write_tokens ?? 0
  if (
    ![read, write, u.output_tokens].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    read + write > u.input_tokens
  )
    return
  if (output === undefined || (read && cr === undefined) || (write && cw === undefined)) return
  return (
    ((u.input_tokens - read - write) * input +
      read * (cr ?? 0) +
      write * (cw ?? 0) +
      u.output_tokens * output) /
    1e6
  )
}

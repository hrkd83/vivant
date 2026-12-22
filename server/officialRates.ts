import { identifyFoundryRate, pricedTextModels } from './foundryRates.ts'
import { meterKey } from './foundryCatalog.ts'
import { candidate, matchPrices, type Candidate, type MatchOptions } from './priceMatching.ts'
import { identifyServiceRate, serviceProducts } from './serviceRates.ts'
import type { OfficialCatalog, OfficialRate } from './schema.ts'

// https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices
// Azure limits the complexity of the OData filter. Request products only and
// check individual SKUs, meters and tiers locally. Some regional meters are non-primary.
const endpoint = new URL('https://prices.azure.com/api/retail/prices')
const products = ['Microsoft Decision Models', 'Azure OpenAI', 'Azure OpenAI Media', ...serviceProducts]
const filter =
  "(armRegionName eq 'eastus2' or armRegionName eq 'global' or armRegionName eq 'Global') and priceType eq 'Consumption' and (" +
  "contains(productName, 'Azure OpenAI GPT') or " +
  products.map((name) => "productName eq '" + name + "'").join(' or ') +
  ')'
const currency = "'JPY'"

function parseRate(
  row: Record<string, unknown>,
  now: number,
  textModels: Set<string>,
  pending: Map<string, Candidate>,
): OfficialRate | undefined {
  const {
    armRegionName,
    meterId,
    meterName: meter,
    unitOfMeasure: unit,
    retailPrice: yen,
    effectiveStartDate: effective,
  } = row
  const region = armRegionName === 'Global' ? 'global' : armRegionName
  if (
    row.currencyCode !== 'JPY' ||
    row.type !== 'Consumption' ||
    (region !== 'eastus2' && region !== 'global') ||
    typeof meterId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(meterId) ||
    typeof meter !== 'string' ||
    typeof unit !== 'string' ||
    typeof yen !== 'number' ||
    !Number.isFinite(yen) ||
    yen <= 0 ||
    typeof effective !== 'string' ||
    !(Date.parse(effective) <= now)
  )
    return
  const target =
    row.serviceName === 'Foundry Models'
      ? row.tierMinimumUnits === 0
        ? identifyFoundryRate(row, textModels)
        : undefined
      : identifyServiceRate(row)
  // The unit '1M' can also mean characters. Only token rates get a normalized token price.
  const perMillion = meter.endsWith(' Tokens') ? yen * (unit === '1K' ? 1000 : 1) : undefined
  const source = {
    meterId,
    meter,
    region,
    unit,
    yen,
    effective,
    ...(perMillion !== undefined && { perMillion }),
  }
  if (target) return { ...target, ...source }
  const item = candidate(row, source)
  if (item) {
    const key = item.product + '|' + meter
    if (prefer(source, pending.get(key)?.source)) pending.set(key, item)
  }
}

const invalid = () => Error('Azure 公開料金の応答形式を確認できません。')
type Quote = Pick<OfficialRate, 'region' | 'effective' | 'meterId' | 'yen'>
function prefer(rate: Quote, saved?: Quote) {
  if (!saved) return true
  if (rate.region !== saved.region) return rate.region === 'eastus2'
  const diff = Date.parse(rate.effective) - Date.parse(saved.effective)
  if (!diff && (saved.meterId !== rate.meterId || saved.yen !== rate.yen)) throw invalid()
  return diff > 0
}

// Rebuild each page from our fixed URL. Never follow arbitrary links or forward credentials.
function nextOffset(link: unknown, previous: number) {
  const next = typeof link === 'string' ? URL.parse(link) : null
  if (
    !next ||
    next.origin !== endpoint.origin ||
    next.pathname !== endpoint.pathname ||
    next.username ||
    next.password ||
    next.hash
  )
    throw invalid()
  const query = next.searchParams
  const skip = Number(query.get('$skip'))
  if (
    query.size !== 3 ||
    query.get('currencyCode') !== currency ||
    query.get('$filter') !== filter ||
    !Number.isSafeInteger(skip) ||
    skip <= previous
  )
    throw invalid()
  return skip
}

export async function fetchOfficialRates(
  signal: AbortSignal,
  catalog?: Pick<OfficialCatalog, 'models'>,
  options?: MatchOptions,
): Promise<OfficialRate[]> {
  const now = Date.now()
  const pending = new Map<string, Candidate>()
  const textModels = pricedTextModels(catalog)
  const selected = new Map<string, OfficialRate>()
  let offset = 0
  for (;;) {
    signal.throwIfAborted()
    const url = new URL(endpoint)
    url.searchParams.set('currencyCode', currency)
    url.searchParams.set('$filter', filter)
    if (offset) url.searchParams.set('$skip', String(offset))
    const response = await fetch(url.href, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal,
      headers: { Accept: 'application/json' },
    })
    signal.throwIfAborted()
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw Error('Azure 公開料金 HTTP ' + response.status)
    }
    const page = await response.json().catch(() => null)
    signal.throwIfAborted()
    if (
      !Array.isArray(page?.Items) ||
      page.error ||
      page.Items.length > 1000 ||
      (page.Count !== undefined && page.Count !== page.Items.length) ||
      !Object.hasOwn(page, 'NextPageLink')
    )
      throw invalid()
    for (const item of page.Items) {
      if (!item || typeof item !== 'object') throw invalid()
      const rate = parseRate(item, now, textModels, pending)
      if (!rate) continue
      const key = rate.model + '|' + meterKey(rate)
      if (prefer(rate, selected.get(key))) selected.set(key, rate)
    }
    if (page.NextPageLink === null || page.NextPageLink === '') break
    if (!page.Items.length) throw invalid()
    offset = nextOffset(page.NextPageLink, offset)
  }
  signal.throwIfAborted()
  const rates = [...selected.values()]
  if (options && catalog && pending.size) await matchPrices([...pending.values()], catalog, rates, options)
  if (!rates.length) throw Error('該当するAzureの公開料金を確認できません。')
  if (new Set(rates.map((r) => r.meterId)).size !== rates.length) throw invalid()
  return rates.sort((a, b) => a.model.localeCompare(b.model) || a.meter.localeCompare(b.meter))
}

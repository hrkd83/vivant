import { definitions } from './modelCatalog.ts'
import type { OfficialRate } from './schema.ts'

// https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices
// Public JPY retail estimates. "Gl" is a deployment SKU even on meters whose ARM region is eastus2.
// Do not request primary-only: the eastus2 S1 Speech meters are published as non-primary.
const endpoint = new URL('https://prices.azure.com/api/retail/prices')
const products = [
  "(productName eq 'Azure OpenAI GPT6' and (contains(meterName, 'Std Gl') or contains(meterName, 'std Gl')))",
  "(productName eq 'Microsoft Decision Models' and contains(meterName, ' Gl 1M Tokens'))",
  "(productName eq 'Azure OpenAI' and contains(meterName, 'text-embedding-3-'))",
  "(productName eq 'Azure OpenAI Media' and (contains(meterName, 'Image-2.5-') or contains(meterName, ' Gl Unit')))",
  // Adding both sets of meter predicates exceeds the API's OData complexity
  // limit (HTTP 400). Match the individual S0/S1 meters in identify instead.
  "productName eq 'Azure Speech'",
  "productName eq 'Azure Document Intelligence'",
  "(productName eq 'Microsoft Web IQ' and meterName eq 'Web Transactions')",
]
const filter =
  "(armRegionName eq 'eastus2' or armRegionName eq 'global' or armRegionName eq 'Global') and priceType eq 'Consumption' and (" +
  products.join(' or ') +
  ')'
const currency = "'JPY'"
const textModels = new Set(definitions.filter((m) => m.kind === 'text').map((m) => m.id))
const modes = new Map<string, OfficialRate['kind']>([
  ['Inp', 'input'],
  ['Opt', 'output'],
  ['Cd Inp', 'cacheRead'],
  ['Cd Wr', 'cacheWrite'],
])

// Compare the public SKU and meter together. armSkuName is an internal alias
// (e.g. 6-astraMI on some 6.1-sol meters) and must not determine the model.
function identify(row: Record<string, unknown>): { model: string; kind: OfficialRate['kind'] } | undefined {
  const { serviceName, productName, skuName: sku, meterName: meter, unitOfMeasure: unit } = row
  if (typeof sku !== 'string') return
  if (
    serviceName === 'MS Bing Services' &&
    productName === 'Microsoft Web IQ' &&
    sku === 'Web' &&
    meter === 'Web Transactions' &&
    unit === '1K' &&
    (row.armRegionName === 'Global' || row.armRegionName === 'global')
  )
    return { model: 'web-iq:search', kind: 'other' }
  if (
    serviceName === 'Foundry Tools' &&
    productName === 'Azure Speech' &&
    sku === 'S1' &&
    row.armRegionName === 'eastus2'
  ) {
    if (meter === 'S1 Neural Text To Speech Characters' && unit === '1M')
      return { model: 'speech:tts', kind: 'other' }
    if (meter === 'S1 Speech To Text' && unit === '1 Hour') return { model: 'speech:stt', kind: 'other' }
  }
  if (
    serviceName === 'Foundry Tools' &&
    productName === 'Azure Document Intelligence' &&
    sku === 'S0' &&
    row.armRegionName === 'eastus2' &&
    (meter === 'S0 Read Pages' || meter === 'S0 Pre-built Pages') &&
    unit === '1K'
  )
    return { model: 'azure:document-read', kind: 'other' }
  if (serviceName !== 'Foundry Models') return
  if (productName === 'Azure OpenAI Media' && meter === sku + ' Unit' && unit === '1 Hour') {
    const match = /^Live (\d+(?:\.\d+)?) Gl$/.exec(sku)
    if (match) return { model: 'gpt-live-' + match[1], kind: 'other' }
  }
  if (productName === 'Azure OpenAI' && unit === '1K' && meter === sku + ' Tokens') {
    const match = /^(text-embedding-3-(?:small|large))-glbl$/.exec(sku)
    if (match) return { model: match[1], kind: 'input' }
  }
  if (unit !== '1M' || meter !== sku + ' 1M Tokens') return
  if (productName === 'Microsoft Decision Models') {
    const match = /^Decision (\d+(?:\.\d+)?) Gl$/.exec(sku)
    if (match) return { model: 'microsoft-decision-' + match[1], kind: 'input' }
  }
  if (productName === 'Azure OpenAI Media') {
    const match = /^Image-2\.5-(flare|sunburst) (?:img (?:cd inp|inp|opt)|txt (?:cd inp|inp)) Gl$/.exec(sku)
    if (match) return { model: 'gpt-image-2.5-' + match[1], kind: 'other' }
  }
  if (productName !== 'Azure OpenAI GPT6') return
  const match =
    /^(6(?:\.\d+)?-(?:astra|sol|terra|luna)|61 terra) (ShortCo|ShCo|LongCo|LoCo) (Inp|Opt|Cd Inp|Cd Wr) [Ss]td Gl$/.exec(
      sku,
    )
  if (!match) return
  const model = match[1] === '61 terra' ? 'gpt-6.1-terra' : 'gpt-' + match[1]
  if (!textModels.has(model)) return
  // Preserve long-context rates for display, without mixing them into short-context estimates.
  return { model, kind: match[2].startsWith('S') ? modes.get(match[3])! : 'other' }
}

function parseRate(row: Record<string, unknown>, now: number): OfficialRate | undefined {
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
    row.tierMinimumUnits !== 0 ||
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
  const target = identify(row)
  if (!target) return
  // The unit '1M' can also mean characters. Only token rates get a normalized token price.
  const perMillion = meter.endsWith(' Tokens') ? yen * (unit === '1K' ? 1000 : 1) : undefined
  return {
    ...target,
    meterId,
    meter,
    region,
    unit,
    yen,
    effective,
    ...(perMillion !== undefined && { perMillion }),
  }
}

const invalid = () => Error('Azure 公開料金の応答形式を確認できません。')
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

export async function fetchOfficialRates(signal: AbortSignal): Promise<OfficialRate[]> {
  const now = Date.now()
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
      const rate = parseRate(item, now)
      if (!rate) continue
      const key = rate.model + '|' + rate.meter
      const saved = selected.get(key)
      if (saved) {
        if (rate.region !== saved.region) {
          if (saved.region === 'eastus2') continue
        } else {
          const diff = Date.parse(rate.effective) - Date.parse(saved.effective)
          if (diff < 0) continue
          if (!diff && (saved.meterId !== rate.meterId || saved.yen !== rate.yen)) throw invalid()
        }
      }
      selected.set(key, rate)
    }
    if (page.NextPageLink === null || page.NextPageLink === '') break
    if (!page.Items.length) throw invalid()
    offset = nextOffset(page.NextPageLink, offset)
  }
  if (!selected.size) throw Error('該当するAzureの公開料金を確認できません。')
  const rates = [...selected.values()]
  if (new Set(rates.map((r) => r.meterId)).size !== rates.length) throw invalid()
  return rates.sort((a, b) => a.model.localeCompare(b.model) || a.meter.localeCompare(b.meter))
}

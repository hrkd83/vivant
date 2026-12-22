import { definitions } from './modelCatalog.ts'
import { modelKey } from './foundryCatalog.ts'
import type { OfficialCatalog, OfficialRate } from './schema.ts'

// Preserve the decimal point in a version. A variant is a price candidate
// only when explicitly supported or listed by the official model catalog.
export function pricedTextModels(catalog?: Pick<OfficialCatalog, 'models'>) {
  const models = new Set(definitions.filter((m) => m.kind === 'text').map((m) => modelKey(m.id)))
  for (const entry of catalog?.models ?? []) {
    if (entry.globalStandard && /^(?:Azure )?OpenAI$/i.test(entry.provider)) models.add(modelKey(entry.id))
  }
  return models
}
const defaults = pricedTextModels()
const modes = new Map<string, OfficialRate['kind']>([
  ['inp', 'input'],
  ['opt', 'output'],
  ['cd inp', 'cacheRead'],
  ['cd wr', 'cacheWrite'],
])

// The 2026-12-01 eastus2 retail records for these eight Astra Standard meters
// carry Terra Flex SKU names. Never infer the same exception for other meters.
const astraMeters = new Map([
  ['DZH318XZN65X/0GFQ', 'ShortCo Inp'],
  ['DZH318XZN65X/0GDG', 'ShortCo Opt'],
  ['DZH318XZN65X/0GDZ', 'ShortCo Cd Inp'],
  ['DZH318XZN65X/0GM2', 'ShortCo Cd Wr'],
  ['DZH318XZN65X/0GD0', 'LongCo Inp'],
  ['DZH318XZN65X/0GHM', 'LongCo Opt'],
  ['DZH318XZN65X/0GGV', 'LongCo Cd Inp'],
  ['DZH318XZN65X/0GGQ', 'LongCo Cd Wr'],
])
function correctedAstraSku(row: Record<string, unknown>) {
  if (
    row.productName !== 'Azure OpenAI GPT6' ||
    row.productId !== 'DZH318XZN65X' ||
    row.armRegionName !== 'eastus2' ||
    typeof row.skuId !== 'string'
  )
    return
  const mode = astraMeters.get(row.skuId)
  if (!mode || row.skuName !== '61 terra ' + mode + ' Flex Gl') return
  const sku = '6.3 astra ' + mode + ' Std Gl'
  if (row.meterName === sku + ' 1M Tokens') return sku
}

// Compare the public SKU and meter together. armSkuName is an internal alias
// (e.g. 6-astraMI on some 6.1-sol meters) and must not determine the model.
export function identifyFoundryRate(
  row: Record<string, unknown>,
  textModels = defaults,
): Pick<OfficialRate, 'model' | 'kind' | 'skuMismatch'> | undefined {
  const { serviceName, productName, skuName: sku, meterName: meter, unitOfMeasure: unit } = row
  if (serviceName !== 'Foundry Models' || typeof sku !== 'string') return
  if (productName === 'Azure OpenAI Media' && meter === sku + ' Unit' && unit === '1 Hour') {
    const match = /^(?:gpt[ -]+)?live[ -]+(\d+(?:\.\d+)?) Gl$/i.exec(sku)
    if (match) return { model: 'gpt-live-' + match[1], kind: 'other' }
  }
  if (productName === 'Azure OpenAI' && unit === '1K' && meter === sku + ' Tokens') {
    const match = /^(text-embedding-3-(?:small|large))-glbl$/.exec(sku)
    if (match) return { model: match[1], kind: 'input' }
  }
  if (unit !== '1M') return
  const tokenSku = meter === sku + ' 1M Tokens' ? sku : correctedAstraSku(row)
  if (!tokenSku) return
  if (productName === 'Microsoft Decision Models') {
    const match = /^Decision (\d+(?:\.\d+)?) Gl$/.exec(tokenSku)
    if (match) return { model: 'microsoft-decision-' + match[1], kind: 'input' }
  }
  if (productName === 'Azure OpenAI Media') {
    const match = /^Image-2\.5-(flare|sunburst) (?:img (?:cd inp|inp|opt)|txt (?:cd inp|inp)) Gl$/.exec(
      tokenSku,
    )
    if (match) return { model: 'gpt-image-2.5-' + match[1], kind: 'other' }
  }
  if (productName !== 'Azure OpenAI GPT6') return
  const match =
    /^(?:gpt[ -]+)?(6(?:\.\d+)?|61)[ -]+([a-z]+) (ShortCo|ShCo|LongCo|LoCo) (Inp|Opt|Cd Inp|Cd Wr) Std Gl$/i.exec(
      tokenSku,
    )
  if (!match) return
  const family = match[2].toLowerCase()
  if (match[1] === '61' && family !== 'terra') return
  const model = 'gpt-' + (match[1] === '61' ? '6.1' : match[1]) + '-' + family
  if (!textModels.has(modelKey(model))) return
  // Preserve long-context rates for display, without mixing them into short-context estimates.
  const kind = /^s/i.test(match[3]) ? modes.get(match[4].toLowerCase()) : 'other'
  if (!kind) return
  return { model, kind, ...(tokenSku !== sku && { skuMismatch: true as const }) }
}

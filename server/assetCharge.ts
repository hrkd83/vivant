import { currentRates, globalAssetRates, meterRate } from './modelRegistry.ts'
import { pluginOperation } from './pluginBindings.ts'

const tokens = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
type TokenBreakdown = { text_tokens: number; image_tokens: number; cached_tokens?: number }
type Usage = {
  prompt_tokens?: number
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
  input_tokens_details?: TokenBreakdown
  output_tokens_details?: TokenBreakdown
}

// Only actual provider-reported tokens are billable here. Never infer a token count from a file size.
export function assetCharge(model: string, raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object' || !globalAssetRates(model)) return
  const u = raw as Usage
  const api = pluginOperation(model)
  if (api === 'embedding') {
    const count = u.prompt_tokens ?? u.total_tokens
    if (!tokens(count) || !count || (u.total_tokens !== undefined && count !== u.total_tokens)) return
    const rate = meterRate(model, 'input')
    if (rate === undefined || !(rate > 0) || !Number.isFinite(rate)) return
    return (count * rate) / 1e6
  }
  if (api !== 'image') return
  const {
    input_tokens: input,
    output_tokens: output,
    input_tokens_details: parts,
    output_tokens_details: out,
  } = u
  if (
    !tokens(input) ||
    !input ||
    !tokens(output) ||
    !output ||
    !parts ||
    !tokens(parts.text_tokens) ||
    !tokens(parts.image_tokens) ||
    parts.text_tokens + parts.image_tokens !== input ||
    (u.total_tokens !== undefined && u.total_tokens !== input + output)
  )
    return
  // The image meter only prices image output. Text output or ambiguous cache attribution is unpriced.
  if (out !== undefined && (!out || out.image_tokens !== output || out.text_tokens !== 0)) return
  const cached = parts.cached_tokens === undefined ? 0 : parts.cached_tokens
  if (!tokens(cached) || cached > input || (cached && parts.image_tokens && parts.text_tokens)) return
  const cachedImage = parts.image_tokens ? cached : 0
  const cachedText = parts.text_tokens ? cached : 0
  const charges: [string, number][] = [
    ['txt inp', parts.text_tokens - cachedText],
    ['txt cd inp', cachedText],
    ['img inp', parts.image_tokens - cachedImage],
    ['img cd inp', cachedImage],
    ['img opt', output],
  ]
  const exact = model.replace(/^gpt-image-/, 'Image-')
  const rates = currentRates().filter(
    (r) => r.model === model && r.kind === 'other' && !r.skuMismatch && r.unit === '1M',
  )
  const now = Date.now()
  let family: string | undefined
  let cost = 0
  for (const [part, count] of charges) {
    if (!count) continue
    const suffix = ' ' + part + ' Gl 1M Tokens'
    const row = rates
      .filter((r) => r.meter.endsWith(suffix) && Date.parse(r.effective) <= now)
      .sort((a, b) => Date.parse(b.effective) - Date.parse(a.effective))[0]
    if (!row) return
    const name = row.meter.slice(0, -suffix.length)
    // For abbreviated SKUs rely only on the reviewed catalog match. Do
    // not mix charge components from different products or regions.
    if (row.match) {
      if (
        row.match.product !== 'Azure OpenAI Media' ||
        row.match.sku + ' 1M Tokens' !== row.meter ||
        !/^Image[ -]?\d+(?:\.\d+)?[ -][a-z]+$/i.test(name)
      )
        return
    } else if (name !== exact) return
    const group = JSON.stringify([name, row.region, row.match?.product])
    if (family && family !== group) return
    family = group
    const rate = row.perMillion
    if (rate === undefined || !(rate > 0) || !Number.isFinite(rate)) return
    cost += rate * count
  }
  return cost / 1e6
}

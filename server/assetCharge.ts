import { currentRates, meterRate } from './modelRegistry.ts'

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
  if (!raw || typeof raw !== 'object') return
  const u = raw as Usage
  if (/^text-embedding-3-(small|large)$/.test(model)) {
    const count = u.prompt_tokens ?? u.total_tokens
    if (!tokens(count) || !count || (u.total_tokens !== undefined && count !== u.total_tokens)) return
    const rate = meterRate(model, 'input')
    if (rate === undefined || !(rate > 0) || !Number.isFinite(rate)) return
    return (count * rate) / 1e6
  }
  const match = /^gpt-image-2\.5-(flare|sunburst)$/.exec(model)
  if (!match) return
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
  const rates = currentRates()
  const now = Date.now()
  let cost = 0
  for (const [part, count] of charges) {
    if (!count) continue
    const meter = 'Image-2.5-' + match[1] + ' ' + part + ' Gl 1M Tokens'
    const row = rates
      .filter(
        (r) => r.model === model && r.unit === '1M' && r.meter === meter && Date.parse(r.effective) <= now,
      )
      .sort((a, b) => Date.parse(b.effective) - Date.parse(a.effective))[0]
    const rate = row?.perMillion
    if (rate === undefined || !(rate > 0) || !Number.isFinite(rate)) return
    cost += rate * count
  }
  return cost / 1e6
}

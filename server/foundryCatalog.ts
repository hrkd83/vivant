// An entry keeps the same display metadata when it moves from the catalog
// to the deployment list (for example gpt-6-luna and GPT-6 Luna).
export function modelKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '')
}

// The same meter ID can be relabelled between imports. Only fold known
// spelling changes. Keep the version, context, operation and billing plan.
export function meterKey(rate: { model: string; meter: string }) {
  if (!/^gpt-(?:live-|6[.-])/.test(rate.model)) return rate.meter
  return rate.meter
    .toLowerCase()
    .replace(/^gpt[ -]+/, '')
    .replace(/^(live|6(?:\.\d+)?)[ -]+/, '$1 ')
    .replace(' shortco ', ' shco ')
    .replace(' longco ', ' loco ')
}

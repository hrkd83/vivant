// An entry keeps the same display metadata when it moves from the catalog
// to the deployment list (for example gpt-6-luna and GPT-6 Luna).
export function modelKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '')
}

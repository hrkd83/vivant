// Keep host, database, registry and project scoped to the same Bicep installation.
export function azureNames(stem: string) {
  const match = /^([a-z][a-z0-9]{0,3})-([a-z][a-z0-9-]{0,11})-([a-z0-9]{13})$/.exec(stem)
  if (!match || match[2].includes('--') || match[2].endsWith('-')) return
  const [, environment, product, suffix] = match
  const prefix = environment + '-' + product
  const project = 'prj-' + prefix
  const foundryAccount = 'fd-' + stem
  return {
    group: 'rg-' + prefix + '-svc',
    foundryAccount,
    project,
    endpoint: 'https://' + foundryAccount + '.services.ai.azure.com/api/projects/' + project,
    registry: 'acr' + environment + product.replaceAll('-', '') + suffix,
    dbHost: 'pg-' + stem + '.postgres.database.azure.com',
  }
}

// Container Apps Easy Auth needs the browser's session cookie on application
// endpoints. Keep the local HTTP prototype credential-free and never forward
// a cookie to a different origin.
export function isContainerApp(page: Pick<Location, 'protocol' | 'hostname'> = globalThis.location) {
  return page?.protocol === 'https:' && page.hostname.endsWith('.azurecontainerapps.io')
}

export function appCredentials(
  page: Pick<Location, 'protocol' | 'hostname'> = globalThis.location,
): RequestCredentials {
  return isContainerApp(page) ? 'same-origin' : 'omit'
}

export const readTimeout = 45_000

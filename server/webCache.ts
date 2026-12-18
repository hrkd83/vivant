// Only anonymous, complete HTML from the fixed GET profile in webTransport.
// Never persist response headers, credentials or the original HTML to the DB.
const maxFreshMs = 15 * 60_000
const maxRetentionMs = 48 * 60 * 60_000
const maxBytes = 16 * 1024 * 1024

export type WebPage = {
  text: string
  nofollow: boolean
  fetchedAt: string
  validatedAt?: string
  cache?: 'hit' | 'revalidated'
}

export type CachedPage = {
  agent: string
  page: WebPage
  policy: Headers
  conditions: Record<string, string>
  freshUntil: number
  discardAt: number
}

function shareable(headers: Headers) {
  const vary = headers.get('vary')
  return (
    !headers.has('set-cookie') &&
    !headers.has('content-range') &&
    !headers.has('www-authenticate') &&
    !/\b(?:private|no-store)\b/i.test(headers.get('cache-control') ?? '') &&
    (!vary || vary.split(',').every((v) => /^(?:accept|user-agent|accept-encoding)$/i.test(v.trim())))
  )
}

// RFC 9111 §§4.2.1–3. Pages without explicit freshness always need validation.
// Only robots.txt has a default lifetime (RFC 9309 §2.4).
export function freshUntil(headers: Headers, start: number, end: number, robots = false) {
  const control = headers.get('cache-control') ?? ''
  if (!shareable(headers) || /\bno-cache\b/i.test(control + ',' + headers.get('pragma'))) return 0
  const rules = control.split(',').map((v) => v.trim())
  // A comma inside an extension's quoted value is not a new max-age rule.
  // Fall back to validation when simple tokenization is ambiguous.
  if (rules.some((v) => v.includes('\\') || (v.split('"').length - 1) % 2 !== 0)) return 0
  const shared = rules.filter((v) => /^s-maxage\b/i.test(v))
  const ages = shared.length ? shared : rules.filter((v) => /^max-age\b/i.test(v))
  const date = headers.has('date') ? Date.parse(headers.get('date')!) : end
  const age = headers.get('age') ?? '0'
  if (!Number.isFinite(date) || !/^\d+$/.test(age) || ages.length > 1) return 0
  let lifetime = robots ? maxFreshMs : 0
  if (ages.length) {
    const seconds = /^(?:s-maxage|max-age)\s*=\s*(?:"(\d+)"|(\d+))$/i.exec(ages[0])
    if (!seconds) return 0
    lifetime = Number(seconds[1] ?? seconds[2]) * 1000
  } else if (headers.has('expires')) lifetime = Date.parse(headers.get('expires')!) - date
  const elapsed = Math.max(0, end - date, Number(age) * 1000 + (end - start))
  if (!Number.isFinite(lifetime) || lifetime <= elapsed) return 0
  return end + Math.min(maxFreshMs, lifetime - elapsed)
}

function validators(headers: Headers) {
  const result: Record<string, string> = {}
  const tag = headers.get('etag')
  const date = headers.get('last-modified')
  if (tag && /^(?:W\/)?"[\x21\x23-\x7e]{0,512}"$/.test(tag)) result['If-None-Match'] = tag
  if (date && Number.isFinite(Date.parse(date)) && new Date(date).toUTCString() === date)
    result['If-Modified-Since'] = date
  return result
}

// Require a matching validator, even for a single cached representation.
// Never infer that the old copy is usable from an arbitrary 304.
export function revalidated(old: CachedPage, updates: Headers): Headers | undefined {
  const etag = old.conditions['If-None-Match']
  const modified = old.conditions['If-Modified-Since']
  if (
    !shareable(updates) ||
    (!etag && !modified) ||
    (updates.get('etag') ?? undefined) !== etag ||
    (!etag && updates.get('last-modified') !== modified)
  )
    return
  const merged = new Headers(old.policy)
  updates.forEach((v, k) => merged.set(k, v))
  return merged
}

export function candidate(
  page: WebPage,
  agent: string,
  headers: Headers,
  start: number,
  end: number,
): CachedPage | undefined {
  if (!shareable(headers)) return
  const until = freshUntil(headers, start, end)
  const conditions = validators(headers)
  const discardAt = Object.keys(conditions).length ? end + maxRetentionMs : until
  if (discardAt <= end) return
  // Don't carry a previous Age or Date over to a new validation response.
  const policy = new Headers()
  for (const key of ['cache-control', 'expires', 'vary', 'etag', 'last-modified', 'pragma'])
    if (headers.has(key)) policy.set(key, headers.get(key)!)
  return { agent, page, policy, conditions, freshUntil: until, discardAt }
}

// A bounded process-local LRU. Expiry runs even if the site isn't read again.
export function pageCache() {
  const entries = new Map<string, { value: CachedPage; size: number; timer: NodeJS.Timeout }>()
  let bytes = 0
  function remove(key: string) {
    const entry = entries.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    entries.delete(key)
    bytes -= entry.size
  }
  return {
    get(url: URL, agent: string) {
      const entry = entries.get(url.href)
      if (!entry) return
      if (entry.value.agent !== agent || entry.value.discardAt <= Date.now()) {
        remove(url.href)
        return
      }
      entries.delete(url.href)
      entries.set(url.href, entry)
      return entry.value
    },
    save(key: string, value: CachedPage) {
      remove(key)
      const delay = value.discardAt - Date.now()
      const size = Buffer.byteLength(value.page.text)
      if (delay <= 0 || size > maxBytes) return
      const timer = setTimeout(() => remove(key), delay).unref()
      entries.set(key, { value, size, timer })
      bytes += size
      while (entries.size > 128 || bytes > maxBytes) remove(entries.keys().next().value!)
    },
    remove,
    prune(origin: string, allowed?: (url: URL) => boolean) {
      for (const key of entries.keys())
        if (key.startsWith(origin + '/') && !allowed?.(new URL(key))) remove(key)
    },
  }
}

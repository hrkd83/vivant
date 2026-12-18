// Robots Exclusion Protocol, RFC 9309 §§2.2–2.3. Robots rules are an
// additional guard, never a grant of permission to use a site's contents.
export const bot = 'VivantBot'
type Rule = { allow: boolean; pattern: string }
type Group = { agents: string[]; rules: Rule[]; delay: number; restricted: boolean }

// Unescape ASCII unreserved octets and keep escaped delimiters distinct.
function normalized(text: string) {
  return text.replace(/%[a-f\d]{2}|[^\x21-\x7e]/giu, (s) => {
    if (s[0] !== '%') return encodeURIComponent(s)
    const value = String.fromCharCode(parseInt(s.slice(1), 16))
    return /[a-z0-9._~-]/i.test(value) ? value : s.toUpperCase()
  })
}

// Never compile an untrusted pattern into a regular expression. In particular,
// alternating '*' and literals cannot cause recursive wildcard backtracking.
function matches(pattern: string, target: string) {
  const exact = pattern.endsWith('$')
  const parts = (exact ? pattern.slice(0, -1) : pattern).split('*')
  if (!target.startsWith(parts[0])) return false
  let pos = parts[0].length
  if (parts.length === 1) return !exact || pos === target.length
  for (let i = 1; i < parts.length; i++) {
    const literal = parts[i]
    if (exact && i === parts.length - 1)
      return target.length - literal.length >= pos && target.endsWith(literal)
    const at = target.indexOf(literal, pos)
    if (at < 0) return false
    pos = at + literal.length
  }
  return true
}

export function robotsPolicy(source: string) {
  const groups: Group[] = []
  // Sitemap declarations are global, even when they appear between groups.
  // They supply hints only. The reader still checks scope and permissions.
  const sitemaps = new Set<string>()
  let group: Group | undefined
  let hasRule = false
  for (const line of source.split(/[\r\n]+/)) {
    const field = line.split('#', 1)[0].trim()
    const split = field.indexOf(':')
    if (split < 1) continue
    const key = field.slice(0, split).trim().toLowerCase()
    const value = field.slice(split + 1).trim()
    if (key === 'sitemap') {
      if (value && value.length <= 2048) sitemaps.add(value)
    } else if (key === 'user-agent') {
      if (!group || hasRule) {
        group = { agents: [], rules: [], delay: 0, restricted: false }
        groups.push(group)
      }
      hasRule = false
      group.agents.push(value.toLowerCase())
    } else if (group && (key === 'allow' || key === 'disallow')) {
      hasRule = true
      if (value.startsWith('/') || value === '*' || value.startsWith('*/'))
        group.rules.push({ allow: key === 'allow', pattern: normalized(value) })
    } else if (group && key === 'crawl-delay' && /^\d+(?:\.\d+)?$/.test(value)) {
      group.delay = Math.max(group.delay, Math.ceil(Number(value) * 1000))
      hasRule = true
    } else if (group && key === 'content-signal' && /\bai-input\s*=\s*no\b/i.test(value)) {
      group.restricted = true
      hasRule = true
    }
  }
  const specific = groups.filter((g) => g.agents.includes(bot.toLowerCase()))
  const active = specific.length ? specific : groups.filter((g) => g.agents.includes('*'))
  const rules = active.flatMap((g) => g.rules)
  const restricted = active.some((g) => g.restricted)
  return {
    sitemaps: [...sitemaps],
    delay: active.reduce((ms, g) => Math.max(ms, g.delay), 2000),
    allows(url: URL) {
      if (restricted) return false
      const path = normalized(url.pathname + url.search)
      let best: Rule | undefined
      for (const rule of rules) {
        if (
          best &&
          (rule.pattern.length < best.pattern.length ||
            (rule.pattern.length === best.pattern.length && !rule.allow))
        )
          continue
        if (matches(rule.pattern, path)) best = rule
      }
      return best?.allow ?? true
    },
  }
}

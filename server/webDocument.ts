import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { parse, type DefaultTreeAdapterTypes as HTML } from 'parse5'
import { htmlView } from './narrativeSources.ts'
import { bot } from './robots.ts'

export type DocumentInfo = {
  title: string
  text: string
  base?: string
  links: string[]
  anchorLinks?: { href: string; label: string }[]
  scripts: string[]
  nofollow: boolean
}

export function restricted(directives: string) {
  return /\b(?:none|noindex|noarchive|nosnippet|noai|noimageai)\b|\bmax-snippet:\s*0\b|\bai-input\s*=\s*no\b/i.test(
    directives,
  )
}

function attr(node: HTML.Element, name: string) {
  return node.attrs.find((a) => a.name === name)?.value.trim()
}

// The official catalog uses its own table extraction. It shares the page
// directives check, including meta tags placed outside the <head>.
export function pageInfo(root: HTML.Node) {
  const meta: DocumentInfo = { title: '', text: '', links: [], scripts: [], nofollow: false }
  function walk(node: HTML.Node, depth: number) {
    if (depth > 256) throw Error()
    if ('tagName' in node) {
      const tag = node.tagName
      if (tag === 'title' && !meta.title)
        meta.title = node.childNodes
          .flatMap((t) => ('value' in t ? [t.value] : []))
          .join('')
          .trim()
          .slice(0, 512)
      if (
        tag === 'meta' &&
        ['robots', bot.toLowerCase()].includes(attr(node, 'name')?.toLowerCase() ?? '')
      ) {
        const rules = attr(node, 'content') ?? ''
        if (restricted(rules)) throw Error()
        if (/\bnofollow\b/i.test(rules)) meta.nofollow = true
      }
      if (tag === 'base') meta.base ??= attr(node, 'href')
      if (tag === 'script' && meta.scripts.length < 8) {
        const src = attr(node, 'src')
        if (src && src.length <= 2048) meta.scripts.push(src)
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) walk(child, depth + 1)
  }
  walk(root, 0)
  return meta
}

// Only a single tag, #id or .class (optionally qualified by a tag) is allowed.
export const selectorSyntax = /^(?:[a-zA-Z][a-zA-Z0-9-]*)?(?:[.#][\w-]+)?$/

function extract(html: string, selector?: string, shell = false, company = false) {
  const root = parse(html)
  const info = pageInfo(root)
  const view = htmlView(root, true)
  if (shell) return info
  // Company discovery uses navigation and footer labels for prioritisation,
  // including image-only links. Never add their text to a selected main body.
  let linkBudget = 384 * 1024
  if (company) info.anchorLinks = []
  function label(anchor: HTML.Element) {
    const parts: string[] = []
    function collect(node: HTML.Node) {
      if (view.hiddenNode(node)) return
      if ('value' in node) parts.push(node.value)
      if ('tagName' in node && node.tagName === 'img') parts.push(attr(node, 'alt') ?? '')
      if ('childNodes' in node) for (const child of node.childNodes) collect(child)
    }
    collect(anchor)
    return (parts.join('').trim() || attr(anchor, 'aria-label') || attr(anchor, 'title') || '')
      .replace(/\s+/g, ' ')
      .slice(0, 256)
  }
  const [tag, operator, value] = (selector ?? '').split(/([.#])/)
  function matches(node: HTML.Element) {
    if (tag && node.tagName !== tag.toLowerCase()) return false
    if (operator === '#') return attr(node, 'id') === value
    if (operator === '.') return attr(node, 'class')?.split(/\s+/).includes(value)
    return true
  }
  const selected: HTML.Node[] = [],
    mains: HTML.Node[] = [],
    articles: HTML.Node[] = []
  function walk(node: HTML.Node, inside = false) {
    if (view.hiddenNode(node)) return
    if ('tagName' in node) {
      if (!inside && selector && matches(node)) {
        selected.push(node)
        inside = true
      }
      if (node.tagName === 'main' || attr(node, 'role') === 'main') mains.push(node)
      if (node.tagName === 'article') articles.push(node)
      if (node.tagName === 'a' && !info.nofollow) {
        const href = attr(node, 'href')
        if (
          href &&
          href.length <= 2048 &&
          !href.startsWith('#') &&
          !/\b(nofollow|sponsored|ugc)\b/i.test(attr(node, 'rel') ?? '')
        ) {
          const download = attr(node, 'download')
          if (company && info.anchorLinks && linkBudget > 0 && info.anchorLinks.length < 2000) {
            if (
              download === undefined ||
              /\.pdf(?:[?#]|$)/i.test(href) ||
              /\.pdf$/i.test(download) ||
              attr(node, 'type')?.toLowerCase() === 'application/pdf'
            ) {
              const link = { href, label: label(node) }
              linkBudget -= Buffer.byteLength(JSON.stringify(link)) + 1
              if (linkBudget >= 0) info.anchorLinks.push(link)
            }
          } else if (!company && download === undefined && info.links.length < 100) info.links.push(href)
        }
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) walk(child, inside)
  }
  walk(root)
  // Image links and script-only landing pages can still have a useful
  // sitemap. Don't suppress errors on malformed or over-budget text.
  function hasText(node: HTML.Node): boolean {
    if (view.hiddenNode(node)) return false
    if ('value' in node) return /\S/.test(node.value)
    return 'childNodes' in node && node.childNodes.some(hasText)
  }
  const body = selector ? selected : mains.length === 1 ? mains : articles.length === 1 ? articles : [root]
  if (!company || body.some(hasText)) info.text = view.text(body)
  return info
}

// Parse an arbitrary document without network, credentials, script evaluation
// or access to the app database. Bound CPU time, nesting and heap independently.
if (import.meta.main) {
  try {
    const bytes: Buffer[] = []
    for await (const chunk of process.stdin) bytes.push(chunk)
    const input = JSON.parse(Buffer.concat(bytes).toString('utf8'))
    process.stdout.write(JSON.stringify(extract(input.html, input.selector, input.shell, input.company)))
  } catch {
    process.stdout.write('null')
  }
}

export function webDocument(
  html: string,
  signal: AbortSignal,
  selector?: string,
  shell = false,
  mode?: 'company',
) {
  const allowed = [
    '../node_modules',
    '../package.json',
    'narrativeSources.ts',
    'robots.ts',
    'limits.ts',
    'webDocument.ts',
  ]
  return new Promise<DocumentInfo>((finish, reject) => {
    const child = execFile(
      process.execPath,
      [
        '--permission',
        ...allowed.map((path) => '--allow-fs-read=' + resolve(import.meta.dirname, path)),
        '--max-old-space-size=128',
        '--disallow-code-generation-from-strings',
        import.meta.filename,
      ],
      { env: {}, timeout: 8000, killSignal: 'SIGKILL', signal, encoding: 'utf8', maxBuffer: 1024 * 1024 },
      (err, out) => {
        try {
          const data = !err && JSON.parse(out)
          if (
            data &&
            typeof data.text === 'string' &&
            Array.isArray(data.links) &&
            Array.isArray(data.scripts)
          )
            return finish(data)
        } catch {
          /* Don't pass through document contents or parser diagnostics. */
        }
        reject(Error('取得先の利用指定、抽出条件または本文サイズを確認してください。'))
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ html, selector, shell, company: mode === 'company' }))
  })
}

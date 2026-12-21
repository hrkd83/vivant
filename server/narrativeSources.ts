import { limits } from './limits.ts'
import { execFile } from 'node:child_process'
import dns from 'node:dns/promises'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import { resolve } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import type { DefaultTreeAdapterTypes as HTML } from 'parse5'
import type { Entry } from 'yauzl'

const fileLimit = limits.materials.fileMiB * 1024 * 1024
const expandedLimit = limits.materials.expandedMiB * 1024 * 1024
const pagedPdf = import.meta.main && process.argv[2] === '--extract' && process.argv[3] === 'pdf'
const largePdf = pagedPdf && process.argv[4] === 'company'
const textLimit = largePdf ? limits.company.pdfCharacters : limits.materials.characters
const types = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
}
type Format = keyof typeof types
type Input = { name: string; bytes: Buffer } | { url: string }
type Plan = NonNullable<ReturnType<typeof import('./documentAnalysis.ts').documentPlan>>
export type ManualSource = {
  name: string
  text: string
  url?: string
  analysis?: Plan & { status: 'pending' | 'used' | 'failed' }
}
type Analysis =
  | 'preview'
  | { analyze: (bytes: Buffer, signal: AbortSignal, plan: Plan) => Promise<string> }
  | ((bytes: Buffer, signal: AbortSignal) => Promise<string>)
const companyPdfErrors = {
  pdfSize: `企業サイトのPDFは1件${limits.company.pdfMiB} MiBまでです。`,
  pdfExpanded: `PDFの圧縮データが展開後の上限（${limits.materials.expandedMiB} MiB）を超えています。`,
  pdfPages: 'PDFのページ数が上限（300ページ）を超えています。',
  pdfLength: `PDFの本文が上限（${limits.company.pdfCharacters.toLocaleString('ja-JP')}文字）を超えています。`,
  pdfCompressed: 'PDFの圧縮データを確認できませんでした。',
  pdfOpen: 'PDFを開けませんでした。形式や保護設定を確認してください。',
  pdfContent: 'PDFのページから本文を解析できませんでした。',
}
const errors = {
  ...companyPdfErrors,
  size: `資料は1件${limits.materials.fileMiB} MiBまでです。圧縮形式は展開後${limits.materials.expandedMiB} MiBまでです。`,
  length: `本文が${textLimit.toLocaleString('ja-JP')}文字を超えています。資料を分割して登録してください。`,
  format: 'PDF・DOCX・PPTX・XLSX・TXT・MD・CSV・HTMLの資料を指定してください。',
  empty: '読み取れる本文がありません。画像やスキャンの場合は文字データに変換してください。',
  document: '資料を読み取れません。形式やパスワード保護の有無を確認してください。',
  url: '認証が不要な公開HTTPSページを指定してください。社内・特殊アドレスや非標準ポートは使えません。',
  time: '資料の取得または解析が時間内に終わりませんでした。',
  busy: '資料の取り込み中です。少し待ってからもう一度お試しください。',
} as const
function fail(key: keyof typeof errors): never {
  throw new Error(errors[key])
}

// Only direct HTTPS from the API. No proxy, caller headers, cookies or follow-up
// requests for embedded resources. Pin the validated address on every hop.
const excluded4 = new BlockList()
for (const cidr of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.31.196.0/24',
  '192.52.193.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '192.175.48.0/24',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
  '168.63.129.16/32', // Azure platform virtual IP
]) {
  const [ip, bits] = cidr.split('/')
  excluded4.addSubnet(ip, Number(bits))
}
const global6 = new BlockList()
global6.addSubnet('2000::', 3, 'ipv6')
const excluded6 = new BlockList()
for (const [ip, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['2620:4f:8000::', 48],
  ['3fff::', 20],
] as const)
  excluded6.addSubnet(ip, bits, 'ipv6')
function publicAddress(address: string) {
  if (address.includes('%')) return false
  if (isIP(address) === 4) return !excluded4.check(address)
  return isIP(address) === 6 && global6.check(address, 'ipv6') && !excluded6.check(address, 'ipv6')
}

function external(raw: string, base?: URL) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048 || /[\\\x00-\x20\x7f]/.test(raw)) fail('url')
  const url = URL.parse(raw, base)
  if (
    !url ||
    url.href.length > 2048 ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    /^(?:https:)?\/\/[^/?#]*@/i.test(raw) ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
    url.hostname.length > 253 ||
    /(^|\.)(localhost|internal|local|corp|home|lan|private|intranet|onion|invalid|test|example|arpa|svc|cluster|localdomain)$/.test(
      url.hostname,
    ) ||
    /(^|\.)privatelink\./.test(url.hostname)
  )
    fail('url')
  for (const [key, value] of url.searchParams)
    if (
      !/^(?:lang|locale|page|id|p|s|v|view|article|year)$/i.test(key) ||
      !/^[a-z0-9_-]{1,64}$/i.test(value)
    )
      fail('url')
  url.hash = ''
  return url
}

function withSignal<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
  })
}
// Share the onboarding reader's URL checks and public address policy. The
// crawler separately enforces site permissions, scope, pacing and byte limits.
export { external as publicUrl, publicAddress, withSignal }

async function fetchPublic(raw: string, signal: AbortSignal) {
  let url = external(raw)
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted()
    const addresses = await withSignal(dns.lookup(url.hostname + '.', { all: true }), signal)
    if (!addresses.length || !addresses.every((a) => publicAddress(a.address))) fail('url')
    const address = (addresses.find((a) => a.family === 4) ?? addresses[0]).address
    signal.throwIfAborted()
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = https.request(
        {
          hostname: address,
          servername: url.hostname,
          port: 443,
          agent: false,
          rejectUnauthorized: true,
          method: 'GET',
          path: url.pathname + url.search,
          signal,
          headers: {
            Host: url.hostname,
            'Accept-Encoding': 'identity',
            Accept: Object.values(types).join(', '),
          },
        },
        resolve,
      )
      req.once('error', reject)
      req.end()
    })
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        url = external(response.headers.location ?? '', url)
        continue
      }
      if (
        response.statusCode !== 200 ||
        ![undefined, 'identity'].includes(response.headers['content-encoding'])
      )
        fail('url')
      if (Number(response.headers['content-length']) > fileLimit) fail('size')
      const mime = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
      const file = url.pathname.split('/').at(-1) ?? ''
      const format =
        (Object.keys(types) as Format[]).find((k) => types[k] === mime) ??
        (mime === 'application/octet-stream' ? extension(file) : undefined)
      if (!format) fail('format')
      let length = 0
      const chunks: Buffer[] = []
      for await (const chunk of response) {
        signal.throwIfAborted()
        if ((length += chunk.length) > fileLimit) fail('size')
        chunks.push(chunk)
      }
      return {
        name: decodeURIComponent(file || url.hostname),
        url: url.href,
        format,
        bytes: Buffer.concat(chunks, length),
      }
    } finally {
      response.destroy()
    }
  }
  fail('url')
}

function extension(name: string): Format {
  const ext = /\.([a-z]+)$/i.exec(name)?.[1].toLowerCase()
  if (!ext || !Object.hasOwn(types, ext)) fail('format')
  return ext as Format
}
function decode(bytes: Buffer) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder('utf-16be', { fatal: true }).decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder('utf-16le', { fatal: true }).decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes)
  }
}
function clean(text: string) {
  if (/[\x00-\x08\x0e-\x1f]/.test(text)) fail('document')
  return text
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((s) => s.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function output() {
  let value = ''
  return {
    add(chunk: string) {
      if (value.length + chunk.length > textLimit * 2) fail(largePdf ? 'pdfLength' : 'length')
      value += chunk
    },
    finish() {
      const text = pagedPdf ? value.split('\f').map(clean).join('\f') : clean(value)
      if (!text.trim()) fail('empty')
      if (text.length > textLimit) fail(largePdf ? 'pdfLength' : 'length')
      return text
    },
  }
}

// Parse inert HTML. Do not run a browser, scripts, linked stylesheets or frames.
async function htmlText(bytes: Buffer) {
  const { parse } = await import('parse5')
  const root = parse(decode(bytes))
  return htmlView(root).text([root])
}

export function htmlView(root: HTML.Node, forWeb = false) {
  const hiddenTags = new Set(
    'head style script noscript template iframe object embed svg math canvas form input textarea select button dialog audio video'.split(
      ' ',
    ),
  )
  const blocks = new Set(
    'br div tr li ul ol section article footer header h1 h2 h3 h4 h5 h6 p pre hr'.split(' '),
  )
  const hiddenSelectors = new Set(['.hidden', '.invisible', '.sr-only', '.visually-hidden', '.d-none'])
  function hidden(css: string) {
    const style = css.toLowerCase().replace(/\/\*[\s\S]*?\*\/|\s|!important/g, '')
    return /(?:^|;)(?:display:none|visibility:(?:hidden|collapse)|content-visibility:hidden|opacity:0(?:\.0+)?%?|color:transparent|(?:font-size|height|width|max-height):0(?:\.0+)?[a-z%]*|transform:scale\(0\)|clip(?:-path)?:[^;]*|(?:left|top|text-indent):-[0-9]{3,}[^;]*)(?:;|$)/.test(
      style,
    )
  }
  let count = 0
  function styles(node: HTML.Node, depth: number) {
    if (depth > 256 || ++count > 150_000) fail('size')
    if ('tagName' in node && node.tagName === 'style') {
      for (const text of node.childNodes) {
        if (!('value' in text)) continue
        for (const rule of text.value.split('}')) {
          const parts = rule.split('{')
          if (parts.length < 2 || !hidden(parts.at(-1)!)) continue
          for (const selector of parts.at(-2)!.split(',')) {
            // Over-exclude a matching leaf rather than ingest common CSS-hidden instructions.
            const token = selector
              .trim()
              .split(/[\s>+~]/)
              .at(-1)
              ?.match(/([.#][\w-]+|^[a-z0-9-]+)$/i)?.[1]
            if (token) hiddenSelectors.add(token)
          }
        }
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) styles(child, depth + 1)
  }
  styles(root, 0)
  function hiddenNode(node: HTML.Node) {
    const tag = 'tagName' in node ? node.tagName : ''
    if (hiddenTags.has(tag) || hiddenSelectors.has(tag)) return true
    if ('attrs' in node)
      for (const { name, value } of node.attrs) {
        if (
          name === 'hidden' ||
          name === 'inert' ||
          (forWeb && name === 'data-nosnippet') ||
          (name === 'aria-hidden' && value.trim().toLowerCase() === 'true') ||
          (name === 'style' && hidden(value)) ||
          (name === 'id' && hiddenSelectors.has('#' + value)) ||
          (name === 'class' && value.split(/\s+/).some((s) => hiddenSelectors.has('.' + s)))
        )
          return true
      }
    return false
  }
  function text(nodes: HTML.Node[]) {
    const out = output()
    function visit(node: HTML.Node) {
      if ('value' in node) {
        out.add(node.value.replace(/\s+/g, ' '))
        return
      }
      if (!('childNodes' in node) || hiddenNode(node)) return
      const tag = 'tagName' in node ? node.tagName : ''
      if (blocks.has(tag)) out.add('\n')
      for (const child of node.childNodes) visit(child)
      if (blocks.has(tag)) out.add('\n')
      if (tag === 'td' || tag === 'th') out.add('\t')
    }
    for (const node of nodes) {
      visit(node)
      out.add('\n')
    }
    return out.finish()
  }
  return { hiddenNode, text }
}

// PDF.js uses native buffers outside the V8 heap. Bound the common zlib
// streams before parsing, even for pages whose visible text is very short.
function checkPdfStreams(bytes: Buffer) {
  let remaining = expandedLimit
  const markers = /\bstream[ \t]*(?:\r\n|\n|\r)/g
  const source = bytes.toString('latin1')
  while (markers.exec(source)) {
    const start = markers.lastIndex
    if ((bytes[start] & 15) !== 8 || bytes.readUInt16BE(start) % 31 !== 0) continue
    if (remaining <= 0) fail(largePdf ? 'pdfExpanded' : 'size')
    try {
      remaining -= inflateSync(bytes.subarray(start), { maxOutputLength: remaining }).length
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
        fail(largePdf ? 'pdfExpanded' : 'size')
      fail(largePdf ? 'pdfCompressed' : 'document')
    }
  }
}
async function pdfText(bytes: Buffer) {
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) fail(largePdf ? 'pdfOpen' : 'document')
  checkPdfStreams(bytes)
  const { getDocumentProxy } = await import('unpdf')
  const doc = await getDocumentProxy(new Uint8Array(bytes), {
    verbosity: 0,
    useWorkerFetch: false,
    useWasm: false,
    disableFontFace: true,
    maxImageSize: 1,
    useSystemFonts: false,
  }).catch(() => fail(largePdf ? 'pdfOpen' : 'document'))
  const out = output()
  try {
    if (doc.numPages > 300) fail(largePdf ? 'pdfPages' : 'size')
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const { items } = await page.getTextContent()
      if (i > 1) out.add('\f')
      for (const item of items) {
        if (!('str' in item)) continue
        // Some PDF fonts map decorative glyphs to control bytes. Separate
        // them like whitespace, reserving page breaks for PDF.js itself.
        const text = largePdf ? item.str.replace(/[\x00-\x1f\x7f]/g, ' ') : item.str.replaceAll('\f', ' ')
        out.add(text + (item.hasEOL ? '\n' : ' '))
      }
      page.cleanup()
      out.add('\n')
    }
    return out.finish()
  } catch (error) {
    throw Error(message(error, largePdf ? 'pdfContent' : 'document'))
  } finally {
    await doc.loadingTask.destroy()
  }
}

async function officeParts(bytes: Buffer, format: Format) {
  const { fromBufferPromise } = await import('yauzl')
  const zip = await fromBufferPromise(bytes, {
    validateEntrySizes: true,
    strictFileNames: true,
    autoClose: false,
  })
  const selected =
    format === 'docx'
      ? /^word\/document\.xml$/
      : format === 'pptx'
        ? /^ppt\/slides\/slide\d+\.xml$/
        : /^xl\/(?:(?:sharedStrings|workbook|worksheets\/sheet\d+)\.xml|_rels\/workbook\.xml\.rels)$/
  const parts = new Map<string, Buffer>()
  let expanded = 0
  async function read(entry: Entry) {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      if ((length += chunk.length) > entry.uncompressedSize) fail('size')
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks, length)
    if (length !== entry.uncompressedSize || crc32(data) !== entry.crc32) fail('document')
    return data
  }
  try {
    if (zip.entryCount > 2000) fail('size')
    for await (const entry of zip.eachEntry()) {
      if ((expanded += entry.uncompressedSize) > expandedLimit) fail('size')
      if (entry.isEncrypted() || parts.has(entry.fileName) || /vbaproject\.bin$/i.test(entry.fileName))
        fail('document')
      if (selected.test(entry.fileName)) parts.set(entry.fileName, await read(entry))
    }
  } finally {
    zip.close()
  }
  if (!parts.size) fail('document')
  return parts
}

// Read only textual OOXML elements, never evaluate relationships, macros or formulas.
async function officeText(bytes: Buffer, format: Format) {
  const parts = await officeParts(bytes, format)
  const { SaxesParser } = await import('saxes')
  const out = output()
  const strings: string[] = []
  const hiddenSheets = new Set<string>()
  const relationTargets = new Map<string, string>()
  const relations = 'xl/_rels/workbook.xml.rels'
  const files = [...parts.keys()].sort((a, b) =>
    a === relations ? -1 : b === relations ? 1 : a.localeCompare(b, 'en', { numeric: true }),
  )
  for (const file of files) {
    if (hiddenSheets.has(file)) continue
    const shared = file === 'xl/sharedStrings.xml'
    let depth = 0,
      skip = 0,
      content = '',
      element = '',
      cell = '',
      hiddenRun = false
    const parser = new SaxesParser()
    parser.on('doctype', () => fail('document'))
    parser.on('opentag', (tag) => {
      if (++depth > 256) fail('size')
      if (skip) return
      const key = tag.name.split(':').at(-1)!
      const attrs = tag.attributes
      if (file === relations && key === 'Relationship' && attrs.Target && attrs.Id) {
        const match = /^(?:\/?xl\/)?(worksheets\/sheet\d+\.xml)$/.exec(attrs.Target)
        if (match) relationTargets.set(attrs.Id, 'xl/' + match[1])
      }
      if (file === 'xl/workbook.xml' && key === 'sheet' && attrs.state && attrs.state !== 'visible') {
        const target = relationTargets.get(attrs['r:id'])
        if (!target) fail('document')
        hiddenSheets.add(target)
      }
      if (
        (key === 'row' && ['1', 'true'].includes(attrs.hidden)) ||
        (key === 'sld' && ['0', 'false'].includes(attrs.show)) ||
        key === 'del' ||
        key === 'rPh'
      ) {
        skip = depth
        return
      }
      if (key === 'r') hiddenRun = false
      if (key === 'vanish' || key === 'webHidden') hiddenRun = true
      if (key === 'c' || key === 'si') {
        content = ''
        cell = attrs.t ?? ''
      }
      if (key === 't' || (key === 'v' && format === 'xlsx')) element = key
      if (key === 'br') out.add('\n')
      if (key === 'tab') out.add('\t')
    })
    function characters(value: string) {
      if (!skip && element && !hiddenRun) {
        if (format === 'xlsx') content += value
        else out.add(value)
      }
    }
    parser.on('text', characters)
    parser.on('cdata', characters)
    parser.on('closetag', (tag) => {
      const key = tag.name.split(':').at(-1)!
      if (skip) {
        if (skip === depth) skip = 0
        depth--
        return
      }
      depth--
      if (key === element) element = ''
      if (key === 'p' || key === 'row') out.add('\n')
      if (shared && key === 'si') {
        if (strings.length >= 100000) fail('size')
        strings.push(content)
      }
      if (key === 'c' && format === 'xlsx') {
        if (cell === 's') {
          if (!/^\d+$/.test(content) || Number(content) >= strings.length) fail('document')
          content = strings[Number(content)]
        }
        if (content) out.add(content + '\t')
      }
    })
    parser.write(decode(parts.get(file)!)).close()
    out.add('\n')
  }
  return out.finish()
}

async function parseDocument(bytes: Buffer, format: Format) {
  if (format === 'pdf') return pdfText(bytes)
  if (format === 'docx' || format === 'pptx' || format === 'xlsx') return officeText(bytes, format)
  if (format === 'html' || format === 'htm') return htmlText(bytes)
  const text = decode(bytes)
  if (
    /<(?:!doctype\s+html|html|script|style|iframe|template|body|[a-z][\w-]*\s[^>]{0,512}(?:hidden|style\s*=))\b/i.test(
      text,
    )
  )
    return htmlText(bytes)
  const out = output()
  out.add(text)
  return out.finish()
}

function message(e: unknown, fallback: keyof typeof errors) {
  return e instanceof Error && Object.values(errors).some((s) => s === e.message)
    ? e.message
    : errors[fallback]
}

// A separate process gives CPU-bound parsers a hard deadline. Its only input
// is the document on stdin; no parent environment, arbitrary paths or secrets.
if (import.meta.main && process.argv[2] === '--extract') {
  try {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) chunks.push(chunk)
    const text = await parseDocument(Buffer.concat(chunks), process.argv[3] as Format)
    process.stdout.write(JSON.stringify({ text }))
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: message(error, 'document') }))
  }
}

function isolated(bytes: Buffer, format: Format, signal: AbortSignal, company = false) {
  return new Promise<string>((resolveText, reject) => {
    const args = [
      '--permission',
      '--allow-fs-read=' + resolve(import.meta.dirname, '../node_modules'),
      '--allow-fs-read=' + resolve(import.meta.dirname, '../package.json'),
      '--allow-fs-read=' + import.meta.filename,
      '--allow-fs-read=' + resolve(import.meta.dirname, 'limits.ts'),
      '--max-old-space-size=128',
      '--disallow-code-generation-from-strings',
      import.meta.filename,
      '--extract',
      format,
      ...(company ? ['company'] : []),
    ]
    const child = execFile(
      process.execPath,
      args,
      {
        env: {},
        timeout: 10_000,
        killSignal: 'SIGKILL',
        signal,
        encoding: 'utf8',
        maxBuffer: company ? 6 * limits.company.pdfCharacters + 1024 : 512 * 1024,
      },
      (error, stdout) => {
        try {
          if (error) fail(error.killed ? 'time' : 'document')
          const result = JSON.parse(stdout)
          if (result.error) throw Error(result.error)
          if (
            typeof result.text !== 'string' ||
            !result.text ||
            result.text.length > (company ? limits.company.pdfCharacters : textLimit)
          )
            fail('document')
          resolveText(result.text)
        } catch (e) {
          reject(e)
        }
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(bytes)
  })
}

// Bound both buffered downloads and concurrent interpreters across requests.
let pending = 0
const parsers = new Set<Promise<void>>()
async function parseLimited(bytes: Buffer, format: Format, signal: AbortSignal, company = false) {
  while (parsers.size >= 2) await withSignal(Promise.race(parsers), signal)
  signal.throwIfAborted()
  const work = isolated(bytes, format, signal, company)
  const done = work.then(
    () => {},
    () => {},
  )
  parsers.add(done)
  return work.finally(() => parsers.delete(done))
}

export function isScannedPdf(error: unknown) {
  return error instanceof Error && error.message === errors.empty
}
export function companyPdfIssue(error: unknown) {
  if (isScannedPdf(error)) return 'PDFの文字を抽出できません。画像形式の可能性があります。'
  if (error instanceof Error) {
    if (error.message === errors.time) return 'PDFの解析が制限時間内に完了しませんでした。'
    if (Object.values(companyPdfErrors).some((reason) => reason === error.message)) return error.message
  }
  return 'PDFを解析できません。形式、容量、保護設定を確認してください。'
}
export async function extractCompanyPdf(bytes: Buffer, signal: AbortSignal) {
  if (bytes.length > limits.company.pdfMiB * 1024 * 1024) fail('pdfSize')
  return parseLimited(bytes, 'pdf', signal, true)
}

export async function extractSource(
  input: Input,
  signal: AbortSignal,
  analysis?: Analysis,
): Promise<ManualSource> {
  signal.throwIfAborted()
  if (pending >= 8) fail('busy')
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  let fallback: keyof typeof errors = 'url'
  pending++
  try {
    const { name, format, bytes, url } =
      'url' in input
        ? await fetchPublic(input.url, deadline)
        : { ...input, format: extension(input.name), url: undefined }
    fallback = 'document'
    if (!name?.trim() || name.length > 200 || /[\\/\p{Cc}\p{Cf}\p{Cs}]/u.test(name)) fail('format')
    if (!Buffer.isBuffer(bytes) || !bytes.length) fail('empty')
    if (bytes.length > fileLimit) fail('size')
    const ref = { name: name.trim(), ...(url ? { url } : {}) }
    let text = ''
    try {
      text = await parseLimited(bytes, format, deadline)
    } catch (error) {
      if (!analysis || format !== 'pdf' || !isScannedPdf(error)) throw error
      deadline.throwIfAborted()
      // A legacy OCR grant covers only PDFs with no extractable text.
      if (typeof analysis === 'function') {
        text = await analysis(bytes, signal)
        signal.throwIfAborted()
        if (text.length > textLimit) fail('length')
        return { ...ref, text }
      }
    }
    deadline.throwIfAborted()
    if (format !== 'pdf') return { ...ref, text }
    const local = text.replaceAll('\f', '\n').trim()
    if (!analysis || typeof analysis === 'function') return { ...ref, text: local }
    // Only the parent process plans a request. The isolated parser has no
    // service access and never receives credentials or the original filename.
    const { documentPlan, mergeDocumentText } = await import('./documentAnalysis.ts')
    const plan = documentPlan(text, name)
    if (!plan) return { ...ref, text: local }
    if (analysis === 'preview') return { ...ref, text: local, analysis: { ...plan, status: 'pending' } }
    try {
      deadline.throwIfAborted()
      const remote = await analysis.analyze(bytes, signal, plan)
      signal.throwIfAborted()
      if (!remote.trim()) fail('empty')
      if (remote.length > textLimit) fail('length')
      const merged = mergeDocumentText(text, remote, plan.model).replaceAll('\f', '\n').trim()
      if (!merged) fail('empty')
      if (merged.length > textLimit) fail('length')
      return { ...ref, text: merged, analysis: { ...plan, status: 'used' } }
    } catch (error) {
      signal.throwIfAborted()
      if (!local) throw error
      return { ...ref, text: local, analysis: { ...plan, status: 'failed' } }
    }
  } catch (e) {
    signal.throwIfAborted()
    if (deadline.aborted) fail('time')
    throw Error(message(e, fallback))
  } finally {
    pending--
  }
}

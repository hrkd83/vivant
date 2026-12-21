import type { ServerResponse } from 'node:http'
import { companyResearchTarget, researchServices } from './ai-config.ts'
import { limits } from './limits.ts'
import { crawlCompany } from './companyCrawl.ts'
import { documentReader, languageReader } from './companyServices.ts'
import { documentPlan, mergeDocumentText } from './documentAnalysis.ts'
import { extractCompanyPdf, isScannedPdf } from './narrativeSources.ts'
import { organizeCompany } from './narrativeImport.ts'
import { narrativeKeys, narrativeRules } from './narrative.ts'
import { ReadIssue, target } from './webTransport.ts'
import type { CompanyDocumentReport, CompanyPage, CompanyProgress, ResearchServices } from './schema.ts'

const topics = [
  /企業理念|存在意義|ミッション|パーパス|philosophy|mission|purpose/i,
  /ビジョン|ありたい姿|目指す|長期|中期|経営計画|戦略|vision|strateg/i,
  /バリュー|価値観|行動指針|行動規範|大切に|最優先|values|principles|priorit/i,
  /会社概要|沿革|創業|創立|設立|原点|歴史|事業内容|history|founded|established/i,
  /社長|代表|メッセージ|ご挨拶|投資家|株主|president|message|shareholders/i,
  /AI.{0,20}(?:利用|禁止|委任|権限)|人工知能|自動判断|human oversight/i,
]
const separator = '\n[…抜粋…]\n'

// Budget text, not just files. Give every source a turn before a long report
// gets a second excerpt. Return passages in reading order within each document.
export function excerpts(pages: CompanyPage[], phrases: string[] = []): CompanyPage[] {
  const groups = pages.map((page) => {
    const spans = []
    const text = page.text
    for (let from = 0; from < text.length;) {
      let end = Math.min(from + 1150, text.length)
      if (end < text.length) {
        const window = text.slice(from, end)
        const boundary = from + Math.max(window.lastIndexOf('\n'), window.lastIndexOf('。'))
        if (boundary > from + 700) end = boundary + 1
        else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
      }
      const body = text.slice(from, end)
      const score =
        topics.filter((re) => re.test(body)).length * 4 +
        (from === 0 ? 2 : 0) +
        Math.min(4, phrases.filter((term) => body.includes(term)).length)
      spans.push({ from, end, score })
      from = end
    }
    return {
      page,
      spans: spans.sort((a, b) => b.score - a.score || a.from - b.from),
      selected: [] as typeof spans,
    }
  })
  let left: number = limits.materials.characters
  for (let round = 0; left > 0; round++) {
    const candidates = groups
      .filter((g) => g.spans[round])
      .sort((a, b) => b.spans[round].score - a.spans[round].score)
    if (!candidates.length) break
    for (const { spans, selected } of candidates) {
      const span = spans[round]
      const length = span.end - span.from + (selected.length ? separator.length : 0)
      if (left >= length) {
        selected.push(span)
        left -= length
      }
    }
    if (left < 700) break
  }
  return groups.flatMap(({ page, selected }) => {
    const spans = selected.sort((a, b) => a.from - b.from)
    const text = spans
      .map(
        ({ from, end }, i) =>
          (i && spans[i - 1].end !== from ? separator : '') + page.text.slice(from, end),
      )
      .join('')
      .trim()
    return text ? [{ ...page, text }] : []
  })
}

type Request = {
  url: string
  model: string
  services?: ResearchServices
  ocr?: boolean
  documentAnalysis?: boolean
  language?: boolean
}
export function prepareCompanyImport(input: Request) {
  if (
    !input ||
    typeof input.url !== 'string' ||
    typeof input.model !== 'string' ||
    Object.keys(input).some(
      (k) => !['url', 'model', 'services', 'ocr', 'documentAnalysis', 'language'].includes(k),
    ) ||
    (input.ocr && input.documentAnalysis) ||
    [input.ocr, input.documentAnalysis, input.language].some(
      (value) => value !== undefined && typeof value !== 'boolean',
    )
  )
    throw Error()
  const url = target(input.url)
  if (url.search) throw Error()
  const model = companyResearchTarget()
  if (!model || model.id !== input.model) throw Error()
  const { services } = input
  if (services !== undefined) {
    const active = researchServices()
    if (
      !services ||
      typeof services !== 'object' ||
      Array.isArray(services) ||
      Object.keys(services).some((key) => key !== 'documents' && key !== 'language') ||
      [input.ocr, input.documentAnalysis, input.language].some((value) => value !== undefined) ||
      services.documents !== active.documents ||
      services.language !== active.language
    )
      throw Error()
  }
  // An older client consenting only to OCR must never upload a readable PDF.
  const automatic = !!services?.documents || input.documentAnalysis === true
  const read = input.ocr || automatic ? documentReader() : undefined
  const language = services?.language || input.language ? languageReader() : undefined
  return async (signal: AbortSignal, progress: (event: CompanyProgress) => void) => {
    const started = performance.now()
    let attempts = 0
    const processed = { read: 0, layout: 0 }
    const warnings: string[] = []
    async function pdf(bytes: Buffer, lifetime: AbortSignal, entry: CompanyDocumentReport) {
      let local: string | undefined
      let scanError: unknown
      try {
        local = await extractCompanyPdf(bytes, lifetime)
      } catch (error) {
        lifetime.throwIfAborted()
        if (!read || !isScannedPdf(error)) throw error
        scanError = error
      }
      if (!read || (!automatic && local)) return local!
      const plan = documentPlan(local, automatic ? entry.name : '')
      if (!plan) return local!
      if (attempts >= limits.company.ocrDocuments) {
        entry.analysis = { ...plan, status: 'limit' }
        if (local) return local
        throw scanError
      }
      attempts++
      try {
        const remote = await read(bytes, lifetime, plan)
        lifetime.throwIfAborted()
        const text = mergeDocumentText(local, remote, plan.model)
        if (!text.trim()) throw Error()
        processed[plan.model]++
        entry.analysis = { ...plan, status: 'used' }
        return text
      } catch {
        lifetime.throwIfAborted()
        entry.analysis = { ...plan, status: 'failed' }
        if (local) return local
        throw scanError
      }
    }
    const { pages, summary } = await crawlCompany(url.href, signal, progress, pdf)
    summary.modelName = model.name + ' (high)'
    signal.throwIfAborted()
    if (processed.read) summary.ocr = processed.read
    if (processed.layout) summary.layout = processed.layout
    if (attempts > processed.read + processed.layout)
      warnings.push(
        'Azureで解析できなかったPDFがあります。ローカルで読めた本文は残しました。資料ごとの結果を確認してください。',
      )
    if (summary.unreadablePdfs)
      warnings.push(
        '読み取れないPDFが' + summary.unreadablePdfs + '件あります。文字入りの資料を追加できます。',
      )
    function report(stage: 'organize' | 'refine') {
      const { discovered, read, pdfs, skipped, profile, plan } = summary
      progress({ discovered, read, pdfs, skipped, profile, plan, stage })
    }
    report('organize')
    let phrases: string[] = []
    if (language && pages.some((p) => p.text.length > 3000)) {
      try {
        const samples = excerpts(pages)
          .filter((s) => s.text.length > 1000)
          .sort((a, b) => b.text.length - a.text.length)
        phrases = await language(
          samples.map((s) => s.text),
          signal,
        )
        summary.language = true
      } catch {
        signal.throwIfAborted()
        warnings.push(
          'Azure Languageから重要語を取得できなかったため、本文の見出しとキーワードから抜粋しました。',
        )
      }
    }
    function authorize() {
      signal.throwIfAborted()
      const current = companyResearchTarget()
      if (current?.id !== model?.id || current?.binding !== model?.binding)
        throw new ReadIssue('整理先が変わりました。接続を確認して再度お試しください。')
    }
    summary.passes = 0
    try {
      const result = await organizeCompany(input.model, pages, signal, {
        phrases,
        authorize,
        board: true,
        onPass(pass) {
          summary.passes = pass
          if (pass > 1) report('refine')
        },
      })
      const { fields, sources, strategy } = result
      warnings.push(...result.warnings)
      summary.strategy = strategy
      for (const document of summary.documents ?? []) {
        if (document.status !== 'read') continue
        const ref = sources.find((s) => s.url === document.url)
        const used: string[] = narrativeKeys
          .filter((key) => ref?.quotes[key])
          .map((key) => narrativeRules[key].title)
        if (strategy.some((s) => s.url === document.url)) used.push('経営戦略')
        if (used.length) document.used = used
      }
      return { fields, sources, summary }
    } catch (error) {
      signal.throwIfAborted()
      warnings.push(
        error instanceof ReadIssue
          ? error.message
          : '分析を完了できませんでした。利用許可と取得資料を確認してください。',
      )
      return { fields: {}, sources: [], summary }
    } finally {
      if (warnings.length) summary.warnings = [...(summary.warnings ?? []), ...warnings]
      summary.durationMs = Math.round(performance.now() - started)
    }
  }
}

let running = false
export async function streamCompany(input: Request, signal: AbortSignal, res: ServerResponse) {
  function fail(status: number, error: string) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify({ error }))
  }
  if (running) return fail(409, 'ほかの企業サイトを読み取り中です。終了後にもう一度お試しください。')
  let run
  try {
    run = prepareCompanyImport(input)
  } catch {
    return fail(
      422,
      '公開HTTPSのURLと運用モデルの設定を確認してください。接続を変更した場合は画面を更新してください。',
    )
  }
  const send = (data: object) => {
    if (!res.destroyed) res.write(JSON.stringify(data) + '\n')
  }
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  })
  running = true
  const keepalive = setInterval(() => {
    if (!res.destroyed) res.write('\n')
  }, 15000)
  try {
    const result = await run(signal, (p) => send({ type: 'progress', ...p }))
    send({ type: 'result', ...result })
  } catch (error) {
    send({
      type: 'error',
      error:
        error instanceof ReadIssue
          ? error.message
          : '公開サイトの本文を読み取れませんでした。別のページや資料をお試しください。',
    })
  } finally {
    clearInterval(keepalive)
    running = false
    if (!res.destroyed) res.end()
  }
}

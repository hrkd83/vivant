import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, Globe, LoaderCircle, ScanText, X } from 'lucide-react'
import { limits } from '../server/limits'
import { narrativeKeys } from '../server/narrative'
import type {
  CompanyProgress,
  CompanyResearch,
  CompanySummary,
  Dashboard,
  NarrativeFields,
  NarrativeSource,
  ResearchServices,
} from '../server/schema'
import { appCredentials } from './appRequest'
import { Proposals } from './NarrativeSources'
import { DocumentReport, ResearchPlan, ResearchSelection } from './CompanyResearch'
import './CompanySite.css'

type Result = {
  type: 'result'
  fields: Partial<NarrativeFields>
  sources: NarrativeSource[]
  summary: CompanySummary
}
type Event = Result | ({ type: 'progress' } & CompanyProgress) | { type: 'error'; error: string }
type Props = {
  data: Dashboard
  fields: NarrativeFields
  disabled: boolean
  setReading: (active: boolean) => void
  research?: CompanyResearch
  onResearch: (research?: CompanyResearch) => void
  onExtract: (fields: Result['fields'], sources: NarrativeSource[], url: string) => void
}
const stageNames = {
  discover: 'サイトマップとリンクを探索中',
  profile: '会社概要と公開情報から探索方針を検討中',
  collect: '関連ページとPDFを読み取り中',
  refine: '不足項目を別の資料で確認中',
  organize: '候補と出典を整理中',
}
const { documents, pdfMiB, sitemaps, entries, ocrDocuments, ocrPages } = limits.company
const count = (n: number) => n.toLocaleString('ja-JP')

async function collect(
  input: {
    url: string
    model: string
    services: ResearchServices
  },
  progress: (event: CompanyProgress) => void,
  signal: AbortSignal,
): Promise<Result> {
  const response = await fetch('/api/narrative/site', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: appCredentials(),
    headers: {
      'X-Vivant': 'local',
      'X-Vivant-External': 'confirmed',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(input),
    signal,
  })
  if (!response.ok || !response.body) {
    const error = (await response.json().catch(() => null))?.error
    throw Error(error || 'サイトを読み取れませんでした。URLと接続設定を確認してください。')
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      const lines = (buffer + (value ?? '')).split('\n')
      if (!done) buffer = lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const event: Event = JSON.parse(line)
        if (event.type === 'error') throw Error(event.error)
        if (event.type === 'progress') progress(event)
        if (event.type === 'result' && event.fields && event.summary && Array.isArray(event.sources))
          return event
      }
      if (done) throw Error('通信が途中で切れました。入力内容はそのままです。')
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function Coverage({ report }: { report: CompanyProgress | CompanySummary }) {
  return (
    <small className="site-coverage">
      {'sitemaps' in report && <span>サイトマップ {count(report.sitemaps)}件</span>}
      <span>検出 {count(report.discovered)}件</span>
      <span>
        読取 {count(report.read)}件（PDF {count(report.pdfs)}件）
      </span>
      {report.skipped > 0 && <span>スキップ {count(report.skipped)}件</span>}
      {'passes' in report && !!report.passes && <span>モデルでの整理 {report.passes}回</span>}
      {'durationMs' in report && !!report.durationMs && (
        <span>所要時間 {Math.ceil(report.durationMs / 1000)}秒</span>
      )}
    </small>
  )
}

export function CompanySite({
  data,
  fields,
  disabled,
  setReading,
  onExtract,
  research,
  onResearch,
}: Props) {
  const researchModel = data.setupOptions?.researchModel
  const services = data.setupOptions?.researchServices ?? {}
  const [initial] = useState(research)
  const [url, setUrl] = useState(initial?.url ?? '')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result & { url: string }>()
  const [progress, setProgress] = useState<CompanyProgress>()
  const operation = useRef<AbortController | null>(null)
  const panel = useRef<HTMLElement>(null)
  const busy = !!progress
  const summary = result?.summary
  const report = result
    ? {
        url: result.url,
        profile: result.summary.profile ?? [],
        strategy: result.summary.strategy ?? [],
      }
    : initial
  // The editor stays usable during a crawl. Merge against the latest typed
  // values and citations, never the snapshot from the original click.
  const apply = useRef(onExtract)
  useLayoutEffect(() => {
    apply.current = onExtract
  }, [onExtract])
  useEffect(() => () => operation.current?.abort(), [])

  async function scan() {
    if (!researchModel || disabled || operation.current) return
    const text = url.trim()
    const address = URL.canParse(text) && new URL(text)
    if (
      !address ||
      address.protocol !== 'https:' ||
      address.username ||
      address.password ||
      address.search
    ) {
      setError('ログイン情報や検索パラメーターを含まない、https:// から始まる公開URLを入力してください。')
      return
    }
    address.hash = ''
    const owner = new AbortController()
    operation.current = owner
    setError('')
    setReading(true)
    setProgress({ stage: 'discover', discovered: 0, read: 0, pdfs: 0, skipped: 0 })
    panel.current?.scrollIntoView({ block: 'start' })
    try {
      const response = await collect(
        {
          url: address.href,
          model: researchModel.id,
          services,
        },
        setProgress,
        owner.signal,
      )
      owner.signal.throwIfAborted()
      setResult({ ...response, url: address.href })
      apply.current(response.fields, response.sources, address.href)
    } catch (e) {
      setError(
        owner.signal.aborted
          ? '読み取りを中止しました。入力内容はそのままです。'
          : e instanceof Error && /[ぁ-んァ-ヶ一-龠]/.test(e.message)
            ? e.message
            : '応答を確認できませんでした。URLと接続先を確認してください。',
      )
    } finally {
      operation.current = null
      setReading(false)
      setProgress(undefined)
    }
  }

  return (
    <section className="company-site" aria-label="企業サイトから仮入力" ref={panel}>
      <h3>
        <Globe aria-hidden />
        企業サイトから仮入力
      </h3>
      <p>
        トップページのURLを入力してください。サイトマップと会社概要を手がかりに、事業や成長段階に合う資料を探し、空欄だけを補います。
      </p>
      <div className="site-inputs">
        <input
          aria-label="企業サイトのURL"
          placeholder="https://www.example.co.jp/"
          type="url"
          autoComplete="off"
          spellCheck={false}
          maxLength={2048}
          value={url}
          disabled={busy}
          onChange={(e) => {
            setUrl(e.target.value)
            setError('')
          }}
        />
        {busy ? (
          <button className="secondary" type="button" onClick={() => operation.current?.abort()}>
            <X aria-hidden />
            読み取りを中止
          </button>
        ) : (
          <button
            className="primary"
            type="button"
            disabled={disabled || !researchModel || !url.trim()}
            onClick={scan}
          >
            <ScanText aria-hidden />
            サイトから仮入力
          </button>
        )}
      </div>
      {researchModel ? (
        <div className="site-analysis">
          <small>
            経営ボードの{researchModel.name}（推論強度 {researchModel.effort}）で分析します。
            公開資料の抜粋を最大2回送信します。利用料が発生します。
          </small>
          {services.documents && (
            <small>
              PDFはまずローカルで読み、文字認識にはRead、表や段組みにはLayoutを自動で使います。
              必要な場合のみAzure Document Intelligenceに原本全体を最大{ocrDocuments}件送信し、 各文書の先頭
              {ocrPages}ページ以内を解析します。
            </small>
          )}
          {services.language && (
            <small>長い資料は抜粋をAzure Languageに送り、重要な語句を抽出します。</small>
          )}
        </div>
      ) : (
        <small>
          企業調査には経営ボードのモデルが必要です。
          <a href="#setup" target="_blank" rel="noopener">
            セットアップで接続を確認
          </a>
        </small>
      )}
      <details className="site-scope">
        <summary>読み取り範囲（最大{documents}件）</summary>
        <small>
          同じサイトの公開HTTPSページを対象に、サイトマップ（最大{sitemaps}ファイル、計{count(entries)}
          件）とリンクを調べます。サイトの巡回ルールに従い、関連性の高いページとPDF（1件{pdfMiB}{' '}
          MiBまで）を優先し、最大{documents}件の取得を試みます。
        </small>
      </details>
      {progress && (
        <div className="site-report" role="status">
          <h3>
            <LoaderCircle aria-hidden />
            {stageNames[progress.stage]}
          </h3>
          <Coverage report={progress} />
          <ResearchPlan report={progress} />
          {progress.current && <small className="site-path">{progress.current}</small>}
        </div>
      )}
      {error && (
        <p className="site-issue" role="alert">
          {error}
        </p>
      )}
      {!busy && summary && result && (
        <div className="site-report">
          <div role="status">
            <h3>
              <CheckCircle2 aria-hidden />
              {Object.keys(result.fields).length}項目の候補を整理しました
            </h3>
            <Coverage report={summary} />
            {summary.modelName && <small>仮入力に使ったモデル　{summary.modelName}</small>}
            {summary.partial && (
              <small>一部のページは読み取っていません。未確定の項目はハヤトの質問に答えて補えます。</small>
            )}
            {!!(summary.ocr || summary.layout) && (
              <small>
                Azure Document Intelligence　Read {summary.ocr ?? 0}件、Layout {summary.layout ?? 0}件
              </small>
            )}
            {summary.language && <small>重要な語句の抽出にAzure Languageを使用しました。</small>}
            {!!summary.unreadablePdfs && (
              <small className="site-issue">
                PDF {summary.unreadablePdfs}件から文字を読み取れませんでした。
              </small>
            )}
            {summary.warnings?.map((text, i) => (
              <small className="site-issue" key={i}>
                {text}
              </small>
            ))}
          </div>
          <ResearchPlan report={summary} />
          <DocumentReport summary={summary} />
          <details>
            <summary>サイトの候補と出典を確認</summary>
            <Proposals
              result={result}
              onExtract={
                narrativeKeys.some((key) => result.fields[key] && !fields[key].trim())
                  ? (values, items) => onExtract(values, items, result.url)
                  : undefined
              }
            />
          </details>
        </div>
      )}
      {!busy && report && (
        <ResearchSelection key={report.url} candidates={report} selected={research} change={onResearch} />
      )}
    </section>
  )
}

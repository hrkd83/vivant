import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, Globe, LoaderCircle, ScanText, X } from 'lucide-react'
import { serviceOperations } from '../server/azureServices'
import { limits } from '../server/limits'
import { narrativeKeys } from '../server/narrative'
import type {
  CompanyProgress,
  CompanySummary,
  Dashboard,
  NarrativeFields,
  NarrativeSource,
} from '../server/schema'
import { appCredentials } from './appRequest'
import { Proposals } from './NarrativeSources'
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
  onExtract: (fields: Result['fields'], sources: NarrativeSource[]) => void
}
const stageNames = {
  discover: 'サイトマップとリンクを探索中',
  collect: '関連ページとPDFを読み取り中',
  organize: '候補と出典を整理中',
}
const { documents, pdfMiB, sitemaps, entries, ocrDocuments, ocrPages } = limits.company
const count = (n: number) => n.toLocaleString('ja-JP')

async function collect(
  input: { url: string; model: string; ocr?: boolean; language?: boolean },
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
    </small>
  )
}

export function CompanySite({ data, fields, disabled, setReading, onExtract }: Props) {
  const models = data.endpoints.filter((ep) => ep.protocol === 'LLM')
  const preferred =
    data.setupOptions?.activeExecution ?? data.state.setup?.execution ?? data.defaults?.secretary
  const [model, select] = useState(
    () => models.find((ep) => ep.id === preferred)?.id ?? models[0]?.id ?? '',
  )
  const selected = models.find((ep) => ep.id === model)
  const available = (id: string) =>
    data.modelPlugins?.find((p) => p.id === id && p.status === 'enabled' && !p.reason)
  const documentRead = available(serviceOperations.read.id)
  const language = available(serviceOperations.language.id)
  const [useOcr, toggleOcr] = useState(false)
  const [useLanguage, toggleLanguage] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result>()
  const [progress, setProgress] = useState<CompanyProgress>()
  const operation = useRef<AbortController | null>(null)
  const panel = useRef<HTMLElement>(null)
  const busy = !!progress
  const summary = result?.summary
  // The editor stays usable during a crawl. Merge against the latest typed
  // values and citations, never the snapshot from the original click.
  const apply = useRef(onExtract)
  useLayoutEffect(() => {
    apply.current = onExtract
  }, [onExtract])
  useEffect(() => () => operation.current?.abort(), [])

  async function scan() {
    if (!selected || disabled || operation.current) return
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
    setResult(undefined)
    setReading(true)
    setProgress({ stage: 'discover', discovered: 0, read: 0, pdfs: 0, skipped: 0 })
    panel.current?.scrollIntoView({ block: 'start' })
    try {
      const response = await collect(
        {
          url: address.href,
          model: selected.id,
          ...(documentRead && useOcr && { ocr: true }),
          ...(language && useLanguage && { language: true }),
        },
        setProgress,
        owner.signal,
      )
      owner.signal.throwIfAborted()
      setResult(response)
      apply.current(response.fields, response.sources)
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
        トップページから会社概要・沿革・代表メッセージ・IR資料を探し、空欄だけを補います。登録前に出典を確認できます。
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
            setResult(undefined)
          }}
        />
        <select
          aria-label="候補の整理に使うモデル"
          value={selected?.id ?? ''}
          disabled={busy || !models.length}
          onChange={(e) => select(e.target.value)}
        >
          {!selected && <option value="">モデルを選択</option>}
          {models.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {busy ? (
          <button className="secondary" type="button" onClick={() => operation.current?.abort()}>
            <X aria-hidden />
            読み取りを中止
          </button>
        ) : (
          <button
            className="primary"
            type="button"
            disabled={disabled || !selected || !url.trim()}
            onClick={scan}
          >
            <ScanText aria-hidden />
            サイトから仮入力
          </button>
        )}
      </div>
      {(documentRead || language) && (
        <div className="site-options">
          {documentRead && (
            <label className="narrative-option">
              <input
                type="checkbox"
                disabled={busy}
                checked={useOcr}
                onChange={(e) => toggleOcr(e.target.checked)}
              />
              <span>
                スキャンPDFにOCRを使う
                {useOcr && (
                  <small>
                    文字を抽出できないPDFを{documentRead.name}に送信し、最大{ocrDocuments}件、各{ocrPages}
                    ページまで読み取ります。
                  </small>
                )}
              </span>
            </label>
          )}
          {language && (
            <label className="narrative-option">
              <input
                type="checkbox"
                disabled={busy}
                checked={useLanguage}
                onChange={(e) => toggleLanguage(e.target.checked)}
              />
              <span>
                重要な語句を抽出する
                {useLanguage && (
                  <small>本文の一部を{language.name}に送信し、長い資料から関連する箇所を選びます。</small>
                )}
              </span>
            </label>
          )}
        </div>
      )}
      {selected ? (
        <small>
          公開資料の抜粋を{selected.name}に送信します。選択したモデルとサービスの利用料が発生します。
        </small>
      ) : (
        <small>
          {models.length ? (
            '整理するテキストモデルを選んでください。'
          ) : (
            <>
              自動入力にはテキストモデルが必要です。
              <a
                href={data.state.setup && !data.state.setup.completedAt ? '#setup' : '#connections'}
                target="_blank"
                rel="noopener"
              >
                接続を設定
              </a>
            </>
          )}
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
          {progress.current && <small className="site-path">{progress.current}</small>}
        </div>
      )}
      {error && (
        <p className="site-issue" role="alert">
          {error}
        </p>
      )}
      {summary && result && (
        <div className="site-report">
          <div role="status">
            <h3>
              <CheckCircle2 aria-hidden />
              {Object.keys(result.fields).length}項目の候補を整理しました
            </h3>
            <Coverage report={summary} />
            {summary.partial && (
              <small>
                一部のページは読み取っていません。足りない情報は資料の追加や直接入力で補ってください。
              </small>
            )}
            {!!summary.ocr && <small>OCRでPDFを{summary.ocr}件読み取りました。</small>}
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
          <details>
            <summary>サイトの候補と出典を確認</summary>
            <Proposals
              result={result}
              onExtract={
                narrativeKeys.some((key) => result.fields[key] && !fields[key].trim())
                  ? onExtract
                  : undefined
              }
            />
          </details>
        </div>
      )}
    </section>
  )
}

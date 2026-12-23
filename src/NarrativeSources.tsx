import { limits } from '../server/limits'
import { serviceOperations } from '../server/azureServices'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpenText, ExternalLink, FileUp, Globe, Layers3, X } from 'lucide-react'
import type { Dashboard, NarrativeFields, NarrativeSource } from '../server/schema'
import type { ManualSource } from '../server/narrativeSources'
import { narrativeKeys, narrativeRules } from '../server/narrative'
import { appCredentials } from './appRequest'
import './NarrativeSources.css'

type Extract = Omit<ManualSource, 'analysis'>
type Item = {
  id: string
  included: boolean
  source: Extract
  analysis?: ManualSource['analysis']
  pending?: File
}
type Organized = { fields: Partial<NarrativeFields>; sources: NarrativeSource[] }
type Props = {
  data: Dashboard
  onExtract: (fields: Partial<NarrativeFields>, sources: NarrativeSource[]) => void
}
const formats = '.pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.html'
const { characters: limit, files: maximum, fileMiB } = limits.materials
const count = (n: number) => n.toLocaleString('ja-JP')

async function request<T>(
  route: 'extract' | 'organize',
  input: File | { url: string } | { sources: Extract[]; model: string },
  signal: AbortSignal,
  analysis?: 'preview' | 'confirmed',
) {
  const file = input instanceof File ? input : undefined
  const response = await fetch('/api/narrative/' + route, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: appCredentials(),
    headers: {
      'X-Vivant': 'local',
      'Content-Type': file ? 'application/octet-stream' : 'application/json',
      ...(file && { 'X-Vivant-Filename': encodeURIComponent(file.name) }),
      ...((route === 'organize' || analysis === 'confirmed') && { 'X-Vivant-External': 'confirmed' }),
      ...(analysis && { 'X-Vivant-Document-Analysis': analysis }),
    },
    body: file ?? JSON.stringify(input),
    signal,
  })
  const result = await response.json()
  if (!response.ok)
    throw Error(typeof result?.error === 'string' ? result.error : '資料を処理できませんでした。')
  return result as T
}

function errorMessage(error: unknown) {
  return error instanceof Error && /[ぁ-んァ-ヶ一-龠]/.test(error.message)
    ? error.message
    : '応答を確認できません。再送はしていません。'
}

export function SourceLink({
  source,
  page,
}: {
  source: Pick<NarrativeSource, 'name' | 'url' | 'kind'>
  page?: number
}) {
  const { url, kind, name } = source
  const target = url && URL.canParse(url) && new URL(url)
  if (!target || target.protocol !== 'https:' || target.username || target.password) return <>{name}</>
  if (page) target.hash = 'page=' + page
  return (
    <a
      className="narrative-source-link"
      href={target.href}
      target="_blank"
      rel="noopener noreferrer"
      title={target.href}
    >
      {kind === 'pdf' && <b>PDF</b>}
      <span>{name}</span>
      {page && <b>{page}ページ</b>}
      <ExternalLink aria-hidden />
    </a>
  )
}

export function Proposals({ result, onExtract }: { result: Organized; onExtract?: Props['onExtract'] }) {
  const ready = narrativeKeys.filter((key) => result.fields[key]?.trim())
  const unavailable = narrativeKeys.filter((key) => !ready.includes(key))
  return (
    <section className="source-proposals" aria-label="整理結果と根拠">
      <h3>整理結果と根拠</h3>
      {!ready.length && <p>資料から候補を抽出できませんでした。資料の内容や選択を確認してください。</p>}
      {ready.map((key) => (
        <div key={key}>
          <strong>{narrativeRules[key].title}</strong>
          <p>{result.fields[key]}</p>
          {result.sources
            .filter((s) => s.quotes[key])
            .map((source, i) => (
              <blockquote key={i}>
                <small>
                  <SourceLink source={source} page={source.pages?.[key]} />
                </small>
                {source.quotes[key]}
              </blockquote>
            ))}
        </div>
      ))}
      {!!unavailable.length && (
        <small>
          資料から確認できなかった項目　{unavailable.map((key) => narrativeRules[key].title).join('、')}
        </small>
      )}
      {!!ready.length && onExtract && (
        <>
          <small>
            根拠と内容を確認してから反映してください。直接入力した内容を残し、空欄だけを補います。登録前に修正できます。
          </small>
          <button
            className="primary"
            type="button"
            onClick={() => onExtract(result.fields, result.sources)}
          >
            空欄に反映して確認 <ArrowRight />
          </button>
        </>
      )}
    </section>
  )
}

export function NarrativeSources({ data, onExtract }: Props) {
  const documentRead = data.modelPlugins?.find(
    (plugin) => plugin.id === serviceOperations.read.id && plugin.status === 'enabled' && !plugin.reason,
  )
  const models = data.endpoints.filter((ep) => ep.protocol === 'LLM')
  const [selection, select] = useState('')
  const legacyModel =
    models.find((ep) => ep.id === (selection || data.defaults?.secretary)) ??
    (!selection ? models[0] : undefined)
  const research = data.setupOptions?.researchModel
  const selected = data.state.setup ? research : legacyModel
  const [url, setUrl] = useState('')
  const [items, update] = useState<Item[]>([])
  const [result, setResult] = useState<Organized>()
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const operation = useRef<AbortController | null>(null)
  useEffect(() => () => operation.current?.abort(), [])
  const chosen = items.filter((it) => it.included).map((it) => it.source)
  const length = chosen.reduce((total, s) => total + s.text.length, 0)
  const valid = !!chosen.length && length <= limit && chosen.every((s) => s.text.trim())
  const busy = !!progress
  const full = items.length >= maximum
  function change(next: Item[]) {
    setError('')
    setResult(undefined)
    update(next)
  }
  async function run(task: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return
    const owner = new AbortController()
    operation.current = owner
    setError('')
    try {
      await task(owner.signal)
    } catch (e) {
      setError(owner.signal.aborted ? '処理を中止しました。' : errorMessage(e))
    } finally {
      operation.current = null
      setProgress('')
    }
  }
  function importSources(inputs: (File | { url: string })[]) {
    if (!inputs.length) return
    if (inputs.length + items.length > maximum) return setError('取り込める資料はURLを含めて5件までです。')
    void run(async (signal) => {
      setResult(undefined)
      const issues: string[] = []
      for (const [index, input] of inputs.entries()) {
        signal.throwIfAborted()
        setProgress('資料を読み取り中　' + (index + 1) + ' / ' + inputs.length)
        try {
          if (input instanceof File) {
            if (input.name.length > 200) throw Error('ファイル名を200文字以内にしてください。')
            if (!formats.split(',').some((ext) => input.name.toLowerCase().endsWith(ext)))
              throw Error('対応形式のファイルを選択してください。')
            if (input.size > fileMiB * 1024 * 1024)
              throw Error(`ファイルを${fileMiB} MiB以内にしてください。`)
          } else {
            const address = URL.canParse(input.url) && new URL(input.url)
            if (!address || address.protocol !== 'https:' || address.username || address.password)
              throw Error('認証が不要な公開HTTPSのURLを指定してください。')
          }
          const mode = !documentRead
            ? undefined
            : input instanceof File
              ? /\.pdf$/i.test(input.name)
                ? 'preview'
                : undefined
              : 'confirmed'
          const raw = await request<ManualSource>('extract', input, signal, mode)
          signal.throwIfAborted()
          const pending = input instanceof File && raw?.analysis?.status === 'pending' ? input : undefined
          if (!raw?.text?.trim() && !pending) throw Error('読み取れるテキストがありません。')
          const item = {
            id: crypto.randomUUID(),
            included: !pending,
            source: { name: raw.name, url: raw.url, text: raw.text },
            analysis: raw.analysis,
            pending,
          }
          update((previous) => [...previous, item])
          if (!(input instanceof File)) setUrl('')
        } catch (e) {
          signal.throwIfAborted()
          issues.push((input instanceof File ? input.name : 'URL') + '　' + errorMessage(e))
        }
      }
      setError(issues.join('\n'))
    })
  }
  function supplement(item: Item) {
    const file = item.pending
    if (!file || !documentRead) return
    void run(async (signal) => {
      setProgress('PDFの読み取り中　' + file.name)
      const raw = await request<ManualSource>('extract', file, signal, 'confirmed')
      signal.throwIfAborted()
      if (!raw?.text?.trim()) throw Error('読み取れるテキストがありません。')
      change(
        items.map((current) =>
          current === item
            ? {
                ...item,
                included: true,
                source: { ...item.source, text: raw.text },
                analysis: raw.analysis,
                pending: undefined,
              }
            : current,
        ),
      )
    })
  }
  function keepLocal(item: Item) {
    if (!item.source.text) return change(items.filter((i) => i !== item))
    change(
      items.map((i) =>
        i === item ? { ...i, included: true, analysis: undefined, pending: undefined } : i,
      ),
    )
  }
  function organize() {
    if (!valid || !selected) return
    void run(async (signal) => {
      setResult(undefined)
      setProgress('資料から企業の原則を整理中…')
      const response = await request<Organized>('organize', { sources: chosen, model: selected.id }, signal)
      signal.throwIfAborted()
      if (!response?.fields || !Array.isArray(response.sources))
        throw Error('整理結果を確認できませんでした。')
      setResult(response)
    })
  }
  return (
    <section className="narrative-sources" aria-label="関連資料から入力">
      <header>
        <h3>
          <Layers3 />
          資料を取り込む
        </h3>
        <small>
          URLを含めて最大{maximum}
          件。取り込んだ本文を確認・編集してから、整理する資料を選べます。
        </small>
      </header>
      <div className="source-inputs">
        <div>
          <label className="source-upload" aria-disabled={busy || full}>
            <FileUp />
            ファイルを選択
            <input
              type="file"
              aria-label="企業の資料"
              accept={formats}
              multiple
              disabled={busy || full}
              onChange={(e) => {
                importSources(Array.from(e.currentTarget.files ?? []))
                e.currentTarget.value = ''
              }}
            />
          </label>
          <small>
            {documentRead ? 'PDF' : 'テキスト層のあるPDF'}、DOCX、PPTX、XLSX、TXT、MD、CSV、HTML。1件
            {fileMiB} MiBまで。
          </small>
          {documentRead && (
            <small>
              選択したPDFはまずVIVANT内で読み取ります。補完が必要な場合だけ、原本を送信する前に確認します。
            </small>
          )}
        </div>
        <div>
          <div className="source-url">
            <input
              type="text"
              inputMode="url"
              maxLength={2048}
              aria-label="公開URL"
              placeholder="https://…"
              autoComplete="off"
              disabled={busy || full}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  if (url.trim()) importSources([{ url: url.trim() }])
                }
              }}
            />
            <button
              type="button"
              className="secondary"
              disabled={!url.trim() || busy || full}
              onClick={() => importSources([{ url: url.trim() }])}
            >
              <Globe />
              URLを取り込む
            </button>
          </div>
          <small>
            指定した公開HTTPSページを1件だけ取得します。認証情報や共有用トークンを含むURLは使わないでください。
          </small>
          {documentRead && (
            <small>
              公開PDFの補完が必要な場合、原本を{documentRead.name}に送信し、先頭{limits.company.ocrPages}
              ページ以内をReadまたはLayoutで解析します。利用料が発生します。
            </small>
          )}
        </div>
      </div>
      {!!items.length && (
        <>
          <div className="row wrap">
            <h3>
              <BookOpenText />
              本文のプレビュー
            </h3>
            <small>
              {items.length} / {maximum}件
            </small>
          </div>
          <small>
            整理に使う資料にチェックを入れ、不要な箇所を削除してください。元の資料は変更されません。
          </small>
          {items.map((item) => {
            const { source, analysis, pending } = item
            return (
              <div key={item.id} className="source-preview">
                <div>
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy || !!pending}
                      checked={item.included}
                      onChange={(e) =>
                        change(items.map((i) => (i === item ? { ...item, included: e.target.checked } : i)))
                      }
                    />
                    {source.name}
                  </label>
                  <small>{count(source.text.length)}文字</small>
                  <button
                    className="square"
                    type="button"
                    aria-label={source.name + 'を取り込みから外す'}
                    disabled={busy}
                    onClick={() => change(items.filter((i) => i !== item))}
                  >
                    <X />
                  </button>
                </div>
                {source.url && <small>{source.url}</small>}
                {analysis && (
                  <section className="source-analysis">
                    {pending ? (
                      <>
                        <small>
                          {source.text ? '表や文字を補完できます。' : '文字を抽出できませんでした。'}
                          PDFの原本をAzure Document Intelligenceに送信し、
                          {analysis.model === 'layout' ? 'Layout' : 'Read'}で指定ページ（{analysis.pages}
                          ）を解析できます。利用料が発生します。
                        </small>
                        <div className="row wrap">
                          {documentRead && (
                            <button
                              className="secondary"
                              type="button"
                              disabled={busy}
                              onClick={() => supplement(item)}
                            >
                              原本を送信して読み取る
                            </button>
                          )}
                          <button
                            className="link"
                            type="button"
                            disabled={busy}
                            onClick={() => keepLocal(item)}
                          >
                            {source.text ? '送信せずに本文を使う' : '送信せずに取り消す'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <small>
                        {analysis.model === 'layout' ? 'Layout' : 'Read'}（対象ページ {analysis.pages}）
                        {analysis.status === 'used'
                          ? 'で解析しました。'
                          : 'で補完できなかったため、VIVANT内で読み取った本文を残しました。'}
                      </small>
                    )}
                  </section>
                )}
                {(!pending || source.text) && (
                  <textarea
                    aria-label={source.name + 'の本文'}
                    rows={5}
                    spellCheck={false}
                    readOnly={busy || !!pending}
                    value={source.text}
                    onChange={(e) =>
                      change(
                        items.map((i) =>
                          i === item ? { ...item, source: { ...source, text: e.target.value } } : i,
                        ),
                      )
                    }
                  />
                )}
              </div>
            )
          })}
          <div className="source-organize">
            {!data.state.setup && (
              <label>
                整理に使うモデル
                <select
                  value={selected?.id ?? ''}
                  onChange={(e) => {
                    select(e.target.value)
                    setResult(undefined)
                    setError('')
                  }}
                  disabled={busy || !models.length}
                >
                  {!selected && <option value="">モデルを選択</option>}
                  {models.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <small>
              {chosen.length}件を選択中　{count(length)} / {count(limit)}文字
            </small>
            {selected ? (
              <p>
                選んだ資料の番号とプレビューの本文を
                {data.state.setup && research
                  ? `経営ボードと同じ${research.name}（推論強度 ${research.effort}）`
                  : selected.name}
                に送信して整理します。資料名とURLはVIVANTで出典に使います。モデルの利用料が発生します。
              </p>
            ) : data.state.setup ? (
              <p>
                本文のプレビューはこのまま確認できます。整理するには
                <a href="#setup" target="_blank" rel="noopener">
                  セットアップ
                </a>
                で経営ボードのモデルと接続を確認してください。
              </p>
            ) : (
              <p>
                プレビューはこのまま確認できます。自動で整理するには<a href="#connections">外部接続</a>
                でモデルを設定してください。
              </p>
            )}
            {length > limit && <small role="alert">本文を短くするか、選択を減らしてください。</small>}
            {!!chosen.length && chosen.some((source) => !source.text.trim()) && (
              <small role="alert">本文が空の資料を選択から外してください。</small>
            )}
            <button
              type="button"
              className="primary"
              disabled={!valid || !selected || busy}
              onClick={organize}
            >
              LLMで整理
            </button>
          </div>
        </>
      )}
      {busy && (
        <div role="status" className="row wrap">
          {progress}
          <button type="button" className="link" onClick={() => operation.current?.abort()}>
            中止
          </button>
        </div>
      )}
      {error && (
        <p className="note" role="alert">
          {error}
        </p>
      )}
      {result && <Proposals result={result} onExtract={onExtract} />}
    </section>
  )
}

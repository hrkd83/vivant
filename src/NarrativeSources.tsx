import { limits } from '../server/limits'
import { serviceOperations } from '../server/azureServices'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, BookOpenText, ExternalLink, FileUp, Globe, Layers3, X } from 'lucide-react'
import type { Dashboard, NarrativeFields, NarrativeSource } from '../server/schema'
import { narrativeKeys, narrativeRules } from '../server/narrative'
import { appCredentials } from './appRequest'
import './NarrativeSources.css'

type Extract = { name: string; url?: string; text: string }
type Item = { id: string; included: boolean; source: Extract }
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
  ocr = false,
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
      ...((route === 'organize' || ocr) && { 'X-Vivant-External': 'confirmed' }),
      ...(ocr && { 'X-Vivant-Ocr': 'confirmed' }),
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

export function SourceLink({ source }: { source: NarrativeSource }) {
  const { url, kind, name } = source
  const target = url && URL.canParse(url) && new URL(url)
  if (!target || target.protocol !== 'https:' || target.username || target.password) return <>{name}</>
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
                  <SourceLink source={source} />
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
  const [ocr, setOcr] = useState(false)
  const models = data.endpoints.filter((ep) => ep.protocol === 'LLM')
  const [selection, select] = useState('')
  const selected =
    models.find((ep) => ep.id === (selection || data.defaults?.secretary)) ??
    (!selection ? models[0] : undefined)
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
          const raw = await request<Extract>('extract', input, signal, !!documentRead && ocr)
          signal.throwIfAborted()
          if (!raw?.text?.trim()) throw Error('読み取れるテキストがありません。')
          const item = {
            id: crypto.randomUUID(),
            included: true,
            source: { name: raw.name, url: raw.url, text: raw.text },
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
      {documentRead && (
        <label className="narrative-option">
          <input type="checkbox" checked={ocr} disabled={busy} onChange={(e) => setOcr(e.target.checked)} />
          <span>
            スキャンPDFにOCRを使う
            <small>
              取り込み時に文字を抽出できないPDFを{documentRead.name}に送信し、先頭から
              {limits.company.ocrPages}ページまで読み取ります。利用料が発生します。
            </small>
          </span>
        </label>
      )}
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
            {documentRead && ocr ? 'PDF' : 'テキスト層のあるPDF'}、DOCX、PPTX、XLSX、TXT、MD、CSV、HTML。1件
            {fileMiB} MiBまで。
          </small>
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
            const { source } = item
            return (
              <div key={item.id} className="source-preview">
                <div>
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy}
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
                <textarea
                  aria-label={source.name + 'の本文'}
                  rows={5}
                  spellCheck={false}
                  readOnly={busy}
                  value={source.text}
                  onChange={(e) =>
                    change(
                      items.map((i) =>
                        i === item ? { ...item, source: { ...source, text: e.target.value } } : i,
                      ),
                    )
                  }
                />
              </div>
            )
          })}
          <div className="source-organize">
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
            <small>
              {chosen.length}件を選択中　{count(length)} / {count(limit)}文字
            </small>
            {selected ? (
              <p>
                選んだ資料の番号とプレビューの本文を{selected.name}
                に送信して整理します。資料名とURLはVivantで出典に使います。モデルの利用料が発生します。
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

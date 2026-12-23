import { useEffect, useId, useRef, useState } from 'react'
import {
  fileLimit,
  interactive,
  textLimits,
  translationCode,
  type InteractiveService,
} from '../server/azureServices'
import { requestURL, serviceURL } from '../server/pluginRoute'
import type { Dashboard, ModelPlugin } from '../server/schema'
import { appCredentials } from './appRequest'
import { ImmersiveReader } from './ImmersiveReader'
import './ServiceRunner.css'

type InputProps = { data: Dashboard; disabled: boolean; append: (text: string) => void }
type RunnerProps = Omit<InputProps, 'append'> & {
  plugin: ModelPlugin
  append?: InputProps['append']
  onRunning?: (running: boolean) => void
}
type Reader = { session: { subdomain: string; token: string }; text: string }
const images = ['image/png', 'image/jpeg']
const media = [
  ...images,
  'application/pdf',
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/ogg',
  'video/mp4',
]

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function ServiceInput({ data, disabled, append }: InputProps) {
  const [id, select] = useState('')
  const [running, setRunning] = useState(false)
  const services = data.modelPlugins?.filter(
    (p) => interactive(p.operation) && p.status === 'enabled' && !p.reason && p.connection,
  )
  const plugin = services?.find((p) => p.id === id) ?? services?.[0]
  if (!plugin) return null
  return (
    <details className="service-input">
      <summary>Azure AI サービスで入力を作成</summary>
      <label>
        サービス
        <select
          disabled={disabled || running}
          value={plugin.id}
          onChange={(event) => select(event.target.value)}
        >
          {services?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <small>{plugin.purpose}</small>
      <ServiceRunner
        data={data}
        plugin={plugin}
        disabled={disabled}
        onRunning={setRunning}
        append={append}
      />
    </details>
  )
}

export function ServiceRunner({ data, plugin, ...props }: RunnerProps) {
  const { operation, id, connection } = plugin
  if (!interactive(operation) || plugin.status !== 'enabled' || plugin.reason || !connection) return null
  const binding = data.state.modelGrants?.find((g) => g.enabled && g.id === id)?.binding
  const url = requestURL(connection.endpoint, operation, false, connection.serviceOptions)
  if (!binding || !url) return <small role="alert">接続設定を確認してください。</small>
  return (
    <RunControls key={binding} target={id} operation={operation} url={url} binding={binding} {...props} />
  )
}

function RunControls({
  operation,
  url,
  target,
  binding,
  disabled,
  onRunning,
  append,
}: Omit<RunnerProps, 'data' | 'plugin'> & {
  target: string
  operation: InteractiveService
  url: string
  binding: string
}) {
  const active = useRef<AbortController | null>(null)
  const languages = useId()
  const [running, setRunning] = useState(false)
  const [text, setText] = useState('')
  const [to, setTo] = useState('ja')
  const [image, setImage] = useState(false)
  const [file, setFile] = useState<File>()
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [reader, setReader] = useState<Reader>()
  const understanding = operation === 'contentUnderstanding'
  const safety = operation === 'contentSafety'
  const translate = operation === 'translator'
  const reading = operation === 'immersiveReader'
  const upload =
    understanding || operation === 'vision' || operation === 'customVision' || (safety && image)
  const types = understanding ? media : images
  const limit = upload ? 0 : textLimits[operation]
  const invalid = upload
    ? file && (!types.includes(file.type) || !file.size || file.size > fileLimit(operation))
      ? 'ファイル形式とサイズを確認してください。'
      : ''
    : [...text].length > limit
      ? limit + '文字以内で入力してください。'
      : translate && !translationCode.test(to)
        ? '翻訳先の言語コードを確認してください。'
        : ''
  const ready = !disabled && !running && !invalid && !!(upload ? file : text.trim())
  useEffect(
    () => () => {
      if (active.current) {
        active.current.abort()
        onRunning?.(false)
      }
    },
    [onRunning],
  )

  function clear() {
    setError('')
    setResult('')
  }
  async function run() {
    if (active.current || !ready) return
    const controller = new AbortController()
    active.current = controller
    setRunning(true)
    onRunning?.(true)
    clear()
    try {
      const input = reading
        ? {}
        : upload && file
          ? { mime: file.type, base64: await readFile(file) }
          : { text, ...(translate && { to }) }
      const response = await fetch('/api/azure-service/run', {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        credentials: appCredentials(),
        headers: {
          'Content-Type': 'application/json',
          'X-Vivant': 'local',
          'X-Vivant-External': 'confirmed',
        },
        body: JSON.stringify({ target, binding, input }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(190_000)]),
      })
      const reply = await response.json()
      if (controller.signal.aborted) return
      if (!response.ok || reply?.ok !== true) {
        if (typeof reply?.message !== 'string') throw Error()
        setError(reply.message)
      } else if (
        reading &&
        typeof reply.session?.token === 'string' &&
        reply.session.subdomain === new URL(url).hostname.split('.')[0]
      ) {
        setReader({ session: reply.session, text })
      } else if (!reading && typeof reply.result === 'string') setResult(reply.result)
      else throw Error()
    } catch {
      if (!controller.signal.aborted)
        setError('結果を取得できませんでした。通信状態と入力を確認してください。')
    } finally {
      active.current = null
      if (!controller.signal.aborted) {
        setRunning(false)
        onRunning?.(false)
      }
    }
  }

  return (
    <fieldset className="service-runner" disabled={disabled || running} onChange={clear}>
      <legend>{reading ? '読み上げ・読解支援' : 'サービスを実行'}</legend>
      {safety && (
        <label>
          入力の種類
          <select
            value={image ? 'image' : 'text'}
            onChange={(event) => {
              setImage(event.target.value === 'image')
              setFile(undefined)
            }}
          >
            <option value="text">テキスト</option>
            <option value="image">画像</option>
          </select>
        </label>
      )}
      {upload ? (
        <label>
          {understanding ? '画像・文書・音声・動画' : '画像'}
          <input
            type="file"
            accept={types.join(',')}
            onChange={(event) => setFile(event.target.files?.[0])}
          />
          <small>
            PNG・JPEG{understanding && '・PDF・WAV・MP3・Ogg（Opus）・MP4'}（{safety ? '4 MB' : '4 MiB'}{' '}
            まで）
          </small>
        </label>
      ) : (
        <label>
          {operation === 'foundryIQ' ? '質問' : translate ? '翻訳する文章' : '文章'}（
          {limit.toLocaleString('ja-JP')}文字まで）
          <textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
      )}
      {translate && (
        <label>
          翻訳先の言語コード
          <input
            list={languages}
            value={to}
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => setTo(event.target.value.trim())}
          />
          <datalist id={languages}>
            <option value="ja">日本語</option>
            <option value="en">英語</option>
            <option value="zh-Hans">中国語（簡体字）</option>
            <option value="ko">韓国語</option>
          </datalist>
        </label>
      )}
      <small>
        {reading
          ? '文章をブラウザーから閲覧画面に直接送信します。'
          : upload
            ? '選択したファイルを送信します。'
            : '入力した文章を送信します。'}
        利用料が発生する場合があります。
        <code className="service-url">{serviceURL(url, operation, file?.type, to)}</code>
      </small>
      <button type="button" className="secondary" disabled={!ready} onClick={run}>
        {running ? '実行中…' : reading ? '送信して閲覧画面を開く' : '送信して実行'}
      </button>
      {(invalid || error) && <small role="alert">{invalid || error}</small>}
      {result && (
        <>
          <div role="status" className="service-result">
            {result}
          </div>
          {append && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                append(result)
                setResult('')
              }}
            >
              入力に追加
            </button>
          )}
        </>
      )}
      {reader && <ImmersiveReader {...reader} onClose={() => setReader(undefined)} />}
    </fieldset>
  )
}

import { useEffect, useRef, useState } from 'react'
import { Download, FileAudio, ShieldAlert } from 'lucide-react'
import { limits } from '../server/limits'
import { isGatewayRoute } from '../server/pluginRoute'
import type { ExecutionPlan, ModelPlugin, Result, WorkAsset } from '../server/schema'
import { toolName } from './ExecutionModels'
import './WorkMedia.css'

export function useWorkAudio(plan?: ExecutionPlan, plugins?: ModelPlugin[]) {
  const required = !!plan?.steps.some((s) => s.tools?.some((tool) => tool.kind === 'stt'))
  const stt = plugins?.find((p) => p.id === 'speech:stt')
  const wav = !!stt?.connection && isGatewayRoute(stt.connection)
  const format = wav ? 'WAV（16 kHz・16 bit PCM・モノラル）' : 'Ogg Opus'
  const [file, choose] = useState<File>()
  const [ready, setReady] = useState<{ file: File; audio?: string; error?: string }>()
  const input = useRef<HTMLInputElement>(null)
  const current = required && file && file === ready?.file ? ready : undefined
  function clear() {
    if (input.current) input.current.value = ''
    choose(undefined)
    setReady(undefined)
  }
  useEffect(() => {
    if (!required) {
      clear()
      return
    }
    if (!file) return
    if (file.size > limits.materials.fileMiB * 1024 ** 2) {
      setReady({ file, error: 'ファイルのサイズが上限を超えています。' })
      return
    }
    const reader = new FileReader()
    reader.onerror = () =>
      setReady({ file, error: '音声を読み込めませんでした。もう一度選択してください。' })
    reader.onload = () => {
      const audio = String(reader.result).split(',')[1] ?? ''
      // The Opus identification packet starts immediately after the Ogg segment table.
      const header = atob(audio.slice(0, 400))
      const valid = wav
        ? header.startsWith('RIFF') && header.startsWith('WAVE', 8)
        : header.startsWith('OggS') && header.startsWith('OpusHead', 27 + header.charCodeAt(26))
      if (!valid) {
        setReady({ file, error: format + ' 形式の音声を選んでください。' })
        return
      }
      setReady({ file, audio })
    }
    reader.readAsDataURL(file)
    return () => reader.abort()
  }, [file, required, wav, format])
  return {
    required,
    clear,
    payload: current?.audio ? { audio: current.audio } : {},
    missing: required && !current?.audio,
    field: (busy: boolean, trial = false) =>
      required && (
        <div className="work-audio">
          <label>
            <span>
              <FileAudio aria-hidden />
              音声ファイル（必須）
            </span>
            <small>
              {format} 形式・最大 {limits.materials.fileMiB} MiB
            </small>
            <input
              ref={input}
              type="file"
              required
              accept={wav ? '.wav,audio/wav' : '.ogg,.opus,.oga,audio/ogg'}
              disabled={busy}
              onChange={(event) => {
                setReady(undefined)
                choose(event.currentTarget.files?.[0])
              }}
            />
          </label>
          {file && (
            <button type="button" className="link" disabled={busy} onClick={clear}>
              取り消す
            </button>
          )}
          {current?.error ? (
            <small role="alert">{current.error}</small>
          ) : (
            file && !current && <small role="status">音声を確認中…</small>
          )}
          <small>
            音声を Azure Speech STT に送り、文字起こしを業務に使います。
            {trial
              ? '音声は今回の試行で一時的に使います。'
              : '成功した実行の文字起こしは台帳に残り、直近の入力と音声は再試行用に保存されます。'}
          </small>
        </div>
      ),
  }
}

function MediaNotice() {
  return (
    <div className="work-media-notice">
      <ShieldAlert aria-hidden />
      <span>
        品質審査の対象はテキストです。画像・音声の自動検査はファイル形式に限るため、使う前に内容を確認してください。
      </span>
    </div>
  )
}

export function MediaReview({ plan }: { plan?: ExecutionPlan }) {
  return plan?.steps.some((s) => s.tools?.some(({ kind }) => kind === 'image' || kind === 'tts')) ? (
    <MediaNotice />
  ) : null
}

function AssetPreview({ asset, title, filename }: { asset: WorkAsset; title: string; filename: string }) {
  const [url, setUrl] = useState<string>()
  const image = asset.kind === 'image'
  const wav = !image && asset.mime === 'audio/wav'
  useEffect(() => {
    try {
      const raw = atob(asset.base64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      const url = URL.createObjectURL(
        new Blob([bytes], { type: image ? 'image/png' : wav ? 'audio/wav' : 'audio/ogg' }),
      )
      setUrl(url)
      return () => URL.revokeObjectURL(url)
    } catch {
      setUrl('')
    }
  }, [asset.base64, image, wav])
  return (
    <figure className="work-preview">
      <figcaption>
        <span>
          {title}
          <small>
            {toolName(asset.model)} · {image ? 'PNG' : wav ? 'WAV' : 'Ogg'}
          </small>
        </span>
        {url && (
          <a className="link" href={url} download={filename + (image ? '.png' : wav ? '.wav' : '.ogg')}>
            <Download aria-hidden />
            {image ? '画像' : '音声'}を保存
          </a>
        )}
      </figcaption>
      {url === '' ? (
        <small role="alert">ファイルを読み込めませんでした。</small>
      ) : (
        url &&
        (image ? (
          <img src={url} alt={title + 'の生成画像'} />
        ) : (
          <audio aria-label={title + 'の合成音声'} controls preload="metadata" src={url} />
        ))
      )}
    </figure>
  )
}

export function WorkOutputs({ result }: { result: Result }) {
  const files = result.steps.flatMap((step, i) =>
    (step.assets ?? []).map((asset, j) => {
      const number = step.stepNumber ?? i + 1
      const title =
        '工程 ' + number + '　' + step.role + (step.stepNumber ? '（実行順 ' + (i + 1) + '）' : '')
      const filename = 'vivant-' + result.at.replace(/[^0-9]/g, '') + '-' + (i + 1) + '-' + (j + 1)
      return <AssetPreview key={filename} asset={asset} title={title} filename={filename} />
    }),
  )
  return (
    <>
      {files.length > 0 && (
        <>
          <MediaNotice />
          {files}
        </>
      )}
      {result.steps.map(
        (step, i) =>
          step.transcript && (
            <details key={i}>
              <summary>
                音声の文字起こし　工程 {step.stepNumber ?? i + 1}　{step.role}
                {step.stepNumber && '（実行順 ' + (i + 1) + '）'}
              </summary>
              <p className="job-output">{step.transcript}</p>
            </details>
          ),
      )}
    </>
  )
}

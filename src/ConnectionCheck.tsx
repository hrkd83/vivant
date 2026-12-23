import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, PlugZap } from 'lucide-react'
import type { ModelRoute } from '../server/schema'
import { documentURL, serviceURL, type PluginOperation } from '../server/pluginRoute'
import { documentModels, interactive, serviceOperation, serviceOperations } from '../server/azureServices'
import { appCredentials } from './appRequest'

type Draft = { connection?: ModelRoute; deployment?: string; apiKey?: string }
type Result = { ok: boolean; message: string }

const purposes = {
  read: ['Read', '文字認識・OCR'],
  layout: ['Layout', '表・段組み'],
  invoice: ['Invoice', '請求書'],
} as const

export function DocumentModels({ registered }: { registered: boolean }) {
  return (
    <section className="plugin-document-models" aria-label="文書解析モデル">
      <b>{registered ? '登録済みの3モデル' : '一括登録する3モデル'}</b>
      <ul>
        {documentModels.map((id) => (
          <li key={id}>
            <b>{purposes[id][0]}</b>
            <small>{purposes[id][1]}</small>
          </li>
        ))}
      </ul>
      <small>接続先と認証情報は共通です。登録・有効化・無効化・解除は3モデルにまとめて反映されます。</small>
    </section>
  )
}

export function EndpointPreview({
  url,
  documents,
  operation,
}: {
  url: string
  documents?: boolean
  operation?: PluginOperation
}) {
  return (
    <div className="plugin-endpoint">
      <small>{interactive(operation) ? '接続確認のリクエスト先' : 'リクエスト先'}</small>
      {(documents
        ? documentModels.map((id) => documentURL(url, id))
        : [operation === 'translator' ? serviceURL(url, operation, undefined, 'en') : url]
      ).map((endpoint) => (
        <code key={endpoint}>
          <b>{operation === 'immersiveReader' ? 'GET' : 'POST'}</b> {endpoint}
        </code>
      ))}
    </div>
  )
}

export function ConnectionCheck({
  target,
  draft,
  disabled,
  onChecking,
  refresh,
}: {
  target: string
  draft?: () => Draft
  disabled: boolean
  onChecking: (checking: boolean) => void
  refresh?: () => Promise<void>
}) {
  const documents = target === serviceOperations.read.id
  const operation = serviceOperation(target)
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<Result>()
  useEffect(
    () => () => {
      if (active.current) {
        active.current.abort()
        onChecking(false)
      }
    },
    [onChecking],
  )

  async function check() {
    if (active.current || disabled) return
    const controller = new AbortController()
    active.current = controller
    onChecking(true)
    setResult(undefined)
    try {
      // Read a draft credential only on this explicit click. The saved route needs only its ID.
      const response = await fetch('/api/model-connection/check', {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        credentials: appCredentials(),
        headers: {
          'Content-Type': 'application/json',
          'X-Vivant': 'local',
          'X-Vivant-External': 'confirmed',
        },
        body: JSON.stringify({ target, ...draft?.(), ...(documents && { documentModel: 'all' }) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100_000)]),
      })
      const reply = await response.json()
      if (typeof reply?.ok !== 'boolean' || typeof reply.message !== 'string') throw new Error()
      if (!controller.signal.aborted) setResult({ ok: response.ok && reply.ok, message: reply.message })
      if (!draft && !controller.signal.aborted) await refresh?.()
    } catch {
      if (!controller.signal.aborted)
        setResult({ ok: false, message: '確認結果を取得できませんでした。通信状態を確認してください。' })
    } finally {
      active.current = null
      if (!controller.signal.aborted) onChecking(false)
    }
  }

  return (
    <div className="plugin-check">
      <div>
        <button type="button" className="secondary" disabled={disabled} onClick={check}>
          <PlugZap aria-hidden />
          {active.current ? '確認中…' : documents ? '3モデルの接続確認' : '接続確認'}
        </button>
        <small>
          {documents
            ? '各モデルにサンプル画像を1回ずつ送り、受付まで確認します。'
            : operation === 'immersiveReader'
              ? '専用の認証情報と閲覧画面の応答を確認します。'
              : operation === 'contentUnderstanding'
                ? 'サンプル画像の解析要求が受け付けられるか確認します。'
                : interactive(operation)
                  ? '確認用のサンプルをこのサービスに送信します。'
                  : '確認用のサンプルを接続先に送信します。'}
          利用料が発生する場合があります。
        </small>
      </div>
      {result && (
        <small
          className={result.ok ? 'plugin-saved' : 'plugin-warning'}
          role={result.ok ? 'status' : 'alert'}
        >
          {result.ok ? <Check aria-hidden /> : <CircleAlert aria-hidden />}
          {result.message}
        </small>
      )}
    </div>
  )
}

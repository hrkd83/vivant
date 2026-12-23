import { useEffect, useRef, useState } from 'react'
import { BookOpenText, ChevronRight, Database, LibraryBig, RefreshCw, X } from 'lucide-react'
import type { KnowledgeHealth } from '../server/knowledgeHealth'
import type { Dashboard } from '../server/schema'
import { appCredentials, readTimeout } from './appRequest'
import './KnowledgeHealth.css'

const time = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const date = (value?: string | null) => (value ? time.format(new Date(value)) : '記録なし')
const count = (value?: number | null) => (value == null ? '—' : value.toLocaleString('ja-JP') + ' 件')

function InternalStatus({ health }: { health: KnowledgeHealth }) {
  if (health.mode !== 'managed') {
    return (
      <p className="iq-notice">
        {
          {
            off: '配備設定で内部検索と自動同期を停止しています。既存の索引データは残ります。',
            invalid: '専用の検索先か利用範囲の設定が不正です。Azure の配備設定を確認してください。',
            unconfigured: '専用の検索先が未配備です。Azure の構成とアプリを最新版に更新してください。',
          }[health.mode]
        }
      </p>
    )
  }
  const { indexed, sync, delayed } = health
  const state = !sync
    ? '初回同期待ち'
    : sync.state === 'failed'
      ? '同期失敗'
      : delayed
        ? '同期遅延'
        : sync.state === 'running'
          ? '同期中'
          : '同期完了'
  return (
    <>
      <dl className="iq-metrics">
        <div>
          <dt>索引の読み取り</dt>
          <dd data-warn={indexed === null}>{indexed === null ? '確認失敗' : '正常'}</dd>
        </div>
        <div>
          <dt>索引の記録数</dt>
          <dd>{count(indexed)}</dd>
        </div>
        <div>
          <dt>自動同期</dt>
          <dd data-warn={delayed || sync?.state === 'failed'}>{state}</dd>
        </div>
      </dl>
      <dl className="iq-detail">
        <div>
          <dt>最終成功（日本時間）</dt>
          <dd>{date(sync?.lastSucceededAt)}</dd>
        </div>
        {sync && (
          <div>
            <dt>直近の開始</dt>
            <dd>{date(sync.startedAt)}</dd>
          </div>
        )}
        {sync?.state === 'succeeded' && (
          <div>
            <dt>直近の差分</dt>
            <dd>
              追加・更新 {count(sync.uploaded)}　削除 {count(sync.deleted)}
            </dd>
          </div>
        )}
        <div>
          <dt>検索を使う場面</dt>
          <dd>
            {[health.consultation && '文字・音声相談', health.workflow && '業務実行']
              .filter(Boolean)
              .join(' ／ ') || 'なし'}
          </dd>
        </div>
      </dl>
      {health.restricted && (
        <p className="iq-notice">
          配備設定により、指定された業務の決裁記録だけが対象です。手順と成果物は同期しません。
        </p>
      )}
      {indexed === null && (
        <p className="iq-notice">
          索引を読み取れません。初回構築の結果、ネットワーク、読み取り権限を確認してください。
        </p>
      )}
      {sync?.error ? (
        <p className="iq-notice">{sync.error}</p>
      ) : (
        delayed && (
          <p className="iq-notice">30分以上更新がありません。同期ジョブの実行履歴を確認してください。</p>
        )
      )}
      <small>
        確認日時　{date(health.checkedAt)} JST　・　索引への反映には時間がかかる場合があります。
      </small>
    </>
  )
}

export function KnowledgePanel({ data }: { data: Dashboard }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [health, setHealth] = useState<KnowledgeHealth>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const azure = data.runtime === 'azure'
  const external =
    data.knowledgeSearch === 'invalid'
      ? '設定を確認'
      : data.knowledgeSearch?.find((item) => item.label === '全社文書')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    if (!azure) return
    const lifetime = new AbortController()
    setLoading(true)
    setFailed(false)
    fetch('/api/knowledge-status', {
      headers: { 'X-Vivant': 'local' },
      cache: 'no-store',
      credentials: appCredentials(),
      redirect: 'error',
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(readTimeout)]),
    })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const result: KnowledgeHealth = await response.json()
        if (!lifetime.signal.aborted) setHealth(result)
      })
      .catch(() => {
        if (!lifetime.signal.aborted) setFailed(true)
      })
      .finally(() => {
        if (!lifetime.signal.aborted) setLoading(false)
      })
    return () => lifetime.abort()
  }, [attempt, azure])
  function close() {
    location.hash = 'home'
  }
  return (
    <dialog ref={dialog} aria-labelledby="iq-title" className="iq-panel" onCancel={close}>
      <header>
        <LibraryBig aria-hidden />
        <h2 id="iq-title">知識基盤</h2>
        {azure && (
          <button className="secondary" disabled={loading} onClick={() => setAttempt((n) => n + 1)}>
            <RefreshCw aria-hidden />
            {loading ? '確認中' : '状態を更新'}
          </button>
        )}
        <button className="square" aria-label="閉じる" onClick={close}>
          <X />
        </button>
      </header>
      <section aria-label="内部の業務知識">
        <h3>
          <Database aria-hidden />
          委託業務の知識<span>標準</span>
        </h3>
        <p>
          VIVANT 専用の Foundry IQ に15分ごとに同期します。検索結果は PostgreSQL
          の原本と照合してから使います。
        </p>
        <dl className="iq-scope">
          <div>
            <dt>全体相談でも参照</dt>
            <dd>承認済みの決裁要約</dd>
          </div>
          <div>
            <dt>同じ業務内で参照</dt>
            <dd>承認済みの工程・職務と、品質確認を通った成果物の抜粋（直近最大3件）</dd>
          </div>
        </dl>
        <div aria-live="polite" aria-busy={loading}>
          {!azure ? (
            <p className="iq-notice">
              Azure への配備後、ここで索引の読み取り状況、記録数、最終同期日時を確認できます。
            </p>
          ) : failed ? (
            <p className="iq-notice">状態を取得できませんでした。時間をおいて再度お試しください。</p>
          ) : health ? (
            <InternalStatus health={health} />
          ) : (
            <small>接続と同期履歴を確認しています…</small>
          )}
        </div>
      </section>
      <section aria-label="外部の全社文書">
        <h3>
          <BookOpenText aria-hidden />
          全社文書<span>任意</span>
        </h3>
        <p>
          規程や手順書など、全員に公開した文書を別のナレッジベースから検索します。VIVANT
          内部の業務知識には外部接続の登録は不要です。
        </p>
        <div className="iq-links">
          <small>
            {typeof external === 'string'
              ? external
              : !external
                ? '自動検索は未設定'
                : external.approved
                  ? '接続許可を確認済み'
                  : '接続許可を確認してください'}
          </small>
          <a href="#connections/knowledge">
            外部接続を開く <ChevronRight aria-hidden />
          </a>
        </div>
      </section>
    </dialog>
  )
}

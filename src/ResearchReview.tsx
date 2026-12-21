import { useEffect, useState } from 'react'
import type { CompanyNarrative, CompanyReview } from '../server/schema'
import { SourceLink } from './NarrativeSources'
import { appCredentials } from './appRequest'

// Review runs on this device only, while looking at the current registration.
// Store the version and timing preference, never the URL, quotes or results.
export function ResearchReview({ value }: { value: CompanyNarrative }) {
  const key = 'vivant.research.' + value.version + '.' + value.at
  const [enabled, enable] = useState(() => localStorage.getItem(key) !== null)
  const [result, update] = useState<CompanyReview>()
  const [request, start] = useState(0)
  const [error, fail] = useState(false)
  const [busy, wait] = useState(false)
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const signal = controller.signal
    update(undefined)
    wait(true)
    fail(false)
    fetch('/api/narrative/review', {
      signal,
      method: 'POST',
      credentials: appCredentials(),
      redirect: 'error',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Vivant': 'local',
        'X-Vivant-External': 'confirmed',
      },
      body: JSON.stringify({ version: value.version, at: value.at }),
    })
      .then(async (response) => {
        if (!response.ok) throw Error()
        const data: CompanyReview = await response.json()
        if (!signal.aborted) update(data)
      })
      .catch(() => {
        if (!signal.aborted) fail(true)
      })
      .finally(() => {
        if (!signal.aborted) wait(false)
      })
    return () => controller.abort()
  }, [request, value.version, value.at])
  useEffect(() => {
    if (!enabled) return
    function check() {
      const due = localStorage.getItem(key)
      if (!due || document.hidden || busy || Date.now() < Number(due)) return
      localStorage.setItem(key, String(Date.now() + 30 * 24 * 60 * 60 * 1000))
      start((n) => n + 1)
    }
    check()
    const timer = window.setInterval(check, 60000)
    return () => window.clearInterval(timer)
  }, [enabled, busy, key])
  const origin = new URL(value.research!.url).origin
  return (
    <section className="narrative-references">
      <h3>公開資料の更新確認</h3>
      <p>
        {origin}{' '}
        の出典を読み直し、原則と戦略の引用が今も掲載されているか調べます。生成AIモデルへの送信や登録内容の自動変更はありません。
      </p>
      <label className="narrative-option">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            const on = event.target.checked
            if (on) localStorage.setItem(key, String(Date.now() + 30 * 24 * 60 * 60 * 1000))
            else localStorage.removeItem(key)
            enable(on)
          }}
        />
        このブラウザで30日ごとに最新版を開いたときに確認する（この版のみ）
      </label>
      <button type="button" disabled={busy} onClick={() => start((n) => n + 1)}>
        {busy ? '確認中…' : '今すぐ引用を照合'}
      </button>
      {error && <p role="alert">確認できませんでした。最新版と接続先を確認してください。</p>}
      {result && (
        <div role="status">
          {result.items.length === 0 && <p>このサイトから採用した引用はありません。</p>}
          {result.items.map((item) => (
            <p key={item.url}>
              <SourceLink source={item} />　
              {item.status === 'same'
                ? '引用を確認'
                : item.status === 'changed'
                  ? '原文を再確認　' + item.fields.join('、')
                  : '取得できず未確認'}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}

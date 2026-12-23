import { useEffect, useState } from 'react'
import { Cable } from 'lucide-react'
import type { CopilotTarget } from '../server/copilotStudio.ts'
import { appCredentials, isContainerApp, readTimeout } from './appRequest'

type Directory = { targets: CopilotTarget[]; tenantId?: string; clientId?: string }
const endpoint = '/api/copilot-studio'
const options = () => ({
  credentials: appCredentials(),
  redirect: 'error' as const,
  headers: { 'X-Vivant': 'local' },
})

async function prepareSignIn({ tenantId, clientId }: Directory) {
  if (!tenantId || !clientId) throw Error()
  const { PublicClientApplication, BrowserCacheLocation } = await import('@azure/msal-browser')
  const auth = new PublicClientApplication({
    auth: {
      clientId,
      authority: 'https://login.microsoftonline.com/' + tenantId,
      redirectUri: location.origin + '/copilot-auth.html',
    },
    cache: { cacheLocation: BrowserCacheLocation.MemoryStorage },
  })
  await auth.initialize()
  return async () => {
    const { accessToken } = await auth.acquireTokenPopup({
      scopes: ['https://api.powerplatform.com/CopilotStudio.Copilots.Invoke'],
      prompt: 'select_account',
    })
    return accessToken
  }
}

export function CopilotStudio() {
  const [directory, setDirectory] = useState<Directory>()
  const [selected, select] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('')
  const [issue, setIssue] = useState('')
  const [signIn, setSignIn] = useState<() => Promise<string>>()
  const [authError, setAuthError] = useState(false)
  const target = directory?.targets.find((item) => item.id === selected)
  const delegated = target?.mode === 'delegated'
  useEffect(() => {
    if (!isContainerApp()) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(readTimeout)])
    void (async () => {
      try {
        const response = await fetch(endpoint, { ...options(), signal })
        if (!response.ok) throw Error()
        const data: Directory = await response.json()
        if (!controller.signal.aborted) setDirectory(data)
      } catch {
        if (!controller.signal.aborted) setIssue('Copilot Studio の登録先を取得できません。')
      }
    })()
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!directory || !delegated) return
    let cancelled = false
    setAuthError(false)
    prepareSignIn(directory).then(
      (sign) => {
        if (!cancelled) setSignIn(() => sign)
      },
      () => {
        if (!cancelled) setAuthError(true)
      },
    )
    return () => {
      cancelled = true
      setSignIn(undefined)
    }
  }, [directory, delegated])
  if (!directory?.targets.length) return issue ? <p role="alert">{issue}</p> : null

  async function send() {
    if (busy || !target || !text.trim() || (delegated && !signIn)) return
    setBusy(true)
    setIssue('')
    setAnswer('')
    let sent = false
    try {
      const userToken = delegated ? await signIn!() : undefined
      sent = true
      const response = await fetch(endpoint, {
        ...options(),
        method: 'POST',
        headers: {
          ...options().headers,
          'Content-Type': 'application/json',
          'X-Vivant-External': 'confirmed',
        },
        body: JSON.stringify({ id: target.id, mode: target.mode, text, userToken }),
        signal: AbortSignal.timeout(180_000),
      })
      const result = await response.json()
      if (response.ok && typeof result.answer === 'string') setAnswer(result.answer)
      else setIssue(result.error || '実行結果を確認できません。Copilot Studio の履歴を確認してください。')
    } catch {
      setIssue(
        sent
          ? '応答を確認できません。再送の前に Copilot Studio の履歴を確認してください。'
          : '本人のサインインを完了できません。依頼は送信していません。',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="surface stack" aria-label="Copilot Studio">
      <h2>
        <Cable aria-hidden /> Copilot Studio
      </h2>
      <p>
        登録済みのエージェントに、ここで入力した依頼文だけを送ります。会話や添付ファイルは引き継ぎません。
      </p>
      <label>
        依頼先と実行方法
        <select
          value={selected}
          disabled={busy}
          onChange={(event) => {
            select(event.target.value)
            setAnswer('')
            setText('')
            setIssue('')
          }}
        >
          <option value="">依頼先を選択</option>
          {directory.targets.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ・ {item.mode === 'delegated' ? '本人の権限' : 'サービスの権限'}（{item.id}）
            </option>
          ))}
        </select>
      </label>
      {target && (
        <>
          <small>
            {delegated
              ? 'VIVANT にログインした本人のアカウントで認証します。'
              : 'VIVANT のマネージド ID を使います。本人の権限は使用しません。'}{' '}
            送信すると、連携先の設定に従って業務操作が実行される場合があります。
          </small>
          <label>
            依頼文
            <textarea
              rows={4}
              maxLength={8000}
              value={text}
              disabled={busy}
              onChange={(event) => {
                setText(event.target.value)
                setIssue('')
                setAnswer('')
              }}
            />
          </label>
          {delegated && authError && <p role="alert">サインインの設定を確認してください。</p>}
          <div className="row">
            <button
              type="button"
              className="primary"
              onClick={() => void send()}
              disabled={busy || !text.trim() || (delegated && !signIn)}
            >
              {busy ? '処理中…' : delegated ? '本人認証して送信' : 'サービスの権限で送信'}
            </button>
          </div>
        </>
      )}
      {issue && <p role="alert">{issue}</p>}
      {answer && (
        <div role="status">
          <h3>{target?.name} からの回答</h3>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{answer}</p>
        </div>
      )}
    </section>
  )
}

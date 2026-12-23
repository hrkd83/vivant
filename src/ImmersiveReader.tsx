import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { requestURL } from '../server/pluginRoute'
import './ImmersiveReader.css'

type Props = {
  session: { subdomain: string; token: string }
  text: string
  onClose: () => void
}

// Microsoft Immersive Reader SDK 1.4 launch protocol. Keep both the text
// and credential out of the iframe URL and target the exact resource origin.
const options =
  '?exitCallback=ImmersiveReader-Exit&sdkPlatform=js&sdkVersion=1.4.0&cookiePolicy=disable&omkt=ja-JP'
const responsePrefix = 'ImmersiveReader-LaunchResponse:'

export function ImmersiveReader({ session, text, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const { subdomain, token } = session
  const url = requestURL('https://' + subdomain + '.cognitiveservices.azure.com', 'immersiveReader')

  useLayoutEffect(() => {
    const view = dialog.current!
    if (!view.open) view.showModal()
    if (!url) return
    const origin = new URL(url).origin
    const start = performance.now()
    const timeout = window.setTimeout(() => setStatus('error'), 30_000)
    let sent = false
    function receive(event: MessageEvent) {
      const reader = frame.current?.contentWindow
      if (!reader || event.source !== reader || event.origin !== origin || typeof event.data !== 'string')
        return
      if (event.data === 'ImmersiveReader-Exit') {
        view.close()
      } else if (!sent && event.data === 'ImmersiveReader-ReadyForContent') {
        sent = true
        reader.postMessage(
          JSON.stringify({
            messageType: 'Content',
            messageValue: {
              cogSvcsAccessToken: token,
              cogSvcsSubdomain: subdomain,
              request: { chunks: [{ content: text, mimeType: 'text/plain' }] },
              launchToPostMessageSentDurationInMs: Math.round(performance.now() - start),
              sendPreferences: false,
            },
          }),
          origin,
        )
      } else if (sent && event.data.startsWith(responsePrefix)) {
        window.clearTimeout(timeout)
        try {
          const response = JSON.parse(event.data.slice(responsePrefix.length))
          setStatus(response?.success === true ? 'ready' : 'error')
        } catch {
          setStatus('error')
        }
      }
    }
    window.addEventListener('message', receive)
    return () => {
      window.removeEventListener('message', receive)
      window.clearTimeout(timeout)
    }
  }, [url, subdomain, token, text])

  return createPortal(
    <dialog ref={dialog} className="immersive-reader" aria-label="Immersive Reader" onClose={onClose}>
      <header className="row">
        <h2>Immersive Reader</h2>
        <button
          type="button"
          className="square"
          aria-label="閉じる"
          onClick={() => dialog.current?.close()}
        >
          <X />
        </button>
      </header>
      {!url || status === 'error' ? (
        <p role="alert">読み上げ画面を開けません。接続先と専用アプリの利用権限を確認してください。</p>
      ) : (
        <>
          {status === 'loading' && <p role="status">読み上げ画面を開いています。</p>}
          <iframe
            ref={frame}
            src={url + options}
            title="読み上げ・読解支援"
            allow="autoplay"
            allowFullScreen
            referrerPolicy="no-referrer"
          />
        </>
      )}
    </dialog>,
    document.body,
  )
}

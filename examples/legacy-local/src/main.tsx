import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LayoutDashboard,
  History,
  Network,
  ShieldCheck,
  Newspaper,
  Pause,
  Play,
  RotateCcw,
  Check,
  ChevronLeft,
  CircleAlert,
  X,
  Database,
  ChevronRight,
  Building2,
  Clock3,
} from 'lucide-react'
import type { Dashboard, Command } from '../server/workflow.ts'
import { Workspace } from './Workspace'
import { Work } from './Work'
import { Organization } from './Organization'
import './style.css'

const demo = new URLSearchParams(location.search).get('demo') === '1'
const api = demo ? '/api/demo' : '/api'
const Cockpit = lazy(() => import('./Cockpit'))

const nav = [
  { id: 'home', title: '経営コックピット', short: 'ホーム', icon: LayoutDashboard },
  { id: 'pr', title: 'AIニュース広報', icon: Newspaper },
  { id: 'sec', title: '脅威の可視化', icon: ShieldCheck },
  { id: 'org', title: '組織の編成', icon: Network },
  { id: 'history', title: '操作履歴', icon: History },
]
export type Props = { data: Dashboard; busy: boolean; send: (cmd: Command) => Promise<boolean> }
const logo = (
  <span className="logo">
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
      <path d="M1 4H8L17 21L25 4H32L19 29H14Z" fill="#078469" />
      <path d="M11.5 4H21.5L16.5 14Z" fill="#4ecab1" />
    </svg>
    VIVANT
  </span>
)

function Journal({ data, busy, send }: Props) {
  return (
    <>
      <div className="spread narrow">
        <span>最新の80件まで表示　／　日本時間</span>
        {data.demo && (
          <button
            className="btn"
            disabled={busy || data.state.paused}
            onClick={() =>
              confirm(
                '組織の編集、取得したニュース、判断を演習開始時の状態に戻します。操作履歴は残ります。続けますか？',
              ) && send({ action: 'reset' })
            }
          >
            <RotateCcw />
            演習を初期化
          </button>
        )}
      </div>
      <div className="panel journal">
        {data.events.map((e) => {
          const type = data.state.articles.some((a) => a.id === e.target)
            ? 'pr'
            : data.state.incidents.some((c) => c.id === e.target)
              ? 'sec'
              : ''
          const row = (
            <>
              <span className="event-no">#{e.seq}</span>
              <time>
                {new Date(e.at).toLocaleString('ja-JP', {
                  timeZone: 'Asia/Tokyo',
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </time>
              <strong>{e.label}</strong>
              <span>{e.actor}</span>
              {type ? <ChevronRight size={15} /> : null}
            </>
          )
          return type ? (
            <a className="event" key={e.seq} href={'#' + type + '/' + e.target}>
              {row}
            </a>
          ) : (
            <div key={e.seq} className="event">
              {row}
            </div>
          )
        })}
      </div>
    </>
  )
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [route, setRoute] = useState(location.hash.slice(1))
  const [working, setWorking] = useState('')
  const [notice, setNotice] = useState({ text: '', error: false })
  const [offline, setOffline] = useState(false)
  const [clock, setClock] = useState(new Date())
  const lock = useRef(false)
  const [path, item] = route.split('/')
  const tab = nav.find((n) => n.id === path) ?? nav[0]
  const save = useCallback((next: Dashboard) => {
    setData((old) => (old && old.seq > next.seq ? old : next))
    setOffline(false)
  }, [])
  const refresh = useCallback(async () => {
    if (lock.current) return
    try {
      const r = await fetch(api + '/state', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
      if (!r.ok) throw Error()
      const next: Dashboard = await r.json()
      if (next.demo !== demo) throw Error()
      save(next)
    } catch {
      setOffline(true)
    }
  }, [save])
  useEffect(() => {
    const onNav = () => {
      setRoute(location.hash.slice(1))
      window.scrollTo(0, 0)
      void refresh()
    }
    const timer = setInterval(() => {
      setClock(new Date())
      if (!document.hidden) void refresh()
    }, 4000)
    window.addEventListener('hashchange', onNav)
    window.addEventListener('focus', refresh)
    void refresh()
    return () => {
      clearInterval(timer)
      window.removeEventListener('hashchange', onNav)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])
  useEffect(() => {
    if (notice.error || !notice.text) return
    const t = setTimeout(() => setNotice({ text: '', error: false }), 4000)
    return () => clearTimeout(t)
  }, [notice])
  useEffect(() => {
    document.title = (demo ? '演習 | ' : '') + tab.title + ' | VIVANT'
  }, [tab])
  if (!data)
    return (
      <div className="boot">
        {logo}
        {offline ? (
          <>
            <p>台帳に接続できませんでした。</p>
            <button className="btn" onClick={refresh}>
              再接続
            </button>
          </>
        ) : (
          <p>業務台帳を読み込み中…</p>
        )}
      </div>
    )
  const { state: s, seq } = data
  async function send(cmd: Command) {
    if (lock.current) return false
    lock.current = true
    setNotice({ text: '', error: false })
    setWorking(cmd.action)
    try {
      const r = await fetch(api + '/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local' },
        body: JSON.stringify({ ...cmd, requestId: crypto.randomUUID(), expectedSeq: seq }),
        signal: AbortSignal.timeout(40000),
      })
      const j = await r.json()
      if (!r.ok) throw Error(j.error || '操作に失敗しました。')
      save(j)
      if (cmd.action !== 'morning') setNotice({ text: j.events[0].label, error: false })
      if (cmd.action === 'reset') location.hash = 'home'
      if (cmd.action === 'collect' && j.state.articles.length > s.articles.length)
        location.hash = 'pr/' + j.state.articles[0].id
      return true
    } catch (e) {
      setNotice({
        text:
          e instanceof Error && /[ぁ-ん一-龠]/.test(e.message)
            ? e.message
            : '通信が中断されました。操作履歴で結果をご確認ください。',
        error: true,
      })
      return false
    } finally {
      lock.current = false
      setWorking('')
      void refresh()
    }
  }
  const busy = !!working || offline
  const props = { data, busy: busy || s.paused, send }
  const home = tab.id === 'home'
  const reset = data.events.find((e) => e.action === 'reset')?.seq
  return (
    <>
      <header className="mast">
        <div className="wrap headerline">
          <a href="#home" aria-label="VIVANT ホーム">
            {logo}
          </a>
          <nav>
            {nav.map((n) => (
              <a href={'#' + n.id} key={n.id} aria-current={tab === n ? 'page' : undefined}>
                <n.icon />
                {n.short || n.title}
              </a>
            ))}
          </nav>
          <div className="user">
            <span className="profile">
              <Building2 size={18} />
            </span>
            <span>
              <b>{s.company || '会社名未登録'}</b>
              <small>{demo ? '演習用の組織' : 'ローカル'}</small>
            </span>
          </div>
        </div>
      </header>
      <main className="wrap">
        {demo && (
          <div className="spread demo-notice">
            <span>演習用の組織・通知と定型回答を使用しています。AI社員は自律実行しません。</span>
            <a href="/#home">通常画面に戻る</a>
          </div>
        )}
        {!home && (
          <a href="#home" className="back">
            <ChevronLeft size={15} />
            経営コックピット
          </a>
        )}
        <div className="spread titlebar">
          <div className="inline">
            <h1>{tab.title}</h1>
            {home && (
              <span className={'tag ' + (offline || s.paused || demo ? 'warn' : 'local-tag')}>
                {offline ? '台帳未接続' : s.paused ? '停止中' : demo ? '演習モード' : 'ローカル'}
              </span>
            )}
          </div>
          <div className="inline">
            <span className="date">
              <Clock3 size={15} />
              {clock.toLocaleString('ja-JP', {
                month: 'long',
                day: 'numeric',
                weekday: 'short',
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Asia/Tokyo',
              })}{' '}
              JST
            </span>
            {demo && home && !s.paused && (
              <button
                disabled={busy}
                className="btn primary compact morning"
                title="公開RSSを取得して、演習用の通知を再集約します。外部への投稿・通知はありません。"
                onClick={() => send({ action: 'morning' })}
              >
                <Play />
                {working === 'morning' ? '2業務を実行中…' : '朝の業務を実行'}
              </button>
            )}
            {demo && (home || s.paused) && (
              <button
                disabled={busy}
                className={'btn compact ' + (s.paused ? 'primary' : '')}
                onClick={() => send({ action: s.paused ? 'resume' : 'pause' })}
              >
                {s.paused ? <Play /> : <Pause />}
                {s.paused ? '業務を再開' : '一時停止'}
              </button>
            )}
          </div>
        </div>
        {(offline || s.paused) && (
          <p className="alert">
            <CircleAlert size={18} />
            {offline
              ? '台帳の接続を確認中です。表示は最後に取得した内容です。'
              : '全業務を一時停止しています。保存済みの内容は閲覧できます。'}
          </p>
        )}
        {demo && home && s.lastRun && (
          <div className="run-result panel" role="status">
            <b>
              前回の実行　
              {new Date(s.lastRun.at).toLocaleString('ja-JP', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                timeZone: 'Asia/Tokyo',
              })}
            </b>
            <a href="#pr">
              {s.lastRun.newsOK ? <Check /> : <CircleAlert className="attention" />}
              {s.lastRun.news}
              <ChevronRight />
            </a>
            <a href="#sec">
              {s.lastRun.securityOK ? <Check /> : <CircleAlert className="attention" />}
              {s.lastRun.security}
              <ChevronRight />
            </a>
          </div>
        )}
        {home &&
          (demo ? (
            <Suspense fallback={<p>演習を読み込み中…</p>}>
              <Cockpit {...props} />
            </Suspense>
          ) : (
            <Workspace data={data} />
          ))}
        {['pr', 'sec'].includes(tab.id) && (
          <Work {...props} section={tab.id} item={item} working={working} />
        )}
        <div hidden={tab.id !== 'org'}>
          <Organization {...props} selectedId={tab.id === 'org' ? item : undefined} key={reset ?? 0} />
        </div>
        {tab.id === 'history' && <Journal {...props} />}
        <footer className="spread">
          <span className="inline">
            <Database size={14} />
            {offline ? '台帳未接続' : demo ? '演習用台帳' : 'ローカル台帳'}　#{seq}
            {working && '　·　処理中…'}
          </span>
          {demo ? (
            <span>架空の社内データを使用。外部への投稿・通知は行いません。</span>
          ) : (
            <span>外部への投稿・通知は行いません。</span>
          )}
        </footer>
      </main>
      {notice.text && (
        <div className={'toast ' + (notice.error ? 'error' : '')} role={notice.error ? 'alert' : 'status'}>
          {notice.error ? <CircleAlert /> : <Check />}
          <span>{notice.text}</span>
          <button aria-label="閉じる" onClick={() => setNotice({ text: '', error: false })}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)

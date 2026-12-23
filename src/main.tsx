import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  BookOpenText,
  BrainCircuit,
  Cable,
  LayoutDashboard,
  ClipboardCheck,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  Clock3,
  History,
  MessageCircle,
  Plug,
  X,
} from 'lucide-react'
import { type Command, type Dashboard } from '../server/schema'
import { previousProductName, productName } from '../server/productName.ts'
import { headquartersName } from '../server/headquarters'
import { Approvals } from './ApprovalCenter'
import { pendingApprovalCount } from './approvals'
import { Connections, Job, Tools, type Props } from './Studio'
import { Cockpit } from './Cockpit'
import { Narrative } from './Narrative'
import { KnowledgePanel } from './KnowledgeHealth'
import { Jobs } from './Jobs'
import { SetupWizard } from './SetupWizard'
import { BoardBlog } from './BoardBlog'
import { Liaison } from './Liaison'
import { threadIdFor } from '../server/threads'
import { selectedThread, threadHref, threadTitle } from './threadList'
import { dashboardInterval, watchActivity, type Activity } from './idle'
import { appCredentials, readTimeout } from './appRequest'
import { cancelCommand, commandName, submitCommand } from './commandRequest'
import manju from './manju.svg'
import wordmark from './vivant.svg'
import './style.css'
import './cockpit.css'
import './liaison.css'
import './threads.css'
import './Connections.css'

const nav = [
  ['home', '作戦室', LayoutDashboard],
  ['liaison', '連絡官', MessageCircle],
  ['jobs', '委託業務', ClipboardList],
  ['approvals', '承認一覧', ClipboardCheck],
  ['blog', '経営ブログ', BookOpenText],
  ['connections', '外部接続', Plug],
  ['history', '履歴', History],
] as const

function Brand() {
  return (
    <a className="brand" href="#home" aria-label="VIVANT ホーム">
      <img className="brand-manju" src={manju} alt="" width="32" height="32" />
      <img className="brand-wordmark" src={wordmark} alt="VIVANT" width="72" height="18" />
    </a>
  )
}
function Log({ data }: { data: Dashboard }) {
  return (
    <section className="surface list">
      {data.events.map((e) => {
        const job = data.state.assignments.find((j) => j.id === e.target)
        return (
          <div className="item" key={e.seq}>
            <Clock3 />
            <div>
              <b>{e.label}</b>
              <small>
                {new Date(e.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}　·　{e.actor === previousProductName ? productName : e.actor}
              </small>
              {job && (
                <a className="line" href={'#job/' + job.id}>
                  {job.title || job.brief}
                </a>
              )}
            </div>
            <small>#{e.seq}</small>
          </div>
        )
      })}
    </section>
  )
}
function StopCommand({
  id,
  name,
  report,
}: {
  id: string
  name: string
  report: (message: string) => void
}) {
  const [stopping, setStopping] = useState(false)
  async function cancel() {
    if (stopping) return
    setStopping(true)
    try {
      await cancelCommand(id)
    } catch (e) {
      setStopping(false)
      report(e instanceof Error && /[あ-龠]/.test(e.message) ? e.message : '中止を確認できませんでした。')
    }
  }
  return (
    <button type="button" onClick={cancel} disabled={stopping} aria-label={name + 'を中止'}>
      {stopping ? '中止中…' : '中止'}
    </button>
  )
}
function App() {
  const [hash, setHash] = useState(location.hash.slice(1))
  const [data, setData] = useState<Dashboard>()
  const [error, setError] = useState('')
  const [offline, setOffline] = useState(false)
  const [working, setWorking] = useState('')
  const lock = useRef(false)
  const chatLock = useRef(false)
  const [chatting, setChatting] = useState(false)
  const [accepted, setAccepted] = useState<{ id: string; name: string }[]>([])
  const [activityState, setActivityState] = useState<Activity>(() =>
    document.hidden ? 'hidden' : 'active',
  )
  const [calling, setCalling] = useState(false)
  const refreshing = useRef(false)
  const [route, id, subpage] = hash.split('/')
  const pendingSetup = !!data?.state.setup && !data.state.setup.completedAt
  const page = !route && pendingSetup ? 'setup' : route === 'secretary' ? 'liaison' : route
  useEffect(() => {
    if (page === 'setup' && !location.hash) {
      window.history.replaceState(null, '', '#setup')
      setHash('setup')
    }
  }, [page])
  // Bind history entries to a specific thread, including the first visit via
  // the menu. Back must restore that thread even after the last selection changes.
  const thread = page === 'liaison' && data ? selectedThread(data, id) : undefined
  useEffect(() => {
    if (thread && !id && location.hash === '#' + hash) {
      const stable = threadHref(thread.id)
      window.history.replaceState(null, '', stable)
      setHash(stable.slice(1))
    }
  }, [thread?.id, id, hash])
  const job = page === 'job' ? data?.state.assignments.find((j) => j.id === id) : undefined
  const section = page === 'job' ? 'jobs' : page === 'tools' ? 'connections' : page
  const active = nav.find((n) => n[0] === section) ?? nav[0]
  const connectionTitle = page === 'tools' ? 'ツール' : 'AIモデル'
  const pageTitle =
    page === 'setup'
      ? '初期設定'
      : active[0] === 'connections'
        ? connectionTitle + ' | 外部接続'
        : active[1]
  function save(d: Dashboard) {
    setData((old) => (old && old.seq > d.seq ? old : d))
    setOffline(false)
  }
  async function refresh() {
    if (refreshing.current) return
    refreshing.current = true
    try {
      const r = await fetch('/api/state', {
        cache: 'no-store',
        credentials: appCredentials(),
        redirect: 'error',
        signal: AbortSignal.timeout(readTimeout),
      })
      if (!r.ok) throw Error()
      const j = await r.json()
      if (!j.state?.assignments) throw Error()
      save(j)
    } catch {
      setOffline(true)
    } finally {
      refreshing.current = false
    }
  }
  useEffect(() => {
    function onHash() {
      setHash(location.hash.slice(1))
      window.scrollTo(0, 0)
      setError('')
    }
    window.addEventListener('hashchange', onHash)
    const stop = watchActivity(setActivityState)
    return () => {
      window.removeEventListener('hashchange', onHash)
      stop()
    }
  }, [])
  useEffect(() => {
    if (activityState === 'active') void refresh()
  }, [activityState])
  const observingAgents = [working, data?.state.active?.action].some((action) =>
    ['run', 'design', 'approve', 'trial', 'reviewBoard', 'reviewPortfolio', 'resolvePortfolio'].includes(
      action ?? '',
    ),
  )
  const processing =
    calling || chatting || !!working || (!offline && !!(data?.state.active || data?.state.concurrentChat))
  // Status checks already keep a long job awake. Refresh the full ledger
  // at the normal visible rate for agent changes, never twice in the background.
  const delay =
    accepted.length && activityState !== 'active'
      ? 0
      : dashboardInterval(activityState, processing, observingAgents)
  useEffect(() => {
    if (!delay) return
    let stopped = false
    let timer = window.setTimeout(poll, delay)
    async function poll() {
      if (!document.hidden || processing) await refresh()
      if (!stopped) timer = window.setTimeout(poll, delay)
    }
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [delay, processing])
  useEffect(() => {
    document.title = pageTitle + ' | VIVANT'
  }, [pageTitle])
  if (!data)
    return (
      <div className="blank">
        <Brand />
        {offline ? (
          <>
            <p role="alert">台帳に接続できません。接続が戻らない場合は再読み込みしてください。</p>
            <button onClick={refresh}>再接続</button>
          </>
        ) : (
          <span role="status">台帳を開いています…</span>
        )}
      </div>
    )
  const send: Props['send'] = async (cmd: Command, confirmation?: string | true) => {
    const chat = cmd.action === 'chat'
    if (
      chatLock.current ||
      (lock.current && !(chat && working === 'run')) ||
      (typeof confirmation === 'string' && !confirm(confirmation))
    )
      return false
    // A true flag indicates explicit delegation from a control with an inline disclosure.
    const external = chat || !!confirmation
    const requestId = crypto.randomUUID()
    if (chat) {
      chatLock.current = true
      setChatting(true)
    } else {
      lock.current = true
      setWorking(cmd.action)
    }
    setError('')
    try {
      const next = await submitCommand(cmd, data.seq, requestId, external, (name) => {
        setAccepted((current) => [...current, { id: requestId, name }])
      })
      save(next)
      if (cmd.action === 'newThread' && next.events[0]?.action === 'newThread') {
        location.hash = threadHref(next.events[0].target)
      }
      if (cmd.action === 'intake' && next.events[0]?.action === 'intake') {
        const registered = next.state.assignments.find((j) => j.id === next.events[0].target)
        if (registered && location.hash === '#' + hash)
          location.hash = threadHref(threadIdFor(next.state, registered)) + '/manage'
      }
      return true
    } catch (e) {
      setError(
        e instanceof Error && /[あ-龠]/.test(e.message)
          ? e.message
          : '応答を確認できませんでした。履歴で処理結果をご確認ください。',
      )
      return false
    } finally {
      setAccepted((current) => (current.length ? current.filter((item) => item.id !== requestId) : current))
      if (chat) {
        chatLock.current = false
        setChatting(false)
      } else {
        lock.current = false
        setWorking('')
      }
      void refresh()
    }
  }
  const associated = job ? selectedThread(data, threadIdFor(data.state, job)) : undefined
  const waiting = pendingApprovalCount(data)
  const activity = data.state.active
  const actor = activity?.agents?.find((a) => a.id === activity.agent)
  const actorName =
    actor?.name ??
    (actor &&
    (activity?.action === 'design' || activity?.action === 'nameTeam' || activity?.action === 'nameJob')
      ? headquartersName(actor.role)
      : undefined)
  const progress = new Map<string, { name?: string; label: string }>()
  if (activity) {
    const name = commandName(activity.action)
    const label =
      activity.review?.phase === 'voting'
        ? '経営ボード　' + activity.review.votes.length + ' / 5 名が投票済み'
        : actorName && actorName !== actor?.role
          ? `${actorName}（${actor?.role}）が処理中…`
          : activity.action === 'chat'
            ? 'AIハヤトが回答中…'
            : activity.role + 'の処理中…'
    progress.set(activity.id, { name, label })
  }
  if (data.state.concurrentChat) {
    progress.set(data.state.concurrentChat.id, { name: commandName('chat'), label: 'AIハヤトが回答中…' })
  }
  for (const { id, name } of accepted) {
    if (!progress.has(id)) progress.set(id, { name, label: name + 'の処理中…' })
  }
  const chatBusy =
    chatting ||
    offline ||
    !!data.state.concurrentChat ||
    (!!working && working !== 'run') ||
    (!!activity && activity.action !== 'run')
  const props = { data, busy: chatBusy || !!working || !!activity, chatBusy, send, refresh }
  const heading = (title: string, extra?: ReactNode) => (
    <div className="row title">
      <h1>{title}</h1>
      {extra}
    </div>
  )
  return (
    <div className="shell">
      <header className="mast">
        <Brand />
        <nav aria-label="メインメニュー">
          {nav.map(([key, title, Icon]) => (
            <a
              key={key}
              href={'#' + key}
              aria-current={page !== 'setup' && active[0] === key ? 'page' : undefined}
            >
              <Icon />
              <span>{title}</span>
              {key === 'approvals' && waiting > 0 && (
                <b className="approval-count" aria-label={waiting + '件の判断待ち'}>
                  {waiting}
                </b>
              )}
            </a>
          ))}
        </nav>
        <div className="local" data-offline={offline}>
          <i />
          {offline ? '台帳未接続' : data.runtime === 'azure' ? 'Azure' : 'ローカル'}
        </div>
      </header>
      <main
        className={
          page === 'setup'
            ? 'setup-main'
            : active[0] === 'home'
              ? 'home'
              : page === 'liaison'
                ? 'liaison-shell'
                : page === 'approvals'
                  ? 'approval-main'
                  : ''
        }
      >
        {offline && <p className="alert">台帳に再接続中です。最後に取得した内容を表示しています。</p>}
        {error && (
          <div className="alert" role="alert">
            <CircleAlert />
            {error}
            <button aria-label="閉じる" onClick={() => setError('')}>
              <X />
            </button>
          </div>
        )}
        {(progress.size > 0 || working) && (
          <div className="progress" role="status">
            {progress.size === 0 && '処理中…'}
            {Array.from(progress, ([id, { name, label }]) => (
              <div className="progress-item" key={id}>
                <span>{label}</span>
                {name && <StopCommand id={id} name={name} report={setError} />}
              </div>
            ))}
          </div>
        )}
        {page === 'setup' && <SetupWizard {...props} error={error} />}
        {active[0] === 'home' && page !== 'setup' && (
          <>
            <div className="company-access">
              <a className="company-step" data-setup={pendingSetup} href="#setup">
                {pendingSetup ? (
                  <>
                    <strong>初期設定を続ける</strong>
                    <span>利用モデルと企業の原則を確認して、自動運用を開始します。</span>
                  </>
                ) : (
                  '運用モデル'
                )}
                <ChevronRight />
              </a>
              {!pendingSetup && (
                <a className="company-step" data-setup={!data.state.narrative} href="#principles">
                  {data.state.narrative ? (
                    <>企業の原則　v{data.state.narrative.version}</>
                  ) : (
                    <>
                      <strong>最初に、企業の原則を登録</strong>
                      <span>資料や対話から、経営ボードの判断基準を作ります。</span>
                    </>
                  )}
                  <ChevronRight />
                </a>
              )}
              {!pendingSetup && (
                <a className="company-step" href="#knowledge" aria-haspopup="dialog">
                  知識基盤 <ChevronRight />
                </a>
              )}
            </div>
            {page === 'knowledge' && <KnowledgePanel data={data} />}
            <Narrative
              data={data}
              send={send}
              busy={props.busy}
              open={page === 'principles'}
              onClose={() => {
                location.hash = id === 'setup' ? 'setup' : 'home'
              }}
            />
            <Cockpit
              {...props}
              headquartersOpen={id === 'headquarters'}
              boardOpen={id === 'board'}
              rosterOpen={id === 'employees'}
              recordSeq={subpage && /^[1-9]\d{0,9}$/.test(subpage) ? Number(subpage) : undefined}
            />
          </>
        )}
        {active[0] === 'jobs' &&
          (page === 'job' && job ? (
            <>
              <a href="#jobs" className="backlink">
                委託業務 <ChevronRight /> 業務詳細
              </a>
              <Job
                key={job.id}
                {...props}
                job={job}
                threadHref={threadHref(associated!.id)}
                threadTitle={threadTitle(associated!)}
              />
            </>
          ) : page === 'job' ? (
            <section className="surface blank">
              {data.state.trash?.some((item) => item.job.id === id) ? (
                <>
                  <h2>この業務はごみ箱にあります</h2>
                  <a href="#jobs/trash">ごみ箱を開く</a>
                </>
              ) : (
                <>
                  <h2>業務が見つかりません</h2>
                  <a href="#jobs">委託業務に戻る</a>
                </>
              )}
            </section>
          ) : (
            <Jobs key={id ?? 'list'} {...props} trash={id === 'trash'} previous={id === 'previous'} />
          ))}
        {page === 'liaison' && (
          <Liaison
            {...props}
            activity={activityState}
            onCall={setCalling}
            thread={thread}
            requestedId={id}
            section={subpage}
          />
        )}
        {page === 'approvals' && <Approvals id={id} {...props} />}
        {page === 'blog' && <BoardBlog data={data} id={id} />}
        {active[0] === 'connections' && (
          <>
            <div className="row title connection-header">
              <h1>{connectionTitle}</h1>
              <nav aria-label="外部接続">
                <a href="#connections" aria-current={page === 'connections' ? 'page' : undefined}>
                  <BrainCircuit aria-hidden />
                  AIモデル
                </a>
                <a href="#tools" aria-current={page === 'tools' ? 'page' : undefined}>
                  <Cable aria-hidden />
                  ツール
                </a>
              </nav>
            </div>
            {page === 'tools' ? (
              <Tools {...props} />
            ) : (
              <Connections {...props} section={id} error={error} />
            )}
          </>
        )}
        {page === 'history' && (
          <>
            {heading('操作履歴', <small>最新80件・日本時間</small>)}
            <Log data={data} />
          </>
        )}
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)

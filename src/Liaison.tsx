import { useEffect, useRef, useState } from 'react'
import {
  AudioLines,
  ChevronRight,
  Headphones,
  MessageSquareText,
  Mic,
  PhoneOff,
  Radio,
  Send,
} from 'lucide-react'
import { formats } from '../server/schema'
import type { MemoryRef } from '../server/memoryTypes'
import { JobOperations, type Props } from './Studio'
import { threadIdFor, type Conversation } from '../server/threads'
import { ThreadBar, ThreadList } from './ThreadBar'
import { nextStep, tabs, type Tab } from './journey'
import { threadHref, threadTitle } from './threadList'
import { HayatoReply, MemoryLog, MemoryPanel, useConversation } from './ConversationMemory'
import { boardNotice } from './Board'
import { Handoff, HandoffWarning } from './Handoff'
import { useVoice } from './useVoice'
import { activeAgentCount } from './overview'
import { HayatoAvatar, HayatoPortrait } from './Hayato'
import { HayatoRuntime } from './HayatoRuntime'
import { CostOverview } from './Costs'
import type { Activity } from './idle'

type Voice = ReturnType<typeof useVoice>
type ConversationActivity = { activity: Activity; onCall: (active: boolean) => void }
const localTime = new Intl.DateTimeFormat('ja-JP', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
function duration(seconds: number) {
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map((n) => String(n).padStart(2, '0')).join(':')
}

function Captions({ voice, copy, shared }: { voice: Voice; copy: () => void; shared: boolean }) {
  const caption = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (caption.current) caption.current.scrollTop = caption.current.scrollHeight
  }, [voice.heard, voice.said])
  if ((!voice.said && !voice.heard) || (shared && !voice.mode)) return null
  return (
    <div className="captions">
      <div className="row wrap">
        <b>音声字幕</b>
        <small>{shared ? '会話の記憶に記録' : 'この画面のみ'}</small>
      </div>
      <div className="caption-lines" ref={caption}>
        {voice.heard && (
          <p>
            <b>入力</b>
            {voice.heard}
          </p>
        )}
        {voice.said && (
          <p>
            <b>AIハヤト</b>
            <HayatoReply text={voice.said} newTab />
          </p>
        )}
      </div>
      {!voice.mode && voice.heard && (
        <button className="link" onClick={copy}>
          入力字幕を相談文に追加
          <ChevronRight />
        </button>
      )}
    </div>
  )
}
// Unsent drafts never leave the tab, and never follow the user to another thread.
const unsent = new Map<string, string>()
export function Liaison({
  thread,
  requestedId,
  section,
  ...props
}: Props & ConversationActivity & { thread?: Conversation; requestedId?: string; section?: string }) {
  const { data } = props
  const inTrash =
    !thread &&
    requestedId &&
    data.state.trash?.some(({ job }) => threadIdFor(data.state, job) === requestedId)
  return (
    <div className="liaison">
      <div className="row liaison-head">
        <h1>連絡官</h1>
        <CostOverview data={data} job={thread?.job} compact />
        {data.hayato && <HayatoRuntime runtime={data.hayato} azure={data.runtime === 'azure'} />}
      </div>
      <div className="thread-layout">
        {thread ? (
          <ConversationView key={thread.id} {...props} thread={thread} section={section} />
        ) : (
          <>
            <ThreadList {...props} locked={false} />
            <section className="surface blank">
              <h2>
                {inTrash
                  ? '関連する業務はごみ箱にあります。'
                  : requestedId
                    ? '会話が見つかりません'
                    : '新しい会話を始めましょう'}
              </h2>
              {inTrash && <p>業務を復元すると、このスレッドから相談を続けられます。</p>}
              {(inTrash || (!requestedId && !!data.state.trash?.length)) && (
                <a href="#jobs/trash">ごみ箱を開く</a>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}

// Isolate the microphone, unsent drafts and model selection on every thread change.
function ConversationView({
  data,
  busy,
  chatBusy = busy,
  send,
  thread,
  section,
  activity,
  onCall,
}: Props & ConversationActivity & { thread: Conversation; section?: string }) {
  const { job, target, turns: history } = thread
  const archived = !!thread.meta?.archived || !!job?.supersededBy
  const [text, updateText] = useState(() => unsent.get(thread.id) ?? '')
  function setText(value: string) {
    if (value) unsent.set(thread.id, value)
    else unsent.delete(thread.id)
    updateText(value)
  }
  const models = data.endpoints.filter((e) => e.protocol === 'LLM')
  const [model, setModel] = useState(() => {
    const recent = data.threadActivity?.[thread.id]?.model ?? history.at(-1)?.model
    return models.find((m) => m.id === recent)?.id ?? data.defaults?.secretary ?? ''
  })
  const selected = models.find((ep) => ep.id === model)
  const voice = useVoice()
  const calling = voice.mode === 'mic'
  useEffect(() => {
    if (!calling) return
    onCall(true)
    return () => onCall(false)
  }, [calling, onCall])
  const memory = useConversation(
    selected?.id ?? '',
    target,
    data.seq,
    chatBusy,
    activity === 'active' || (calling && activity !== 'hidden'),
  )
  const canHandoff = !archived && !job?.approved && !job?.presetId
  const handoff = canHandoff && selected && memory.ref ? memory.view?.handoff : undefined
  const handoffStatus = memory.view?.handoffStatus
  const design = !job ? memory.view?.design : undefined
  const legacy = history.filter((t) => t.model === model && !t.remembered)
  const messages = memory.view?.entries ?? []
  const hasHistory = !!(messages.length || legacy.length)
  const [callRef, setCallRef] = useState<MemoryRef>()
  // A refreshed view (e.g. after clearing memory in another window) must
  // never redirect a live microphone session into a different conversation.
  const sameCall =
    callRef &&
    callRef.model === memory.ref?.model &&
    callRef.target === memory.ref.target &&
    callRef.epoch === memory.ref.epoch
  const [forgetting, setForgetting] = useState(false)
  const blockMemory = archived || (!!selected && (!memory.ref || memory.failed || forgetting))
  const pending = memory.saving.pending > 0
  useEffect(() => setForgetting(false), [memory.view?.epoch])

  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const withLedger = !!selected && selected.id === data.organization?.model
  const voiceLedger = withLedger && data.voice?.configured && data.organization?.voice
  const advisors = withLedger ? data.advisors?.join('・') : undefined
  const designNote =
    !job && withLedger && advisors
      ? '要件がそろうと、ハヤトが承認済みのモデルで業務と組織の設計を依頼します。'
      : ''
  const pendingChat = data.state.concurrentChat ?? data.state.active
  const advising = pendingChat?.target === (job?.id ?? target ?? 'secretary') && pendingChat.advising
  // Older shared turns kept their credit only in the snapshot.
  const legacyAdvice = new Map(
    history.flatMap((turn) =>
      turn.model === model && turn.advice ? [[turn.advice.session, turn.advice.label] as const] : [],
    ),
  )
  const retry = voice.retryAfterSeconds || data.voice?.retryAfterSeconds || 0
  const unavailable = archived || !!voice.mode || !data.voice?.configured || !!retry || chatBusy
  const draft = [text.trimEnd(), voice.heard.trim()].filter(Boolean).join('\n')
  const [sending, setSending] = useState(false)
  const [replies, setReplies] = useState(0)
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [history.length, messages.at(-1)?.id, sending, !!handoff])
  async function ask() {
    if (
      !selected ||
      !memory.ref ||
      blockMemory ||
      chatBusy ||
      !text.trim() ||
      sending ||
      (pending && !voice.mode)
    )
      return
    input.current?.focus({ preventScroll: true })
    setSending(true)
    try {
      if (await send({ action: 'chat', text, model, target, memoryEpoch: memory.ref.epoch })) {
        setText('')
        setReplies((count) => count + 1)
        memory.refresh()
      }
    } finally {
      setSending(false)
    }
  }
  const controls = { data, busy, send, thread, locked: !!voice.mode || pending || sending }
  const start = threadHref(thread.id)
  const step = job && !archived ? nextStep(job, data) : undefined
  const tab: Tab =
    archived || voice.mode
      ? 'chat'
      : step && section === 'manage'
        ? step.tab
        : section && Object.hasOwn(tabs, section) && (job || (section === 'design' && handoff))
          ? (section as Tab)
          : 'chat'
  const inDesign = tab === 'design' && !job
  const name = design?.process?.title || handoff?.brief
  function hrefFor(t: Tab) {
    return start + (t === 'chat' ? '' : '/' + t)
  }
  return (
    <>
      <ThreadList {...controls} />
      <div className="thread-active">
        <ThreadBar {...controls} draft={name} />
        {!archived && (job || handoff) && (
          <div className="journey">
            <nav aria-label="業務の表示" className="journey-nav">
              {(Object.keys(tabs) as Tab[])
                .filter((t) => job || t === 'chat' || t === 'design')
                .map((t) => (
                  <a
                    key={t}
                    href={voice.mode ? undefined : hrefFor(t)}
                    aria-current={t === tab ? 'page' : undefined}
                    aria-disabled={!!voice.mode}
                    data-next={step?.tab === t}
                  >
                    {tabs[t]}
                    {t === 'human' && step?.tab === t && <b>1</b>}
                  </a>
                ))}
            </nav>
            {step && (
              <div
                className="journey-next"
                data-live={!!step.live}
                data-hold={step.tab === 'human'}
                role="status"
              >
                <span>
                  <i />
                  {step.label}
                </span>
                {tab !== step.tab && !voice.mode && (
                  <a href={hrefFor(step.tab)}>
                    {tabs[step.tab]}を開く
                    <ChevronRight />
                  </a>
                )}
              </div>
            )}
          </div>
        )}
        {job && !archived && (
          <JobOperations
            key={job.id}
            data={data}
            busy={busy}
            send={send}
            job={job}
            tab={tab}
            href={start}
          />
        )}
        <div
          hidden={tab !== 'chat' && !inDesign}
          className={'channel-grid' + (handoff ? ' with-handoff' : '') + (inDesign ? ' preview-full' : '')}
        >
          <section className="panel voice-deck" aria-label="音声会話">
            <div className="signal-art">
              <div className="scope" aria-hidden="true" />
              <HayatoAvatar voice={voice} sending={sending} reply={replies} />
              <span className="callsign">HAYATO &nbsp; / &nbsp; AI</span>
              <div className="identity">
                <h2>AIハヤト</h2>
                <div className="signal" aria-hidden="true">
                  {Array.from({ length: 25 }, (_, i) => (
                    <i
                      key={i}
                      style={{
                        height:
                          3 + Math.min(1, voice.level * 4) * (5 + 19 * Math.sin(i * 2.63) ** 2) + 'px',
                      }}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="voice-console">
              <div className="row">
                <b>
                  <AudioLines />
                  音声会話
                </b>
                <small>
                  {voice.mode
                    ? duration(voice.elapsed)
                    : data.voice?.configured
                      ? [data.voice.name, 'WebRTC'].filter(Boolean).join(' · ')
                      : 'オフ'}
                </small>
              </div>
              <div role="status" id="voice-status" className="voice-status">
                {!data.voice?.configured ? (
                  <a href="#connections">外部接続で音声モデルを設定</a>
                ) : retry ? (
                  '利用制限中 · あと' + retry + '秒で再試行できます'
                ) : !voice.mode && !voiceLedger ? (
                  data.organization?.voice ? (
                    'ハヤト用のテキストモデルを選択してください。'
                  ) : (
                    <a href="#connections">外部接続で通話の利用設定を確認</a>
                  )
                ) : (
                  voice.status
                )}
              </div>
              {voice.mode === 'mic' && voice.expiresAt && (
                <small>接続先のセッション期限　{localTime.format(voice.expiresAt)}</small>
              )}
              {voice.mode === 'mic' && voice.advisorStatus && (
                <small className="advisor-credit" role="status">
                  {voice.advisorStatus}
                </small>
              )}
              {voice.mode ? (
                <button className="secondary stop" onClick={voice.stop}>
                  <PhoneOff />
                  {voice.mode === 'mic' ? '通話を終了' : '停止'}
                </button>
              ) : (
                <button
                  className="primary call"
                  aria-describedby="voice-status"
                  disabled={unavailable || pending || blockMemory || !voiceLedger}
                  onClick={() => {
                    setCallRef(memory.ref)
                    voice.start('mic', memory.ref && { ...memory.ref, onChange: memory.setSaving })
                  }}
                >
                  <Mic />
                  {hasHistory ? '続きから話す' : '音声を開始'}
                </button>
              )}
              {voice.needsPlay && (
                <button className="secondary" onClick={voice.resume}>
                  音声を再生
                </button>
              )}
              <div className="trial">
                <button
                  className="link"
                  disabled={unavailable}
                  onClick={() => {
                    setCallRef(undefined)
                    voice.start('preview')
                  }}
                >
                  <Headphones />
                  試聴
                </button>
                <button
                  className="link"
                  disabled={unavailable}
                  onClick={() => {
                    setCallRef(undefined)
                    voice.start('check')
                  }}
                >
                  <Radio />
                  接続テスト
                </button>
              </div>
              <small>
                {!data.voice?.configured ? (
                  selected ? (
                    '音声モデルが未設定です。テキストで相談できます。'
                  ) : (
                    '音声モデルが未設定です。テキストモデルを選ぶと、文字で相談できます。'
                  )
                ) : selected && voiceLedger ? (
                  <>
                    ハヤトは業務一覧を台帳から直接答えられます。相談に応じて{selected.name}で記憶と業務記録を確認し、
                    {advisors ? '必要に応じて専門担当に相談します。' : '回答します。'}
                    音声モデルが会話を続けながら、ハヤトの確認結果を伝えます。マイク音声と確認結果を送信します。
                    字幕はVivantの台帳に保存し、{selected.name}で要約します。
                    {!archived && !job?.approved && '引き継ぎの要件も通話中に整理します。'}
                  </>
                ) : (
                  '通話にはハヤト用に承認された音声接続とテキストモデルの選択が必要です。'
                )}
                {data.voice?.configured &&
                  '通話中は無音でも有料です。試聴・接続テストは記憶を使わず、録音済みの質問を送ります（有料）。'}
              </small>
              <Captions
                voice={voice}
                shared={!!callRef && !memory.saving.error}
                copy={() => {
                  setText(draft)
                  input.current?.focus()
                }}
              />
            </div>
          </section>
          <section className="panel text-deck" aria-label="テキスト会話">
            <div className="chat-header row wrap">
              <h2>
                <MessageSquareText />
                会話
              </h2>
              <select
                aria-label="外部モデル"
                value={selected?.id ?? ''}
                disabled={!models.length || chatBusy || !!voice.mode || pending || sending}
                onChange={(e) => setModel(e.target.value)}
              >
                <option value="">{models.length ? 'モデルを選択' : 'モデル未設定'}</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {formats[m.format ?? 'chat']}
                  </option>
                ))}
              </select>
            </div>
            {selected && (
              <MemoryPanel
                key={JSON.stringify([model, target, memory.view?.epoch])}
                memory={memory}
                threadName={threadTitle(
                  thread,
                  handoff?.brief,
                  data.threadActivity?.[thread.id]?.firstText,
                )}
                legacyAdvice={legacyAdvice}
                linked={!!job}
                hasHistory={hasHistory}
                modelName={selected.name}
                busy={archived || busy || !!voice.mode || forgetting}
                retry={voice.retryMemory}
                forget={async () => {
                  if (!memory.ref) return false
                  setForgetting(true)
                  const ok = await send({
                    action: 'forget',
                    model,
                    target,
                    memoryEpoch: memory.ref.epoch,
                  })
                  if (!ok) setForgetting(false)
                  else setText('')
                  memory.refresh()
                  return ok
                }}
              />
            )}
            {selected && canHandoff && !handoff && handoffStatus === 'failed' && (
              <HandoffWarning retry={memory.retryHandoff} />
            )}
            <div className="chat-log" ref={log} role="log" aria-label="連絡官との会話履歴">
              {!hasHistory && !sending && (
                <div className="chat-empty">
                  <span>
                    <MessageSquareText />
                  </span>
                  <h3>
                    {archived
                      ? 'この会話にはまだ記録がありません。'
                      : job
                        ? 'この仕事で、気になるところはありますか？'
                        : thread.id === 'general'
                          ? '組織のどこが気になりますか？'
                          : '今日は何から話しましょうか？'}
                  </h3>
                  <p>
                    {archived
                      ? ''
                      : thread.id === 'general' && !job && withLedger
                        ? '複数の業務の進み具合や、各チームで起きていることをまとめて聞けます。'
                        : job?.presetId
                          ? 'この定例業務の目的や工程、審議の状況を一緒に確認できます。'
                          : job?.approved || !selected
                            ? '気になるところから、一緒に確認しましょう。'
                            : job
                              ? 'この仕事の進め方を教えてください。会話しながら要件を整理します。'
                              : !voiceLedger
                                ? '質問や任せたい仕事をテキストで送ってください。'
                                : designNote
                                  ? '任せたい仕事を、音声やテキストで教えてください。話しながら要件を整理して、業務の流れとAIチームの案を作ります。'
                                  : '質問も、仕事の引き継ぎも、音声やテキストでどうぞ。任せたい仕事があれば、話しながら要件を整理します。'}
                  </p>
                </div>
              )}
              {legacy.map((turn, i) => (
                <div key={i} className="exchange">
                  <div className="human-text">
                    <small>あなた</small>
                    <p>{turn.question}</p>
                  </div>
                  <div className="ai-text">
                    <small>
                      <HayatoPortrait decorative />
                      AIハヤト <span>{models.find((m) => m.id === turn.model)?.name ?? '未設定'}</span>
                    </small>
                    <p>
                      <HayatoReply text={turn.answer} newTab={!!voice.mode} />
                    </p>
                    {turn.advice && <span className="advisor-credit">{turn.advice.label}</span>}
                  </div>
                </div>
              ))}
              <MemoryLog entries={messages} legacyAdvice={legacyAdvice} newTab={!!voice.mode} />
              {(sending || advising) && (
                <p className="thinking">{advising ? '検討中　' + advising : 'AIハヤトが応答を作成中…'}</p>
              )}
            </div>
            <div className="composer">
              {!models.length && (
                <small>
                  <a href="#connections">外部接続</a>からテキストモデルを設定してください。
                </small>
              )}
              <textarea
                ref={input}
                rows={3}
                aria-label="連絡官への相談"
                placeholder={archived ? '履歴を表示中' : 'AIハヤトに相談する…'}
                value={text}
                readOnly={sending || archived}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    void ask()
                  }
                }}
              />
              <div className="row wrap">
                <small>
                  {job?.supersededBy
                    ? '再編前の会話には送信できません。'
                    : archived
                      ? '会話を復元すると再開できます。'
                      : job
                        ? '別の業務は「新しい会話」から。'
                        : handoff
                          ? '登録前に内容を確認できます。'
                          : '会話だけで業務は登録されません。'}
                </small>
                <button
                  className="primary"
                  disabled={
                    !selected || chatBusy || !text.trim() || blockMemory || (pending && !voice.mode)
                  }
                  onClick={ask}
                >
                  <Send />
                  連絡官に送る
                </button>
              </div>
            </div>
            {selected && (
              <div className="chat-note">
                <small>
                  {selected.name} で会話と要約を行います。
                  {canHandoff && '引き継ぎの要件は自動で整理します。'}
                  {designNote}
                  {advisors &&
                    'ハヤトが会話に応じて担当と推論の深さを選び、必要なら ' + advisors + ' も使います。'}
                  {voice.mode === 'mic' && sameCall && 'ハヤトは通話とチャットで同じ相談の記憶を使います。'}
                </small>
                <details>
                  <summary>
                    ハヤトの参照範囲　
                    {withLedger
                      ? '全' +
                        data.state.assignments.length +
                        '業務・稼働中のAI社員 ' +
                        activeAgentCount(data.state.active, data.directory) +
                        '体'
                      : 'Vivantの仕様・この相談の記憶'}
                  </summary>
                  <small>
                    音声とテキストでVivantの現行仕様を共有します。
                    {withLedger
                      ? 'テキスト' +
                        (voiceLedger ? 'と音声' : '') +
                        'のモデルには全業務の状況と、関連する要件・工程・成果物・操作履歴・組織ナレッジ（議事録や週次会議での人の判断理由）の抜粋を渡します。'
                      : '選択中の接続には業務台帳を共有しません。'}
                    過去の会話は、この相談と選択中のモデルの範囲だけです。
                    {advisors &&
                      '専門検討で選んだ場合は、この相談の文脈と関連記録の抜粋を ' +
                        advisors +
                        ' に渡します。生音声は渡しません。'}
                  </small>
                </details>
              </div>
            )}
          </section>
          {handoff && (
            <Handoff
              general={thread.id === 'general'}
              needsPrinciples={!data.state.narrative}
              boardInfo={boardNotice(data, job?.model || model)}
              key={JSON.stringify([model, target, memory.ref?.epoch])}
              draft={handoff}
              threadName={threadTitle(thread, name)}
              status={handoffStatus}
              design={design}
              retryDesign={memory.retryDesign}
              job={job}
              inCall={!!voice.mode}
              disabled={busy || pending || blockMemory || !!memory.saving.error || !!text.trim()}
              retry={memory.retryHandoff}
              transfer={async () => {
                const ref = memory.ref
                if (!ref) return
                if (
                  await send(
                    {
                      action: 'intake',
                      reviewed: true,
                      submitBoard: true,
                      model,
                      target,
                      memoryEpoch: ref.epoch,
                      handoffThrough: handoff.through,
                      ...(design?.stage === 'ready' && { designRevision: design.revision }),
                    },
                    true,
                  )
                )
                  memory.refresh()
              }}
            />
          )}
        </div>
      </div>
    </>
  )
}

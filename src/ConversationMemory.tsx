import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioLines, BrainCircuit, ChevronRight, Check, Trash2, X, RefreshCw } from 'lucide-react'
import type { MemoryView, MemoryRecord, MemoryRef } from '../server/memoryTypes'
import type { VoiceMemoryState } from './voiceMemory'
import { HayatoPortrait } from './Hayato'
import { memoryInterval } from './idle'
import { appCredentials, readTimeout } from './appRequest'

const idle: VoiceMemoryState = { pending: 0, error: '', version: 0 }
async function requestMemory(body: object, external = false) {
  const response = await fetch('/api/memory', {
    method: 'POST',
    credentials: appCredentials(),
    redirect: 'error',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      'X-Vivant': 'local',
      ...(external ? { 'X-Vivant-External': 'confirmed' } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(readTimeout),
  })
  if (!response.ok) throw Error()
  return await response.json()
}

export function useConversation(
  model: string,
  target: string | undefined,
  seq: number,
  chatting: boolean,
  awake: boolean,
) {
  const key = JSON.stringify([model, target])
  const [page, setPage] = useState<{ key: string; value: MemoryView }>()
  const [failed, setFailed] = useState('')
  const [saving, setSaving] = useState(idle)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])
  const view = page?.key === key ? page.value : undefined
  const designing =
    view?.handoffStatus === 'updating' ||
    view?.design?.stage === 'process' ||
    view?.design?.stage === 'team'
  const summarizing = view?.status === 'summarizing'
  const delay = memoryInterval(awake, chatting, designing, summarizing, failed === key)
  const ref: MemoryRef | undefined = model && view ? { model, target, epoch: view.epoch } : undefined
  useEffect(() => {
    setSaving(idle)
  }, [key])
  useEffect(() => {
    if (!model || !delay) return
    let stale = false
    let timer: number
    async function load() {
      try {
        const value: MemoryView = await requestMemory({ model, target, action: 'read' })
        if (!stale) {
          setPage({ key, value })
          setFailed('')
        }
      } catch {
        if (!stale) setFailed(key)
      } finally {
        if (!stale) timer = window.setTimeout(load, delay)
      }
    }
    void load()
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [key, model, target, delay, seq, tick, saving.version])
  async function retryHandoff() {
    if (!ref) return
    await requestMemory({ ...ref, action: 'handoff' }, true)
    refresh()
  }
  async function retryDesign() {
    if (!ref || !view?.design) return
    await requestMemory({ ...ref, action: 'design', revision: view.design.revision }, true)
    refresh()
  }
  return { view, ref, saving, setSaving, failed: failed === key, refresh, retryHandoff, retryDesign }
}

function grouped(records: MemoryRecord[], legacyAdvice?: ReadonlyMap<string, string>) {
  const rows: MemoryRecord[] = []
  for (const entry of records) {
    const last = rows.at(-1)
    if (
      last &&
      entry.source === 'voice' &&
      last.role === entry.role &&
      last.session === entry.session &&
      Date.parse(entry.at) - Date.parse(last.at) < 30000 &&
      last.text.length < 550
    )
      last.text += entry.text
    else {
      const row = { ...entry }
      if (entry.source === 'text' && entry.role === 'assistant')
        row.advice ??= legacyAdvice?.get(entry.session)
      rows.push(row)
    }
  }
  return rows
}
const clock = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
// Only numeric references can open our read-only ledger. All other model output stays text.
export function HayatoReply({ text, newTab }: { text: string; newTab: boolean }) {
  return text.split(/(記録[ 　]*#[1-9]\d{0,9}(?!\d))/u).map((part, i) => {
    if (i % 2 === 0) return part
    const seq = Number(part.split('#')[1])
    if (seq > 2147483647) return part
    return (
      <a
        key={i}
        className="minute-link"
        href={'#home/board/' + seq}
        target={newTab ? '_blank' : undefined}
        rel="noopener noreferrer"
      >
        {part}
      </a>
    )
  })
}

export function MemoryLog({
  entries,
  legacyAdvice,
  newTab,
}: {
  entries: MemoryRecord[]
  legacyAdvice?: ReadonlyMap<string, string>
  newTab: boolean
}) {
  return grouped(entries, legacyAdvice).map((e) => (
    <div key={e.id} className="exchange">
      <div className={e.role === 'user' ? 'human-text' : 'ai-text'}>
        <small>
          {e.role === 'assistant' && <HayatoPortrait decorative />}
          {e.role === 'user' ? 'あなた' : 'AIハヤト'}
          {e.source === 'voice' && (
            <span className="source-voice">
              <AudioLines />
              音声
            </span>
          )}
          <time dateTime={e.at}>{clock.format(new Date(e.at))}</time>
        </small>
        <p>{e.role === 'assistant' ? <HayatoReply text={e.text} newTab={newTab} /> : e.text}</p>
        {e.advice && (
          <span className="advisor-credit">
            <BrainCircuit aria-hidden="true" />
            {e.advice}
          </span>
        )}
      </div>
    </div>
  ))
}

type Conversation = ReturnType<typeof useConversation>
export function MemoryPanel({
  threadName,
  legacyAdvice,
  linked,
  memory,
  busy,
  modelName,
  hasHistory,
  forget,
  retry,
}: {
  memory: Conversation
  threadName: string
  legacyAdvice?: ReadonlyMap<string, string>
  linked: boolean
  busy: boolean
  modelName: string
  hasHistory: boolean
  forget: () => Promise<boolean>
  retry: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { view, ref, saving, refresh, failed } = memory
  const [earlier, setEarlier] = useState<MemoryRecord[]>([])
  const [end, setEnd] = useState(false)
  const [problem, setProblem] = useState('')
  const [loading, setLoading] = useState(false)
  const [frozen, setFrozen] = useState<MemoryView>()
  const summary = view?.summary
  const unsummarized = !!view?.entries.length && (summary?.through ?? 0) < view.entries.at(-1)!.id
  const queued = view?.status === 'summarizing'
  const status = failed
    ? '読み取りエラー'
    : !view
      ? '読込中'
      : saving.error
        ? '保存を確認'
        : saving.pending
          ? '保存中'
          : queued
            ? '要約中'
            : view.status === 'failed'
              ? '要約未完了'
              : hasHistory
                ? '保存済み'
                : '履歴なし'
  async function action(task: () => Promise<void>) {
    setLoading(true)
    setProblem('')
    try {
      await task()
    } catch {
      setProblem('更新できませんでした。もう一度お試しください。')
    } finally {
      setLoading(false)
    }
  }
  const show = () => {
    setEarlier([])
    setEnd(false)
    setProblem('')
    setFrozen(view)
    dialog.current?.showModal()
  }
  const records = [...earlier, ...(frozen?.entries ?? [])]
  return (
    <>
      <button className="memory-strip" onClick={failed ? refresh : show} disabled={!view && !failed}>
        <BrainCircuit />
        <b>会話の記憶</b>
        <span>{linked ? '業務スレッド' : 'このスレッド'}</span>
        <small>
          {status === '保存済み' && <Check />}
          {status}
        </small>
        {failed ? <RefreshCw /> : <ChevronRight />}
      </button>
      {saving.error && (
        <div className="memory-warning" role="alert">
          {saving.error}
          {!!saving.pending && (
            <button className="link" onClick={retry}>
              保存を再試行
            </button>
          )}
        </div>
      )}
      <dialog
        ref={dialog}
        className="memory-panel"
        aria-labelledby="memory-title"
        onClose={() => setFrozen(undefined)}
      >
        <div className="row">
          <h2 id="memory-title">
            <BrainCircuit />
            会話の記憶
          </h2>
          <button className="link" aria-label="記憶を閉じる" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        <p className="memory-desc">
          {threadName}　·　{modelName} と AIハヤトの音声で共有
        </p>
        <section className="brief-memory">
          <div className="row">
            <h3>引き継ぎメモ</h3>
            <small>{queued ? '要約中' : summary ? 'AIによる要約' : '未作成'}</small>
          </div>
          {summary?.facts.length ? (
            <ul>
              {summary.facts.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          ) : (
            <p>確認できた内容がここにまとまります。</p>
          )}
          {!!summary?.open.length && (
            <>
              <b>未確認のこと</b>
              <ul>
                {summary.open.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </>
          )}
          {summary?.next && (
            <>
              <b>次に確認すること</b>
              <p>{summary.next}</p>
            </>
          )}
          {unsummarized && (
            <small>メモに未反映の発言があります。直近の発言は要約前でも引き継ぎます。</small>
          )}
          {!queued && unsummarized && ref && (
            <button
              className="link"
              disabled={busy || loading}
              onClick={() => {
                if (confirm(modelName + ' に未整理の発言と以前のメモを送り、要約を更新しますか？'))
                  void action(async () => {
                    await requestMemory({ ...ref, action: 'summarize' }, true)
                    refresh()
                  })
              }}
            >
              <RefreshCw />
              要約を更新
            </button>
          )}
        </section>
        <p className="memory-desc">
          テキストと話者別の音声字幕をVivantの台帳に保存します。音声そのものは保存しません。字幕や要約には誤りがあり得ます。
        </p>
        {!!records.length && (
          <details>
            <summary>保存した発言を見る</summary>
            <div className="memory-history">
              {frozen?.hasMore && !end && ref && (
                <button
                  className="link"
                  disabled={loading}
                  onClick={() =>
                    void action(async () => {
                      const page: MemoryView = await requestMemory({
                        action: 'read',
                        model: ref.model,
                        target: ref.target,
                        before: records[0].id,
                      })
                      if (page.epoch !== ref.epoch) throw Error()
                      setEarlier([...page.entries, ...earlier])
                      setEnd(!page.hasMore)
                    })
                  }
                >
                  前の発言を表示
                </button>
              )}
              <MemoryLog entries={records} legacyAdvice={legacyAdvice} newTab />
            </div>
          </details>
        )}
        {problem && <p role="alert">{problem}</p>}
        <div className="row memory-footer">
          <small>このスレッドとモデルに限って消去します。</small>
          <button
            className="link"
            disabled={!hasHistory || busy || !!saving.pending || loading}
            onClick={() =>
              void action(async () => {
                if (
                  !confirm(
                    'この相談のテキスト履歴、音声字幕、引き継ぎメモ、整理中の要件と設計案を消去します。元に戻せません。作成した業務や成果物は残ります。続けますか？',
                  )
                )
                  return
                if (!(await forget())) throw Error()
                dialog.current?.close()
              })
            }
          >
            <Trash2 />
            記憶を消去
          </button>
        </div>
      </dialog>
    </>
  )
}

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  ChevronDown,
  MessageCircle,
  MessagesSquare,
  Pencil,
  Plus,
  Search,
  Workflow,
  Orbit,
  NotebookPen,
} from 'lucide-react'
import { conversations, type Conversation } from '../server/threads'
import type { Props } from './Studio'
import { lastConversation, threadHref, threadTitle } from './threadList'
import { assignmentView } from './overview'

type BarProps = Props & {
  thread: Conversation
  locked: boolean
  draft?: string
}

const time = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

type ListProps = Props & { thread?: Conversation; locked: boolean }

// Keep searching and sorting out of the microphone level and text input updates.
export const ThreadList = memo(function ThreadList({ data, busy, send, locked, thread }: ListProps) {
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(true)
  const archived = !!thread?.meta?.archived
  const [archive, setArchive] = useState(archived)
  const results = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLDivElement>(null)
  useEffect(() => setArchive(archived), [archived])
  const rows = useMemo(() => {
    const titles = new Set<string>()
    const duplicates = new Set<string>()
    return conversations(data.state)
      .map((t) => {
        const activity = data.threadActivity?.[t.id]
        const label = threadTitle(t, activity?.draft, activity?.firstText)
        if (titles.has(label)) duplicates.add(label)
        titles.add(label)
        const at = activity?.at ?? t.meta?.createdAt
        const detail = t.job
          ? (t.job.presetId ? '定例 · ' : '') +
            assignmentView(t.job, data).label +
            ' · ' +
            (t.job.title || label === t.job.brief ? '成果物 ' + t.job.results.length + '件' : t.job.brief)
          : activity?.draft
            ? '要件を整理中 · 未登録'
            : '関連する業務なし'
        return { t, label, at, detail, draft: activity?.draft }
      })
      .map((row) => ({
        ...row,
        shortId: duplicates.has(row.label)
          ? '#' + (row.t.job?.id ?? row.t.id.replace(/^t-/, '')).slice(0, 8)
          : undefined,
      }))
      .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))
  }, [data])
  const general = rows.find(({ t }) => t.id === 'general')
  const personal = rows.filter(({ t }) => t.id !== 'general')
  const archivedCount = personal.filter(({ t }) => t.meta?.archived).length
  const term = query.trim().toLocaleLowerCase()
  const items = personal.filter(
    ({ t, label, draft, shortId }) =>
      !!t.meta?.archived === archive &&
      (!term || [label, t.job?.brief, draft, shortId].join(' ').toLocaleLowerCase().includes(term)),
  )
  const position = items.findIndex(({ t }) => t.id === thread?.id)
  useLayoutEffect(() => {
    const area = results.current
    const selected = current.current
    if (!area) return
    if (!selected) {
      area.scrollTop = 0
      return
    }
    // Scroll only the list, not the whole page or the transcript.
    const top = selected.offsetTop
    if (top < area.scrollTop || top + selected.offsetHeight > area.scrollTop + area.clientHeight)
      area.scrollTop = top - (area.clientHeight - selected.offsetHeight) / 2
  }, [position, expanded, archive, term])

  return (
    <aside className="thread-list" aria-label="スレッド一覧" data-expanded={expanded}>
      {general && (
        <a
          className="general-entry"
          href={locked ? undefined : threadHref('general')}
          aria-disabled={locked}
          aria-current={thread?.id === 'general' ? 'page' : undefined}
        >
          <Orbit />
          <span>
            <b>全体相談</b>
            <small>全業務を横断してハヤトに相談</small>
          </span>
        </a>
      )}
      <div className="thread-tools">
        <h2>
          <MessagesSquare />
          スレッド一覧
        </h2>
        <button
          className="secondary new-thread"
          disabled={busy || locked}
          onClick={() => send({ action: 'newThread' })}
        >
          <Plus />
          新しい会話
        </button>
        <button
          className="square thread-expand"
          aria-controls="conversation-list"
          aria-expanded={expanded}
          aria-label={expanded ? 'スレッド一覧を折りたたむ' : 'スレッド一覧を開く'}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown />
        </button>
      </div>
      <div className="thread-browser" id="conversation-list">
        <label className="thread-find">
          <Search />
          <input
            type="search"
            aria-label="会話名・業務名で検索"
            placeholder="会話名・業務名で検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="thread-filter">
          <button aria-pressed={!archive} onClick={() => setArchive(false)}>
            会話<span aria-hidden="true">{personal.length - archivedCount}</span>
          </button>
          <button aria-pressed={archive} onClick={() => setArchive(true)}>
            アーカイブ<span aria-hidden="true">{archivedCount}</span>
          </button>
        </div>
        <div className="thread-results" ref={results}>
          {items.map(({ t, label, at, detail, draft, shortId }) => {
            const selected = thread?.id === t.id
            return (
              <div
                key={t.id}
                className="thread-row"
                data-current={selected}
                ref={selected ? current : undefined}
              >
                <a
                  aria-disabled={locked}
                  aria-current={selected ? 'page' : undefined}
                  href={locked ? undefined : threadHref(t.id)}
                  title={label}
                >
                  <span className="thread-icon" data-kind={t.job ? 'job' : draft ? 'draft' : 'chat'}>
                    {t.job ? <Workflow /> : draft ? <NotebookPen /> : <MessageCircle />}
                  </span>
                  <div>
                    <b>{label}</b>
                    <small title={detail}>
                      {shortId && shortId + ' · '}
                      {detail}
                    </small>
                    {at && <time dateTime={at}>{time.format(new Date(at))}</time>}
                  </div>
                </a>
                <button
                  className="square"
                  disabled={busy || locked}
                  title={archive ? '会話を復元' : '会話をアーカイブ'}
                  aria-label={label + (archive ? 'を復元' : 'をアーカイブ')}
                  onClick={() => send({ action: 'archiveThread', target: t.target, archived: !archive })}
                >
                  {archive ? <ArchiveRestore /> : <Archive />}
                </button>
              </div>
            )
          })}
          {!items.length && (
            <p>
              {term
                ? '一致する会話はありません。'
                : archive
                  ? 'アーカイブした会話はありません。'
                  : '「新しい会話」から始められます。'}
            </p>
          )}
        </div>
        {archive && (
          <small className="thread-help">アーカイブしても、会話の記憶と登録済みの業務は残ります。</small>
        )}
      </div>
    </aside>
  )
})

export function ThreadBar({ data, send, busy, locked, thread, draft }: BarProps) {
  const rename = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const { id, target, meta, job } = thread
  const title =
    id === 'general' && !job ? '全体相談' : threadTitle(thread, draft, data.threadActivity?.[id]?.firstText)
  useEffect(() => {
    try {
      sessionStorage.setItem(lastConversation, id)
    } catch {
      /* Deep links still work. */
    }
  }, [id])

  return (
    <>
      <section className="thread-bar" aria-label="現在のスレッド">
        <div className="thread-identity">
          <div>
            <b title={title}>{title}</b>
            {!job?.title && id !== 'general' && (
              <button
                className="link"
                disabled={busy}
                aria-label="スレッド名を変更"
                onClick={() => {
                  setName(Array.from(title).slice(0, 80).join(''))
                  rename.current?.showModal()
                }}
              >
                <Pencil />
              </button>
            )}
          </div>
          {job ? (
            <a className="thread-subject" href={'#job/' + job.id} title={job.brief}>
              <Workflow />
              <span>
                {job.presetId ? '定例業務' : '関連業務'}　·　{assignmentView(job, data).label}
              </span>
              <em>業務詳細・成果物</em>
              <ArrowUpRight />
            </a>
          ) : (
            <small>
              {id === 'general'
                ? 'Vivant全体の状況や複数の業務について相談できます'
                : draft
                  ? '要件を整理中　·　業務は未登録'
                  : '相談中　·　関連する業務なし'}
            </small>
          )}
        </div>
        {job &&
          !job.title &&
          !!job.steps.length &&
          !job.supersededBy &&
          !meta?.archived &&
          data.organization?.model && (
            <button
              className="secondary name-job"
              disabled={busy || locked}
              onClick={() =>
                send(
                  { action: 'nameJob', target: job.id },
                  '依頼と成果、職務を既定のモデルへ送り、業務デザイナーが業務とスレッドに共通の名前をつけます。続けますか？',
                )
              }
            >
              <Pencil />
              業務名をつける
            </button>
          )}
      </section>
      {locked && (
        <small className="thread-tip">通話や保存が終わると、別のスレッドに切り替えられます。</small>
      )}
      {job?.supersededBy && (
        <div className="row wrap archive-notice">
          <span>再編前の会話です。履歴を閲覧できます。</span>
          {job.supersededBy.map((id) =>
            data.state.assignments.some((other) => other.id === id) ? (
              <a key={id} href={'#job/' + id}>
                再編後の業務を開く <ArrowUpRight />
              </a>
            ) : (
              <a key={id} href="#jobs/trash">
                再編後の業務をごみ箱で確認 <ArrowUpRight />
              </a>
            ),
          )}
        </div>
      )}
      {meta?.archived && (
        <div className="row archive-notice">
          <span>アーカイブ済みの会話です。履歴を閲覧できます。</span>
          <button
            className="link"
            disabled={busy || locked}
            onClick={() => send({ action: 'archiveThread', target, archived: false })}
          >
            <ArchiveRestore />
            会話を復元
          </button>
        </div>
      )}
      <dialog ref={rename} aria-labelledby="thread-name-title">
        <form
          className="stack"
          onSubmit={async (e) => {
            e.preventDefault()
            if (name.trim() && (await send({ action: 'renameThread', target, title: name.trim() })))
              rename.current?.close()
          }}
        >
          <h2 id="thread-name-title">スレッド名を変更</h2>
          <input
            aria-label="スレッド名"
            autoFocus
            required
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <small>関連する業務の名前は変わりません。</small>
          <div className="actions">
            <button className="link" type="button" onClick={() => rename.current?.close()}>
              キャンセル
            </button>
            <button className="primary" disabled={busy || !name.trim()}>
              変更を保存
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
}

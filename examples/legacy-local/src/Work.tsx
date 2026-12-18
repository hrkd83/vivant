import { useState } from 'react'
import {
  ArrowUpRight,
  PencilLine,
  ArchiveRestore,
  BookOpen,
  Check,
  CircleAlert,
  Clock4,
  FileText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserRoundCheck,
  Rss,
  History,
  ScanSearch,
  ChevronRight,
  Lightbulb,
} from 'lucide-react'
import type { Incident, Story } from '../server/workflow'
import type { Props } from './main'
export const status = (a: Story) =>
  a.approved ? '承認済み' : a.issue ? '要確認' : a.needsWriting ? '執筆待ち' : '承認待ち'

function Draft({ a, data, send, busy, working }: Props & { a: Story; working: string }) {
  const [draft, setDraft] = useState<null | { title: string; body: string; revision: number }>(null)
  const meta = { target: a.id, revision: a.revision }
  const stale = draft && draft.revision !== a.revision
  const isFeed = a.id.startsWith('feed-')
  return (
    <>
      <div className="spread entry">
        <span className="inline">
          <FileText size={18} />
          {a.source}　{a.date}　·　版 {a.revision}
        </span>
        <a href={a.url} className="external" target="_blank" rel="noreferrer">
          原典を開く
          <ArrowUpRight size={16} />
        </a>
      </div>
      {draft ? (
        <form
          className="editor"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!stale && (await send({ ...meta, action: 'edit', ...draft }))) setDraft(null)
          }}
        >
          <label>
            見出し
            <input
              required
              maxLength={240}
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            />
          </label>
          <label>
            本文
            <textarea
              required
              maxLength={4000}
              rows={8}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          {stale && (
            <p className="alert">
              他の操作で版が変わりました。編集内容を控えてから最新版を確認してください。
            </p>
          )}
          <div className="actions">
            <button className="btn primary" disabled={busy || !!stale}>
              変更を保存
            </button>
            <button className="btn" type="button" onClick={() => setDraft(null)}>
              キャンセル
            </button>
          </div>
        </form>
      ) : (
        <>
          <h2 className="headline">{a.title}</h2>
          <p className="bodycopy">{a.body}</p>
        </>
      )}
      {a.issue && (
        <div className="alert">
          <CircleAlert size={18} />
          {a.issue}
        </div>
      )}
      <div className="proof">
        <h3>
          <BookOpen />
          {isFeed ? '公式RSSの掲載情報' : '確認した根拠'}
        </h3>
        <p>{a.evidence}</p>
        <h3>
          <ScanSearch />
          {isFeed ? '編集時の確認事項' : data.state.teams[0].members[2].name + ' · 検査メモ'}
        </h3>
        <p>{a.reviewer}</p>
        {a.sourceVersion > 1 && (
          <small>原典の更新を模擬した演習です。公開元の内容は再取得していません。</small>
        )}
      </div>
      {data.state.lessons.map((l) => (
        <div className="insight" key={l.source}>
          <h3>
            <Lightbulb />
            この業務に残した教訓
          </h3>
          <p>{l.text}</p>
          <a href={'#pr/' + l.source}>根拠の原稿を見る　↗</a>
        </div>
      ))}
      {a.approved && (
        <p className="success">
          <Check size={18} />
          この原稿は承認済みです。外部への投稿はありません。
        </p>
      )}
      {!draft && (
        <div className="actions">
          {data.demo && a.issue && (
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => send({ ...meta, action: 'fix' })}
            >
              <RefreshCw />
              {a.issue.startsWith('原典') ? '原典と再照合' : '根拠に沿って修正'}
            </button>
          )}
          {!a.approved && (
            <button
              className={'btn ' + (a.needsWriting ? 'primary' : '')}
              disabled={busy}
              onClick={() => setDraft({ title: a.title, body: a.body, revision: a.revision })}
            >
              <PencilLine />
              {a.needsWriting ? '投稿案を書く' : '編集する'}
            </button>
          )}
          {!a.approved && data.draftEnabled && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                confirm(
                  'この発表の出典情報をAzure OpenAIに送り、草稿を生成して現在の原稿を置き換えます。続けますか？',
                ) && send({ ...meta, action: 'draft' })
              }
            >
              <Sparkles />
              {working === 'draft' ? '生成中…' : 'Azureで草稿作成'}
            </button>
          )}
          {!a.approved && (
            <button
              className="btn primary"
              disabled={busy || !!a.issue || a.needsWriting}
              onClick={() => send({ ...meta, action: 'approve' })}
            >
              <Check />
              原稿を承認
            </button>
          )}
          {data.demo && !isFeed && !a.issue && (
            <button
              className="textbtn"
              disabled={busy}
              onClick={() => send({ ...meta, action: 'sourceChanged' })}
            >
              <History />
              原典の更新を模擬
            </button>
          )}
        </div>
      )}
      <small className="hint">
        {a.generated
          ? 'Azureで生成した案です。事実関係を原典でご確認ください。'
          : isFeed
            ? a.needsWriting
              ? '本文は公式RSSの見出しとリンクを使った定型文です。原典を読み、投稿案を編集してから承認してください。'
              : '公式RSSから取得した候補を手動で編集した原稿です。'
            : '収録した発表に基づく演習です。検査は事例に合わせた定型ルールです。'}
      </small>
    </>
  )
}

function Investigation({ c, send, busy }: Props & { c: Incident }) {
  const [owner, setOwner] = useState(c.owner || c.suggested)
  return (
    <>
      <div className="spread entry">
        <span className="inline">
          <ShieldCheck size={18} />
          {c.id}　·　優先度 {c.priority}
        </span>
        <span className="inline">
          <Clock4 size={15} />
          演習期限 {c.by}
        </span>
      </div>
      <h2 className="headline">{c.title}</h2>
      <p className="bodycopy">{c.impact}</p>
      <div className="proof timeline">
        <h3>
          <ScanSearch />
          根拠となる通知<span className="tag">{c.signals.length}件</span>
        </h3>
        {c.signals.map((s) => (
          <div className="moment" key={s.id}>
            <time>{s.time}</time>
            <span>{s.text}</span>
            <small>{s.id}</small>
          </div>
        ))}
      </div>
      <h3>
        <UserRoundCheck />
        調査の依頼内容
      </h3>
      <p className="bodycopy">{c.task}</p>
      {c.owner && (
        <p className="success">
          <Check size={18} />
          {c.owner}に割当済み。調査結果を待っています。
        </p>
      )}
      <div className="actions">
        <select
          aria-label="調査担当"
          value={owner}
          disabled={busy}
          onChange={(e) => setOwner(e.target.value)}
        >
          {['ID管理班', '文書管理班', '端末管理班'].map((n) => (
            <option value={n} key={n}>
              {n}
              {n === c.suggested ? '（推奨）' : ''}
            </option>
          ))}
        </select>
        <button
          disabled={busy || c.owner === owner}
          className="btn primary"
          onClick={() => send({ action: 'assign', target: c.id, owner })}
        >
          <UserRoundCheck />
          {c.owner ? '担当を変更' : '調査担当を決定'}
        </button>
      </div>
      <small className="hint">
        架空の通知による演習です。担当の割り当て後も案件は未解決として残ります。
      </small>
    </>
  )
}

export function Work(props: Props & { section: string; item?: string; working: string }) {
  const {
    data: { state: s },
    section,
    item,
    working,
    send,
    busy,
  } = props
  const news = section === 'pr'
  const active =
    (news ? s.articles : s.incidents).find((i) => i.id === item) ?? (news ? s.articles[0] : s.incidents[0])
  const collect = (
    <button
      className="btn primary"
      disabled={busy}
      onClick={() => send({ action: 'collect', target: 'pr' })}
    >
      <Rss />
      {working === 'collect' ? '公式RSSを取得中…' : '最新ニュースを取得'}
    </button>
  )
  if (!active)
    return (
      <section className="panel empty workspace-empty">
        <div className="workspace-symbol">{news ? <Rss /> : <ShieldCheck />}</div>
        <h2>{news ? 'ニュースはまだ取得していません' : '社内の監視システムは未接続です'}</h2>
        <p>
          {news
            ? 'ボタンを押すと、OpenAIとGoogleの公式RSSから新着を最大5件取得します。原稿は手動で編集・承認できます。'
            : 'ログの収集・分析は行っていません。現時点では脅威の有無を判断できません。'}
        </p>
        {news && collect}
      </section>
    )
  const options = news
    ? s.articles.map((a) => ({
        label: a.source + '　' + a.date,
        id: a.id,
        title: a.title,
        state: status(a),
        done: a.approved,
        issue: !!a.issue,
        meta: a.needsWriting ? '新着候補' : a.reason,
      }))
    : s.incidents.map((c) => ({
        label: c.id + '　' + c.by,
        id: c.id,
        title: c.title,
        state: c.owner ? '割当済み' : '未割当',
        done: !!c.owner,
        issue: c.priority === '高' && !c.owner,
        meta: '通知 ' + c.signals.length + '件　·　' + (c.owner ?? '優先度 ' + c.priority),
      }))
  const signals = s.incidents.reduce((n, c) => n + c.signals.length, 0)
  const entries = props.data.events.filter((e) => e.target === active.id)
  return (
    <>
      <div className="spread narrow">
        <span>
          {news
            ? '候補 ' +
              options.length +
              '件　／　承認済み ' +
              options.filter((r) => r.done).length +
              '件　／　要確認 ' +
              options.filter((r) => r.issue).length +
              '件'
            : '通知 ' +
              signals +
              '件　／　調査案件 ' +
              options.length +
              '件　／　担当未定 ' +
              options.filter((c) => !c.done).length +
              '件'}
        </span>
        {news
          ? collect
          : props.data.demo && (
              <button
                className="btn"
                disabled={busy}
                onClick={() => send({ action: 'replay', target: 'sec' })}
              >
                <ArchiveRestore />
                通知を再集約
              </button>
            )}
      </div>
      <div className="workgrid">
        <aside>
          <div className="list panel">
            <div className="spread panelhead">
              <h2>{news ? '広報の候補' : '調査案件'}</h2>
              <small>{props.data.demo ? (news ? s.teams[0].name : s.teams[1].name) : '公式RSS'}</small>
            </div>
            <div className="pool">
              {options.map((o) => (
                <a
                  className={'option ' + (o.id === active.id ? 'active' : '')}
                  href={'#' + section + '/' + o.id}
                  key={o.id}
                  onClick={() => {
                    if (matchMedia('(max-width:760px)').matches)
                      requestAnimationFrame(() =>
                        document.getElementById('detail')?.scrollIntoView({ behavior: 'smooth' }),
                      )
                  }}
                >
                  <div className="spread">
                    <small>{o.label}</small>
                    <span className={'tag ' + (o.done ? 'ok' : o.issue ? 'warn' : '')}>{o.state}</span>
                  </div>
                  <strong>{o.title}</strong>
                  <div className="spread">
                    <small>{o.meta}</small>
                    <ChevronRight size={15} />
                  </div>
                  {!news && (
                    <div className="bar">
                      <i
                        style={{
                          width:
                            (s.incidents.find((c) => c.id === o.id)!.signals.length / signals) * 100 + '%',
                        }}
                      />
                    </div>
                  )}
                </a>
              ))}
            </div>
          </div>
          <small className="hint">
            {news
              ? '新着の取得先はOpenAIとGoogleの公式RSSです。最大5件を確認し、同じURLの候補は除きます。'
              : '棒は全通知のうち各案件が占める割合です。' +
                (s.engine === 'rust' ? 'Rust' : 'TypeScript') +
                'で通知IDの重複を除いて集約しています。'}
          </small>
        </aside>
        <section id="detail" className="panel detail">
          {'approved' in active ? (
            <Draft a={active} {...props} key={active.id} />
          ) : (
            <Investigation c={active} {...props} key={active.id + '-' + active.owner} />
          )}
          {!!entries.length && (
            <details className="changes">
              <summary>この案件の操作履歴（{entries.length}件）</summary>
              {entries.map((e) => (
                <p key={e.seq}>
                  #{e.seq}　{e.label}　·　{e.actor}
                </p>
              ))}
            </details>
          )}
        </section>
      </div>
    </>
  )
}

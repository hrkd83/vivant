import { useEffect, useRef, useState } from 'react'
import {
  AudioLines,
  AudioWaveform,
  Check,
  FileSearch,
  Images,
  LayoutGrid,
  Network,
  Pencil,
  Plus,
  RotateCcw,
  Split,
  Tag,
  Tags,
  Text,
  VectorSquare,
  Video,
  X,
} from 'lucide-react'
import { modelCategories } from './connectionCategories'
import { pageTagSuggestions } from './connectionPages'
import type { Props } from './Studio'
import './ConnectionTags.css'

export type TagGroup = {
  target: string
  name: string
  defaults: string[]
  values: string[]
}

export function tagGroup(
  target: string,
  name: string,
  defaults: string[],
  overrides?: Record<string, string[]>,
): TagGroup {
  return { target, name, defaults, values: overrides?.[target] ?? defaults }
}

const categories = [...modelCategories, '外部連携']
const icons = new Map([
  ['テキスト生成', Text],
  ['画像生成', Images],
  ['意思決定', Split],
  ['埋め込み', VectorSquare],
  ['リアルタイム音声', AudioLines],
  ['音声', AudioWaveform],
  ['動画生成', Video],
  ['検索・文書解析', FileSearch],
  ['外部連携', Network],
])
const tone = (tag: string) => (icons.has(tag) ? tag : 'custom')

export function TagFilter({
  label,
  groups,
  active,
  select,
}: {
  label: string
  groups: TagGroup[]
  active: string
  select: (tag: string) => void
}) {
  const counts = new Map<string, number>()
  for (const { values } of groups) for (const tag of values) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  const tags = [...new Set([...categories, ...counts.keys()])].filter((tag) => counts.has(tag))
  return (
    <div className="connection-tag-filter" role="group" aria-label={label}>
      {['', ...tags].map((tag) => {
        const Icon = tag ? (icons.get(tag) ?? Tag) : LayoutGrid
        return (
          <button
            key={tag}
            type="button"
            aria-pressed={active === tag}
            data-tag={tag ? tone(tag) : 'all'}
            onClick={() => select(active === tag ? '' : tag)}
          >
            <Icon aria-hidden />
            {tag || 'すべて'}
            <span>{tag ? counts.get(tag) : groups.length}</span>
          </button>
        )
      })}
    </div>
  )
}

export function TagButton({ group, edit }: { group: TagGroup; edit: (group: TagGroup) => void }) {
  return (
    <button
      type="button"
      className="edit-connection-tags"
      title="カテゴリを編集"
      aria-label={group.name + ' のカテゴリを編集　' + group.values.join('、')}
      aria-haspopup="dialog"
      onClick={() => edit(group)}
    >
      {group.values.map((value) => (
        <span data-tag={tone(value)} key={value}>
          {value}
        </span>
      ))}
      <Pencil aria-hidden />
    </button>
  )
}

export function ConnectionTagEditor({
  tools = false,
  group,
  data,
  busy,
  send,
  close,
}: Props & {
  tools?: boolean
  group: TagGroup
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [selected, setSelected] = useState(group.values)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const tags = new Set([
    ...(tools
      ? [
          '外部連携',
          'API',
          'MCP',
          'A2A',
          'Web検索',
          'Web取得',
          'スクレイピング',
          'Web巡回',
          'ブラウザ',
          '定例専用',
        ]
      : modelCategories),
    ...pageTagSuggestions(data, tools),
    ...selected,
  ])
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((t) => b.includes(t))
  const current = data.state.connectionTags?.[group.target] ?? group.defaults
  const changed = !same(current, group.values)
  const value = draft.trim()
  const next = value && !selected.includes(value) ? [...selected, value] : selected
  const canSave = !busy && !saving && !changed && next.length > 0 && !same(next, current)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  function add() {
    if (!value) return
    setSelected(next)
    setDraft('')
    input.current?.focus()
  }
  async function save() {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      if (
        await send({
          action: 'setConnectionTags',
          target: group.target,
          tags: same(next, group.defaults) ? [] : next,
        })
      ) {
        close()
      } else setError('保存できませんでした。最新の状態を確認してから、もう一度お試しください。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="connection-tag-editor"
      aria-labelledby="tag-editor-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) close()
      }}
    >
      <div className="row">
        <h2 id="tag-editor-title">
          <Tags aria-hidden />
          カテゴリを編集
        </h2>
        <button className="square" type="button" aria-label="閉じる" onClick={close} disabled={saving}>
          <X />
        </button>
      </div>
      <strong>{group.name}</strong>
      <p>
        複数選べます。分類は組織内で共有され、{tools ? '接続先' : 'モデル'}の選定や権限には影響しません。
      </p>
      <div className="tag-options" role="group" aria-label="カテゴリを選択">
        {[...tags].map((tag) => {
          const active = selected.includes(tag)
          return (
            <button
              type="button"
              key={tag}
              aria-pressed={active}
              disabled={saving}
              data-tag={tone(tag)}
              onClick={() => setSelected(active ? selected.filter((t) => t !== tag) : [...selected, tag])}
            >
              {active ? <Check aria-hidden /> : <Plus aria-hidden />}
              {tag}
            </button>
          )
        })}
      </div>
      <form
        className="tag-entry"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        <input
          ref={input}
          aria-label="新しいタグ名"
          placeholder="新しいタグ名"
          disabled={saving}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button className="secondary" type="submit" disabled={!value || saving}>
          <Plus aria-hidden />
          追加
        </button>
      </form>
      {(!next.length || changed || error) && (
        <p role="alert">
          {changed
            ? 'ほかの操作でタグが更新されました。閉じてからもう一度編集してください。'
            : !next.length
              ? 'カテゴリを1つ以上選択してください。'
              : error}
        </p>
      )}
      <div className="row wrap">
        <button
          type="button"
          className="link"
          disabled={saving || (same(selected, group.defaults) && !draft)}
          onClick={() => {
            setSelected(group.defaults)
            setDraft('')
          }}
        >
          <RotateCcw aria-hidden />
          既定に戻す
        </button>
        <div className="row">
          <button type="button" className="secondary" onClick={close} disabled={saving}>
            キャンセル
          </button>
          <button type="button" className="primary" onClick={save} disabled={!canSave}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

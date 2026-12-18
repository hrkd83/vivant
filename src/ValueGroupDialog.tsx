import { useEffect, useRef, useState } from 'react'
import { Network } from 'lucide-react'
import type { Assignment } from '../server/schema'
import { jobTitle } from '../server/schema'
import type { Props } from './Studio'
import { groupByValue } from './valueGroups'

export function ValueGroupDialog({
  job,
  close,
  data,
  busy,
  send,
}: Props & { job: Assignment; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const teams = groupByValue(data.state.assignments.filter((a) => !a.supersededBy)).flatMap((t) =>
    t.group ? [t.group] : [],
  )
  const [choice, choose] = useState(job.valueGroup?.id ?? 'create')
  const [name, setName] = useState('')
  const [outcome, setOutcome] = useState('')
  const [failed, setFailed] = useState(false)
  const selected = teams.find((g) => g.id === choice)
  useEffect(() => {
    modal.current?.showModal()
  }, [])
  const changed =
    choice === 'create'
      ? !!(name.trim() && outcome.trim())
      : choice === ''
        ? !!job.valueGroup
        : !!selected && selected.id !== job.valueGroup?.id
  return (
    <dialog ref={modal} className="value-edit" aria-labelledby="value-heading" onClose={close}>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!changed || busy) return
          const group = selected
            ? { id: selected.id }
            : choice === 'create'
              ? { title: name.trim(), outcome: outcome.trim() }
              : null
          if (await send({ action: 'setValueGroup', target: job.id, group })) close()
          else setFailed(true)
        }}
      >
        <h2 id="value-heading">
          <Network />
          提供価値でまとめる
        </h2>
        <strong>{jobTitle(job)}</strong>
        <p>
          同じ成果に貢献する業務を、作戦室でひとつのチームとして表示します。担当・権限・承認・費用は業務ごとに管理します。
        </p>
        <label>
          チーム
          <select value={choice} onChange={(e) => choose(e.target.value)}>
            <option value="">単独で表示</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
            <option value="create">新しいチーム</option>
          </select>
        </label>
        {selected && <p>{selected.outcome}</p>}
        {choice === 'create' && (
          <>
            <label>
              チーム名
              <input
                required
                placeholder="例　お客様の問い合わせ解決"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              提供価値
              <input
                required
                placeholder="誰にどんな成果を届けるか"
                value={outcome}
                onChange={(e) => setOutcome(e.target.value)}
              />
            </label>
          </>
        )}
        {failed && <p role="alert">保存できませんでした。入力内容と既存のチームを確認してください。</p>}
        <div className="actions">
          <button type="button" onClick={close} disabled={busy}>
            キャンセル
          </button>
          <button type="submit" className="primary" disabled={busy || !changed}>
            保存する
          </button>
        </div>
      </form>
    </dialog>
  )
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Building2,
  Check,
  ChevronRight,
  Info,
  LockKeyhole,
  Megaphone,
  Network,
  Plus,
  ShieldCheck,
  Trash2,
  UserRoundPlus,
} from 'lucide-react'
import type { Command, Dashboard, Team } from '../server/workflow.ts'
import './organization.css'

type Props = { data: Dashboard; send: (cmd: Command) => Promise<boolean>; busy: boolean }
const blankTeam: Team = { id: '', name: '', goal: '', members: [{ name: '', role: '' }] }
const workflow = (id: string) => (id === 'pr' ? '広報原稿' : id === 'sec' ? '脅威の可視化' : null)

export function Organization({ data, send, busy, selectedId }: Props & { selectedId?: string }) {
  const { teams, company, paused } = data.state
  const { demo } = data
  const [created, setCreated] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Team>>({})
  const [companyDraft, setCompanyDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const form = useRef<HTMLFormElement>(null)
  const current =
    selectedId === 'new' ? blankTeam : (teams.find((t) => t.id === selectedId) ?? teams[0] ?? blankTeam)
  const team = drafts[current.id] ?? current
  const companyName = companyDraft ?? company
  const linked = demo && workflow(team.id)
  const changed = companyName !== company || !!drafts[current.id]
  const full = teams.length >= 20
  const first = teams.length === 0
  const employeeCount = teams.reduce((n, t) => n + t.members.length, demo ? 1 : 0)

  useEffect(() => {
    setError('')
    if (selectedId === 'new')
      form.current?.querySelector<HTMLInputElement>(first ? '[name=company]' : '[name=team]')?.focus()
  }, [selectedId])

  // 新しい部門のIDは保存後に確定する。保存中に別ページへ移動していれば遷移しない。
  useEffect(() => {
    if (!created) return
    const added = teams.find((t) => t.name === created)
    if (!added) return
    if (location.hash === '#org/new' || location.hash === '#org') location.hash = '#org/' + added.id
    setCreated('')
  }, [created, teams])

  function update(fields: Partial<Team>) {
    setError('')
    const draft = { ...team, ...fields }
    setDrafts((prev) => {
      const next = { ...prev }
      if (JSON.stringify(current) === JSON.stringify(draft)) delete next[team.id]
      else next[team.id] = draft
      return next
    })
  }

  function addMember() {
    update({ members: [...team.members, { name: '', role: '' }] })
    requestAnimationFrame(() =>
      form.current?.querySelector<HTMLInputElement>(`[name=member-${team.members.length}]`)?.focus(),
    )
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || paused || !changed) return
    const names = team.members.map((m) => m.name.trim())
    if (
      !companyName.trim() ||
      !team.name.trim() ||
      !team.goal.trim() ||
      team.members.some((m) => !m.name.trim() || !m.role.trim())
    ) {
      return setError('会社名、部門名、目標、全員の名前と職務を入力してください。')
    }
    if (teams.some((t) => t.id !== team.id && t.name === team.name.trim())) {
      return setError('同名の部門があります。別の部門名を入力してください。')
    }
    if (new Set(names).size !== names.length)
      return setError('同じ部門ではAI社員に別々の名前を付けてください。')
    if (await send({ action: 'org', team, company: companyName })) {
      setDrafts((prev) => {
        const next = { ...prev }
        delete next[team.id]
        return next
      })
      setCompanyDraft(null)
      if (!team.id) setCreated(team.name.trim())
    }
  }

  return (
    <div className="org-layout">
      <aside className="org-directory">
        <div className="org-summary">
          <span className="org-company-icon">
            <Building2 size={23} />
          </span>
          <div>
            <h2>{company || '会社名未登録'}</h2>
            <p>
              {teams.length}部門 ・ AI社員 {employeeCount}人{demo && '（秘書含む）'}
            </p>
          </div>
        </div>
        {!first && (
          <nav aria-label="部門一覧">
            {teams.map((t) => {
              const Icon =
                demo && t.id === 'pr' ? Megaphone : demo && t.id === 'sec' ? ShieldCheck : Network
              return (
                <a
                  key={t.id}
                  href={'#org/' + t.id}
                  className="org-branch"
                  aria-current={current.id === t.id ? 'page' : undefined}
                >
                  <span className={`org-symbol org-symbol-${demo && t.id === 'sec' ? 'blue' : 'green'}`}>
                    <Icon size={19} />
                  </span>
                  <span>
                    <strong>{t.name}</strong>
                    <small>
                      {(demo && workflow(t.id)) || '設定のみ'} ・ {t.members.length}人
                    </small>
                  </span>
                  {drafts[t.id] ? (
                    <span className="org-dot" aria-label="未保存" />
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </a>
              )
            })}
            <button
              type="button"
              className="org-add-team"
              onClick={() => {
                location.hash = '#org/new'
              }}
              disabled={busy || full}
              aria-current={!current.id}
            >
              <Plus size={17} />
              {full ? '部門数の上限（20）' : drafts[''] ? '新しい部門の編集中' : '部門を追加'}
            </button>
          </nav>
        )}
        <p className="org-guide">
          <Info size={16} />
          {demo
            ? '業務を実行できるのは最初の2部門です。追加した部門では目標と社員の設定を保存できます。'
            : 'ここでは組織の設定を保存します。AI社員が自動で業務を始めることはありません。'}
        </p>
      </aside>

      <form className="org-editor" ref={form} onSubmit={save} autoComplete="off">
        <header className="org-heading">
          <h2>{first ? '最初の部門を作成' : current.name || '新しい部門'}</h2>
          <span className={linked ? 'org-connected' : 'org-config'}>
            {linked ? `${linked}と連携` : '設定のみ'}
          </span>
        </header>
        {first && (
          <p className="org-intro">
            会社名、部門名、目標を入力し、AI社員の名前と職務を1人分以上登録してください。
          </p>
        )}
        <fieldset disabled={busy}>
          <div className="org-fields">
            <label>
              会社名
              <input
                name="company"
                value={companyName}
                maxLength={36}
                required
                onChange={(e) => {
                  setError('')
                  setCompanyDraft(e.target.value)
                }}
              />
            </label>
            <label>
              部門名
              <input
                name="team"
                value={team.name}
                placeholder={demo ? '例　営業企画部' : undefined}
                maxLength={26}
                required
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
          </div>
          <label>
            部門の目標
            <textarea
              value={team.goal}
              rows={2}
              maxLength={160}
              required
              placeholder={demo ? '例　商談の記録から、次に取るべき行動を提案する' : undefined}
              onChange={(e) => update({ goal: e.target.value })}
            />
          </label>

          <div className="org-roster-heading">
            <h3>
              AI社員 <span>{team.id ? `${team.members.length} / 12人` : '1〜12人'}</span>
            </h3>
            <button className="btn" type="button" disabled={team.members.length >= 12} onClick={addMember}>
              <UserRoundPlus size={16} />
              AI社員を追加
            </button>
          </div>
          <div className="org-row org-columns" aria-hidden="true">
            <span />
            <span>名前</span>
            <span>職務</span>
          </div>
          {team.members.map((member, i) => {
            const fixed = !!linked && i < 3 && !!current.members[i]?.role.trim()
            function editMember(field: 'name' | 'role', value: string) {
              update({ members: team.members.map((m, j) => (i === j ? { ...m, [field]: value } : m)) })
            }
            return (
              <div className="org-row" key={i}>
                <span className="org-initial" aria-hidden="true">
                  {Array.from(member.name.trim())[0] ?? i + 1}
                </span>
                <input
                  value={member.name}
                  aria-label={`${i + 1}人目の名前`}
                  name={`member-${i}`}
                  placeholder={demo ? '例　青木' : undefined}
                  maxLength={20}
                  required
                  onChange={(e) => editMember('name', e.target.value)}
                />
                <input
                  value={member.role}
                  aria-label={`${i + 1}人目の職務`}
                  readOnly={fixed}
                  placeholder={demo ? '例　調査' : undefined}
                  maxLength={20}
                  required
                  onChange={(e) => editMember('role', e.target.value)}
                />
                {fixed ? (
                  <LockKeyhole size={15} aria-label="業務に必要な職務" />
                ) : (
                  <button
                    type="button"
                    className="org-remove"
                    aria-label={`${member.name || i + 1 + '人目'}を外す`}
                    disabled={team.members.length === 1}
                    onClick={() => update({ members: team.members.filter((_, j) => j !== i) })}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </div>
            )
          })}
          {linked && (
            <p className="org-explain">
              鍵の付いた3つの職務は業務に必要なため、名前だけ変更できます。追加した社員は名簿に登録されます。
            </p>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="org-error">
            {error}
          </p>
        )}
        <div className="org-footer">
          <p aria-live="polite">
            {paused
              ? '業務を再開すると保存できます。'
              : !first && companyName !== company
                ? '会社名の変更は全部門に反映されます。'
                : changed
                  ? '未保存の変更があります。'
                  : ''}
          </p>
          <button className="btn primary" type="submit" disabled={busy || paused || !changed}>
            <Check size={17} />
            {team.id ? '変更を保存' : '部門を作成'}
          </button>
        </div>
      </form>
    </div>
  )
}

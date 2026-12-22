import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronRight,
  Compass,
  FileText,
  LockKeyhole,
  MessagesSquare,
  PenLine,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { CompanyNarrative, NarrativeFields, NarrativeSource } from '../server/schema'
import { limits } from '../server/limits'
import { boardNames, vivantPurpose, type BoardRole } from '../server/headquarters'
import { makeNarrative, narrativeKeys, narrativeRules } from '../server/narrative'
import type { Props } from './Studio'
import { NarrativeSources, SourceLink } from './NarrativeSources'
import { CompanySite } from './CompanySite'
import { SelectedResearch } from './CompanyResearch'
import { ResearchReview } from './ResearchReview'
import { HayatoPortrait } from './Hayato'
import './Narrative.css'

type Key = keyof NarrativeFields
type NarrativeProps = Pick<Props, 'data' | 'send' | 'busy'> & { open: boolean; onClose: () => void }
const modes = [
  ['direct', '直接入力', PenLine],
  ['guide', '一問ずつ', MessagesSquare],
  ['sources', '資料から入力', FileText],
] as const
type Mode = (typeof modes)[number][0]
const questions: Record<Key, string> = {
  mission: '誰の、どんな課題を解決する会社ですか？',
  vision: 'その課題が解決した先に、どんな未来を目指しますか？',
  values: '日々の仕事で、必ず大切にしたい考え方や行動は何ですか？',
  story: '創業のきっかけや、今の考え方につながった出来事を教えてください。',
  priorities: '品質、速度、費用などが両立しないとき、何を優先しますか？',
  boundaries: '人間が判断すること、AIに任せない操作は何ですか？',
}
const roles = Object.keys(boardNames) as BoardRole[]
const definition = (base?: CompanyNarrative) =>
  Object.fromEntries(narrativeKeys.map((key) => [key, base?.[key] ?? ''])) as NarrativeFields

function References({ items, remove }: { items: NarrativeSource[]; remove?: (index: number) => void }) {
  if (!items.length) return null
  return (
    <section className="narrative-references">
      <h3>
        <BookOpen />
        出典{' '}
        <span>
          {items.length} / {limits.materials.citations}
        </span>
      </h3>
      {items.map(({ name, url, kind, quotes, pages }, index) => (
        <div key={index}>
          <details>
            <summary>
              {kind === 'pdf' && 'PDF  ·  '}
              {name}
            </summary>
            {url && <SourceLink source={{ name: url, url }} />}
            {narrativeKeys.map(
              (key) =>
                quotes[key] && (
                  <blockquote key={key}>
                    <b>
                      {narrativeRules[key].title}
                      {pages?.[key] && (
                        <SourceLink source={{ name: '引用箇所を開く', url, kind }} page={pages[key]} />
                      )}
                    </b>
                    {quotes[key]}
                  </blockquote>
                ),
            )}
          </details>
          {remove && (
            <button
              className="square"
              type="button"
              aria-label={name + 'を出典から外す'}
              onClick={() => remove(index)}
            >
              <X />
            </button>
          )}
        </div>
      ))}
    </section>
  )
}

function Readout({ value }: { value: CompanyNarrative }) {
  return (
    <div className="narrative-report">
      <section>
        <h3>
          <BookOpen />
          会社のナラティブ
        </h3>
        <dl>
          {narrativeKeys.map((key) => (
            <div key={key}>
              <dt>{narrativeRules[key].title}</dt>
              <dd>{value[key] || (key === 'story' ? '未記入' : '未確定')}</dd>
            </div>
          ))}
        </dl>
        <References items={value.sources ?? []} />
        {value.research && <SelectedResearch research={value.research} />}
      </section>
      <section>
        <h3>
          <Compass />
          AI経営ボードの行動指針
        </h3>
        {roles.map((role) => (
          <article key={role}>
            <b>{role}</b>
            <strong>{boardNames[role]}</strong>
            <p>{value.principles[role]}</p>
          </article>
        ))}
      </section>
    </div>
  )
}

// Mount a fresh editor on open. Polling can update the live dashboard while
// the user types, but must never replace their draft or its base revision.
export function Narrative(props: NarrativeProps) {
  return props.open ? <Editor {...props} /> : null
}
function Editor({ data, send, busy, onClose }: NarrativeProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [base] = useState(data.state.narrative)
  const [shown, setShown] = useState(base)
  const [fields, setFields] = useState(() => definition(base))
  const [sources, setSources] = useState(base?.sources ?? [])
  const [research, setResearch] = useState(base?.research)
  const [scanned, setScanned] = useState(false)
  const [followUp, setFollowUp] = useState(false)
  const [decisions, setDecisions] = useState<Partial<Record<Key, boolean>>>({})
  const [mode, setMode] = useState<Mode>('direct')
  const [step, setStep] = useState(0)
  const [screen, setScreen] = useState<'read' | 'edit' | 'review'>(base ? 'read' : 'edit')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [reading, setReading] = useState(false)
  const [discard, setDiscard] = useState(false)
  const version = base?.version ?? 0
  const stale = version !== (data.state.narrative?.version ?? 0)
  const current = narrativeKeys[step]
  const pending = narrativeKeys.filter((key) => decisions[key] === false)
  const missing = narrativeKeys.filter(
    (key) => key !== 'story' && (!fields[key].trim() || pending.includes(key)),
  )
  const remaining = missing.find((key) => key !== current)
  const last = followUp ? !remaining : step === narrativeKeys.length - 1
  const editing = screen === 'edit',
    reviewing = screen === 'review'
  const dirty =
    JSON.stringify(definition(base)) !== JSON.stringify(fields) ||
    JSON.stringify(base?.sources ?? []) !== JSON.stringify(sources) ||
    JSON.stringify(base?.research) !== JSON.stringify(research)
  const history = base ? [base, ...(data.state.narrativeHistory ?? [])] : []
  const guided = editing && mode === 'guide'
  const [preview, setPreview] = useState<CompanyNarrative>()

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  function move(next: typeof screen, focus?: Key) {
    setScreen(next)
    setError('')
    setMessage('')
    setDiscard(false)
    body.current?.scrollTo(0, 0)
    if (focus)
      requestAnimationFrame(() =>
        dialog.current?.querySelector<HTMLTextAreaElement>('#narrative-' + focus)?.focus(),
      )
  }
  function close() {
    if (saving) return
    if (dirty) setDiscard(true)
    else onClose()
  }
  function editField(key: Key) {
    const { title, limit } = narrativeRules[key]
    const length = fields[key].length
    const decision = key === 'priorities' || key === 'boundaries'
    const evidence = sources.filter((item) => item.quotes[key])
    return (
      <div key={key} className="narrative-field">
        <div>
          <label htmlFor={'narrative-' + key}>{title}</label>
          {key === 'story' && <small>任意</small>}
          {scanned && decision && <small>自社で決定</small>}
          {scanned && !decision && key !== 'story' && !fields[key].trim() && <small>要補足</small>}
          <small className="narrative-counter" data-invalid={length > limit}>
            {length} / {limit}
          </small>
        </div>
        <textarea
          id={'narrative-' + key}
          value={fields[key]}
          required={key !== 'story'}
          rows={guided ? 5 : 2}
          placeholder={guided ? 'ここに回答を入力' : questions[key]}
          aria-invalid={length > limit}
          onChange={(e) => {
            setFields({ ...fields, [key]: e.target.value })
            if (decisions[key] !== undefined)
              setDecisions({ ...decisions, [key]: e.target.value.trim() ? false : undefined })
            if (!e.target.value.trim() && evidence.length)
              setSources(
                sources
                  .map((source) => {
                    const quotes = { ...source.quotes }
                    const pages = { ...source.pages }
                    delete quotes[key]
                    delete pages[key]
                    return { ...source, quotes, pages: Object.keys(pages).length ? pages : undefined }
                  })
                  .filter((source) => Object.keys(source.quotes).length),
              )
            setError('')
            setMessage('')
            setDiscard(false)
          }}
        />
        {!!evidence.length && (
          <details className="narrative-evidence">
            <summary>
              出典を確認　{evidence.length}件{evidence.some((item) => item.kind === 'pdf') && ' · PDF'}
            </summary>
            {evidence.map((source, index) => (
              <blockquote key={index}>
                <SourceLink source={source} page={source.pages?.[key]} />
                <p>{source.quotes[key]}</p>
              </blockquote>
            ))}
          </details>
        )}
        {decisions[key] !== undefined && (
          <label className="narrative-option narrative-confirm">
            <input
              type="checkbox"
              checked={decisions[key]}
              onChange={(e) => {
                setDecisions({ ...decisions, [key]: e.target.checked })
                setError('')
              }}
            />
            <span>{key === 'priorities' ? 'この優先順位を採用する' : 'この判断・操作をAIに委ねない'}</span>
          </label>
        )}
      </div>
    )
  }
  function navigate(index: number) {
    setStep(index)
    move('edit', narrativeKeys[index])
  }
  function askMissing() {
    setMode('guide')
    setFollowUp(true)
    navigate(narrativeKeys.indexOf(missing[0]))
  }
  function unanswered() {
    if (!missing.length) return null
    return (
      <aside className="narrative-unanswered">
        <HayatoPortrait decorative />
        <div>
          <b>確認が必要な項目　{missing.length}件</b>
          <p>{missing.map((key) => narrativeRules[key].title).join('、')}</p>
          <small>未確定のまま行動指針を確認できます。登録前に入力や採用の確認を済ませてください。</small>
        </div>
        <button className="secondary" type="button" onClick={askMissing}>
          ハヤトの質問に答える
        </button>
      </aside>
    )
  }
  function next() {
    try {
      if (guided && !last) {
        if (current !== 'story' && !fields[current].trim())
          throw Error(narrativeRules[current].title + 'を入力してください。')
        if (fields[current].trim().length > narrativeRules[current].limit)
          throw Error('表示の文字数以内で入力してください。')
        if (pending.includes(current))
          throw Error(narrativeRules[current].title + 'の採用を確認してください。')
        navigate(followUp && remaining ? narrativeKeys.indexOf(remaining) : step + 1)
        return
      }
      if (research?.profile.some((item) => !item.value.trim())) {
        setMode('direct')
        move('edit')
        throw Error('会社の特徴の訂正欄に入力するか、空欄の項目の選択を外してください。')
      }
      const draft = { ...fields }
      for (const key of pending) draft[key] = ''
      const value = makeNarrative(draft, version + 1, scanned)
      setPreview({ ...value, sources, research })
      move('review')
    } catch (e) {
      const issue = e instanceof Error ? e.message : '入力内容を確認してください。'
      const key = narrativeKeys.find((k) => issue.startsWith(narrativeRules[k].title))
      if (key) navigate(narrativeKeys.indexOf(key))
      setError(issue)
    }
  }
  function extract(values: Partial<NarrativeFields>, items: NarrativeSource[], site?: string) {
    if (stale) return
    if (site) setScanned(true)
    setError('')
    setMessage('')
    const keys = narrativeKeys.filter((key) => !fields[key].trim() && values[key]?.trim())
    if (!keys.length) {
      if (site) {
        setMessage('入力済みの内容を残しました。サイトの候補と出典を確認できます。')
        return
      }
      setError('反映できる空欄がありません。差し替えたい項目は直接入力で空にしてください。')
      return
    }
    const refs = structuredClone(sources)
    for (const item of items) {
      const quotes = Object.fromEntries(
        keys.filter((key) => item.quotes[key]).map((key) => [key, item.quotes[key]]),
      )
      if (!Object.keys(quotes).length) continue
      const pages = Object.fromEntries(
        keys.filter((key) => item.quotes[key] && item.pages?.[key]).map((key) => [key, item.pages![key]]),
      )
      const known = refs.find((r) => r.name === item.name && r.url === item.url)
      if (known) {
        Object.assign(known.quotes, quotes)
        if (Object.keys(pages).length) known.pages = { ...known.pages, ...pages }
      } else refs.push({ ...item, quotes, pages: Object.keys(pages).length ? pages : undefined })
    }
    if (refs.length > limits.materials.citations) {
      setError(
        `出典は合計${limits.materials.citations}件までです。不要な出典を外してから、もう一度反映してください。`,
      )
      return
    }
    const updated = { ...fields }
    for (const key of keys) updated[key] = values[key]!
    setFields(updated)
    setSources(refs)
    if (site) {
      if (!research) setResearch({ url: site, profile: [], strategy: [] })
      const nextDecisions = { ...decisions }
      for (const key of keys) if (key === 'priorities' || key === 'boundaries') nextDecisions[key] = false
      setDecisions(nextDecisions)
    } else {
      setMode('direct')
      move('edit')
    }
    setMessage(keys.length + '項目の空欄を補いました。原文と照らし合わせて、必要な箇所を修正してください。')
  }
  async function save() {
    if (!reviewing || !preview || busy || saving || stale || missing.length || !dirty) return
    setSaving(true)
    setError('')
    try {
      if (
        await send({ action: 'narrative', fields: definition(preview), version, sources, research }, true)
      )
        onClose()
      else setError('保存を確認できませんでした。接続と作戦室の表示をご確認ください。')
    } catch {
      setError('保存できませんでした。入力はこの画面に残っています。')
    } finally {
      setSaving(false)
    }
  }
  const issue = stale ? '別の画面で改訂されました。内容を控えてから、開き直してください。' : error
  return (
    <dialog
      className="narrative-dialog"
      ref={dialog}
      aria-labelledby="narrative-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <span className="narrative-icon">
          <Compass />
        </span>
        <div>
          <small>
            AI経営ボード　/　
            {screen === 'read'
              ? '第' + shown?.version + '版'
              : version
                ? '第' + (version + 1) + '版の作成'
                : '初回登録'}
          </small>
          <h2 id="narrative-title">{reviewing ? '行動指針の確認' : '会社のナラティブ'}</h2>
        </div>
        <button className="square" type="button" disabled={saving} aria-label="閉じる" onClick={close}>
          <X />
        </button>
      </header>
      <div className="narrative-scroll" ref={body}>
        <aside className="narrative-purpose">
          <h3>
            <LockKeyhole aria-hidden="true" />
            Vivantの目的
          </h3>
          <p>{vivantPurpose}</p>
        </aside>
        <div hidden={!editing || mode !== 'direct'}>
          <CompanySite
            data={data}
            disabled={stale}
            fields={fields}
            setReading={setReading}
            onExtract={extract}
            research={research}
            onResearch={setResearch}
          />
        </div>
        {editing && (
          <>
            <p>会社のナラティブから、経営ボード5名の行動指針を作成します。</p>
            <div className="narrative-modes" role="group" aria-label="入力方法">
              {modes.map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={mode === key}
                  disabled={reading && key !== mode}
                  onClick={() => {
                    setMode(key)
                    setFollowUp(false)
                    move('edit')
                  }}
                >
                  <Icon />
                  {label}
                </button>
              ))}
            </div>
            {message && (
              <p role="status" className="narrative-message">
                {message}
              </p>
            )}
            {mode === 'direct' && scanned && !reading && unanswered()}
            {mode === 'direct' && <div className="narrative-grid">{narrativeKeys.map(editField)}</div>}
            {guided && (
              <div className="narrative-guide">
                <ol>
                  {narrativeKeys.map((key, i) => (
                    <li key={key}>
                      <button
                        type="button"
                        aria-current={step === i ? 'step' : undefined}
                        onClick={() => navigate(i)}
                      >
                        {fields[key].trim() && !pending.includes(key) ? <Check /> : i + 1}
                        <span>{narrativeRules[key].title}</span>
                      </button>
                    </li>
                  ))}
                </ol>
                <div>
                  <div className="narrative-prompt">
                    <HayatoPortrait decorative />
                    <div>
                      <small>
                        AIハヤトの入力ガイド　{step + 1} / {narrativeKeys.length}
                      </small>
                      {followUp && research?.scope && <small>適用範囲　{research.scope}</small>}
                      {followUp && current === 'priorities' && research?.strategy[0] && (
                        <small>採用する経営戦略　{research.strategy[0].text}</small>
                      )}
                      <p>{questions[current]}</p>
                      {followUp && current === 'boundaries' && (
                        <small>
                          契約の締結、送金、対外発信など、人が最終判断する操作を具体的に挙げてください。
                        </small>
                      )}
                    </div>
                  </div>
                  {editField(current)}
                  <small>定型の質問です。回答は入力中にモデルへ送信されません。</small>
                </div>
              </div>
            )}
          </>
        )}
        <div hidden={!editing || mode !== 'sources'}>
          <NarrativeSources data={data} onExtract={extract} />
        </div>
        {editing && (
          <References
            items={sources}
            remove={(index) => {
              setSources(sources.filter((_, i) => i !== index))
              setError('')
            }}
          />
        )}
        {screen === 'read' && shown && (
          <>
            <div className="narrative-version">
              {history.length > 1 && (
                <select
                  aria-label="ナラティブの版"
                  value={shown.version}
                  onChange={(e) => setShown(history.find((v) => v.version === Number(e.target.value)))}
                >
                  {history.map((v) => (
                    <option value={v.version} key={v.version}>
                      第{v.version}版{v.version === version ? '（現行）' : ''}
                    </option>
                  ))}
                </select>
              )}
              <small>
                {new Date(shown.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })} JST 登録
              </small>
            </div>
            {shown.version === version && shown.research && <ResearchReview key={shown.at} value={shown} />}
            <Readout value={shown} />
          </>
        )}
        {reviewing && unanswered()}
        {reviewing && (
          <div className="narrative-disclosure">
            <ShieldCheck />
            <div>
              <p>
                審議では、AI経営ボード5名と分析・業務設計・組織設計・接続設計の各担当が使うモデルに6項目を送ります。ボードの各担当には自身の行動指針も渡します。出典のファイル名・URL・抜粋は審議に送りません。
              </p>
              {research && (
                <p>
                  採用した経営戦略の本文と適用範囲もボードの審議に送ります。会社の推定情報、URL、引用文は送りません。
                </p>
              )}
              {(base || data.state.assignments.length > 0) && (
                <p>変更を反映すると、全業務をいったん停止し、新しい基準で順に再審議します。</p>
              )}
            </div>
          </div>
        )}
        {reviewing && preview && <Readout value={preview} />}
      </div>
      <footer>
        {issue && <p role="alert">{issue}</p>}
        {discard ? (
          <div className="narrative-controls">
            <strong>未保存の変更を破棄しますか？</strong>
            <button type="button" className="secondary" onClick={onClose}>
              破棄して閉じる
            </button>
            <button type="button" className="primary" onClick={() => setDiscard(false)}>
              編集を続ける
            </button>
          </div>
        ) : (
          <div className="narrative-controls">
            {screen === 'read' && (
              <>
                <button type="button" className="link" onClick={onClose}>
                  閉じる
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={stale || shown?.version !== version}
                  onClick={() => move('edit')}
                >
                  <PenLine />
                  改訂する
                </button>
              </>
            )}
            {editing && (
              <>
                {guided && step > 0 && !followUp ? (
                  <button type="button" className="link" onClick={() => navigate(step - 1)}>
                    <ArrowLeft />
                    戻る
                  </button>
                ) : (
                  <button type="button" className="link" onClick={close}>
                    {base ? 'キャンセル' : 'あとで登録'}
                  </button>
                )}
                {mode !== 'sources' && (
                  <button type="button" className="primary" onClick={next} disabled={stale || reading}>
                    {guided && !last ? '次へ' : '行動指針を確認'}
                    <ChevronRight />
                  </button>
                )}
              </>
            )}
            {reviewing && (
              <>
                <button type="button" className="link" onClick={() => move('edit')} disabled={saving}>
                  <ArrowLeft />
                  入力に戻る
                </button>
                {busy && !saving && <small>処理終了後に保存できます</small>}
                <button
                  type="button"
                  className="primary"
                  disabled={busy || saving || stale || !dirty || !!missing.length}
                  onClick={save}
                >
                  {saving ? '保存中…' : !dirty ? '変更なし' : base ? '改訂する' : '登録する'}
                  <ArrowRight />
                </button>
              </>
            )}
          </div>
        )}
      </footer>
    </dialog>
  )
}

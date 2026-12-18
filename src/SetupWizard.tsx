import { useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  BookOpen,
  Check,
  CircleAlert,
  CircleCheck,
  Compass,
  Database,
  Eye,
  LoaderCircle,
  MessageSquare,
  Play,
  RefreshCw,
  ScanText,
  ShieldCheck,
  SlidersHorizontal,
  TextSearch,
} from 'lucide-react'
import type { Dashboard, ModelPlugin } from '../server/schema'
import { serviceOperations } from '../server/azureServices'
import { serviceOf } from './connectionCategories'
import { HayatoPortrait } from './Hayato'
import { Source } from './ModelFacts'
import { ModelPluginDialog, PluginAction, pluginStatus, type Configure } from './ModelPlugin'
import type { Props } from './Studio'
import './SetupWizard.css'

const steps = [
  ['モデル台帳', '台帳', '公式のモデル情報を取得', Database],
  ['AIハヤト', '連絡官', 'AIハヤトとの会話', MessageSquare],
  ['運用モデル', 'モデル', '定例業務と審議のモデル', SlidersHorizontal],
  ['企業の原則', '原則', '経営ボードの判断基準', Compass],
  ['最終確認', '確認', '自動運用の開始前に', ShieldCheck],
] as const

type Choices = { execution?: string; board?: string }
const enabled = (m?: ModelPlugin) => m?.status === 'enabled' && !m.reason
const profiles = {
  fast: '軽量・応答重視',
  general: '汎用・文書作成',
  analytical: '高推論・照合と判断',
  deep: '高推論・複雑な分析',
}

function Retirement({ plugin }: { plugin?: ModelPlugin }) {
  if (!plugin?.retirement || !plugin.retiringSoon) return null
  return (
    <small className="setup-warning">
      {plugin.retirement} 廃止予定。長期運用には別の接続を検討してください。
    </small>
  )
}

function Connection({ plugin, configure }: { plugin: ModelPlugin; configure?: Configure }) {
  const badge = pluginStatus(plugin)
  return (
    <div className="setup-connection connection-state">
      <span data-status={badge.tone}>{badge.label}</span>
      {configure ? (
        <PluginAction plugin={plugin} configure={configure} />
      ) : (
        <button className="link plugin-action" type="button" disabled>
          {plugin.status === 'candidate' ? '登録' : '接続設定'}
        </button>
      )}
    </div>
  )
}

function Catalog({ data, send, busy }: Props) {
  const catalog = data.officialCatalog
  const issue = data.catalogIssue ?? data.state.catalogIssue
  if (!catalog?.models.length)
    return (
      <div className="setup-notice" role="status" data-warning={!!issue}>
        {issue ? <CircleAlert aria-hidden /> : <LoaderCircle className="setup-spin" aria-hidden />}
        <div>
          <b>{issue ? '台帳を取得できませんでした' : 'Microsoft Learn から取得しています'}</b>
          <p>{issue || '提供モデルとバージョン別の廃止情報を照合します。取得が終わると次へ進めます。'}</p>
          {issue && (
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => void send({ action: 'refreshCatalog' }, true)}
            >
              <RefreshCw aria-hidden />
              再取得
            </button>
          )}
        </div>
      </div>
    )
  const models = (data.modelPlugins ?? []).filter((m) => !serviceOf(m))
  return (
    <>
      <div className="setup-notice" role="status">
        <CircleCheck aria-hidden />
        <div>
          <b>モデル台帳を取得しました</b>
          <p>
            Foundry のグローバル標準モデル {models.length} 件
            {catalog.services?.length
              ? `、提供中の Azure AI サービス ${catalog.services.filter((s) => s.state === 'available').length} 件`
              : ''}
            を確認しました。 次に、組織で利用するモデルを選びます。
          </p>
          {catalog.servicesWarning && <small className="setup-warning">{catalog.servicesWarning}</small>}
        </div>
      </div>
      <Source catalog={catalog} />
    </>
  )
}

function DocumentServices({ data, configure }: { data: Dashboard; configure?: Configure }) {
  const options = [
    [serviceOperations.read.id, 'Azure Document Intelligence', 'スキャンPDFの文字を読み取る', ScanText],
    [serviceOperations.language.id, 'Azure Language', '長い資料から重要な語句を探す', TextSearch],
  ] as const
  return (
    <section className="setup-purpose" aria-label="企業資料の読み取り">
      <h3>資料の読み取りを補助するサービス（任意）</h3>
      <p>
        通常のWebページと文字を含むPDFは、設定済みのテキストモデルで整理できます。追加サービスは有効化したあと、取り込みごとに利用を選べます。
      </p>
      <div className="setup-models" style={{ marginTop: 12 }}>
        {options.map(([id, name, purpose, Icon]) => {
          const plugin = data.modelPlugins?.find((p) => p.id === id)
          return (
            <div className="setup-model" key={id}>
              <Icon aria-hidden />
              <div>
                <small>{purpose}</small>
                <b>{plugin?.name ?? name}</b>
                {plugin?.reason && <small className="setup-warning">{plugin.reason}</small>}
                {!plugin && <small>モデル台帳の更新後に設定できます。</small>}
              </div>
              {plugin && <Connection plugin={plugin} configure={configure} />}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Conversation({ data, configure }: { data: Dashboard; configure?: Configure }) {
  const text = data.modelPlugins?.find((m) => m.id === data.setupOptions?.text)
  return (
    <>
      <p>
        短い相談や相づちには、応答の速い軽量モデルが向いています。音声では、話しながら聞けるリアルタイム音声モデルを使います。
      </p>
      <div className="setup-models">
        {(
          [
            [data.setupOptions?.text, 'テキスト会話', MessageSquare],
            [data.setupOptions?.voice, '音声会話（任意）', AudioLines],
          ] as const
        ).map(([id, label, Icon]) => {
          const plugin = data.modelPlugins?.find((m) => m.id === id)
          return (
            <div className="setup-model" key={label}>
              <Icon aria-hidden />
              <div>
                <small>{label}</small>
                <b>{plugin?.name ?? id}</b>
                {plugin?.reason && <small className="setup-warning">{plugin.reason}</small>}
                {!plugin?.reason && <Retirement plugin={plugin} />}
              </div>
              {plugin ? (
                <Connection plugin={plugin} configure={configure} />
              ) : (
                <small className="setup-warning">台帳に掲載なし</small>
              )}
            </div>
          )
        })}
      </div>
      {configure && enabled(text) && !data.organization?.model && (
        <p role="status" className="setup-warning">
          この接続はAIハヤトの会話には許可されていません。接続設定から無効化し、会話に使える接続先を登録してください。
        </p>
      )}
      <small>テキストだけで始められます。音声はあとから追加でき、有効にすると通話ボタンが使えます。</small>
    </>
  )
}

function Purpose({
  label,
  guidance,
  effort,
  plugins,
  allowed,
  selected,
  shared,
  choose,
  configure,
}: {
  label: string
  guidance: string
  effort: 'medium' | 'high'
  plugins: ModelPlugin[]
  allowed: string[]
  selected?: string
  shared?: boolean
  choose: (id: string) => void
  configure?: Configure
}) {
  const selectedModel = plugins.find((m) => m.id === selected)
  return (
    <div className="setup-purpose">
      <div className="setup-purpose-title">
        <label htmlFor={'setup-model-' + effort}>{label}</label>
        <span>
          推論強度　{effort === 'medium' ? '中' : '高'}（{effort}）
        </span>
      </div>
      <p id={'setup-guidance-' + effort}>{guidance}</p>
      <select
        id={'setup-model-' + effort}
        aria-describedby={'setup-guidance-' + effort}
        value={selectedModel?.id ?? ''}
        disabled={!plugins.length}
        onChange={(e) => choose(e.target.value)}
      >
        <option value="">
          {plugins.length ? 'モデルを選択してください' : '選択できるモデルがありません'}
        </option>
        {plugins.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
            {m.reasoningProfile && ' · ' + profiles[m.reasoningProfile]}
            {m.id !== selected &&
              ' · ' +
                (allowed.includes(m.id)
                  ? '利用可'
                  : enabled(m)
                    ? '用途未対応'
                    : m.status === 'registered'
                      ? '無効'
                      : '未登録')}
            {m.retiringSoon && '（廃止間近）'}
          </option>
        ))}
      </select>
      {!shared && <Retirement plugin={selectedModel} />}
      {selectedModel &&
        (shared && (!enabled(selectedModel) || allowed.includes(selectedModel.id)) ? (
          <small>実行モデルと同じ接続を使います。</small>
        ) : (
          <div className="setup-purpose-details">
            <small
              className={
                enabled(selectedModel) && !allowed.includes(selectedModel.id) ? 'setup-warning' : ''
              }
            >
              {enabled(selectedModel) && !allowed.includes(selectedModel.id)
                ? 'この接続では利用できません。接続設定を確認してください。'
                : selectedModel.purpose}
            </small>
            {!shared && <Connection plugin={selectedModel} configure={configure} />}
          </div>
        ))}
    </div>
  )
}

function ReviewScope() {
  return (
    <details className="setup-review">
      <summary>運用開始後のモデル点検と自動切替</summary>
      <p>
        廃止予定を毎日点検します。ハヤトの会話や経営ボードの審議を含む共通モデルは廃止の90日前から、個別業務の工程は30日前から切り替えを検討します。
      </p>
      <p>
        利用を許可したモデルだけを試し、試行の前後に経営ボード全員が承認すると切り替わります。代替候補がない場合は、作戦室と外部接続に準備の案内が届きます。
      </p>
    </details>
  )
}

function Summary({ data, preview }: { data: Dashboard; preview?: Choices }) {
  const { narrative, setup } = data.state
  const name = (id?: string) =>
    data.modelPlugins?.find((m) => m.id === id)?.name ?? data.endpoints.find((m) => m.id === id)?.name ?? id
  const execution = preview ? preview.execution : (data.setupOptions?.activeExecution ?? setup?.execution)
  const boardId = preview ? preview.board : (data.setupOptions?.activeBoard ?? setup?.board)
  const board = name(boardId) ?? (!preview ? data.boardRoute?.name : undefined)
  function warning(id?: string) {
    const plugin = data.modelPlugins?.find((m) => m.id === id)
    if (!plugin || preview) return null
    return enabled(plugin) ? (
      <Retirement plugin={plugin} />
    ) : (
      <small className="setup-warning">{plugin.reason ?? '接続が無効です。'}</small>
    )
  }
  return (
    <dl className="setup-summary">
      <dt>テキスト会話</dt>
      <dd>
        {name(data.organization?.model) ?? '未設定'}
        {warning(data.setupOptions?.text)}
      </dd>
      <dt>音声会話</dt>
      <dd>
        {data.organization?.voice ? (data.voice?.name ?? name(data.setupOptions?.voice)) : 'オフ'}
        {data.organization?.voice && warning(data.setupOptions?.voice)}
      </dd>
      <dt>定例業務の実行</dt>
      <dd>
        {execution
          ? name(execution) + ' · medium'
          : preview
            ? '未選択'
            : (name(data.organization?.model) ?? '未設定')}
        {warning(execution)}
      </dd>
      <dt>経営ボードの審議</dt>
      <dd>
        {board ? board + ' · high' : '未設定'}
        {warning(boardId)}
      </dd>
      <dt>企業の原則</dt>
      <dd>{narrative ? '第' + narrative.version + '版' : '未登録'}</dd>
    </dl>
  )
}

export function SetupWizard(props: Props & { error?: string }) {
  const { data, send, busy } = props
  const { setup, narrative } = data.state
  const { execution = [], board = [] } = data.setupOptions ?? {}
  const plugins = data.modelPlugins ?? []
  const readOnly = !setup || !!setup.completedAt
  const [guide, showGuide] = useState(false)
  // Keep uncommitted choices across model registration dialogs, but never
  // persist inputs or permissions in browser storage.
  const [draft, setDraft] = useState<Choices>()
  const choices = draft ?? setup ?? {}
  const chosen =
    choices.execution &&
    execution.includes(choices.execution) &&
    choices.board &&
    board.includes(choices.board)
  // If a model was reconnected elsewhere, the same ID can refer to a new
  // deployment. Reconfirm its usage before trying to start with stale grants.
  const selectionsMatch = chosen && choices.execution === setup?.execution && choices.board === setup?.board
  const saved =
    selectionsMatch &&
    [data.setupOptions?.text, choices.execution, choices.board].every((id) => {
      const grant = data.state.modelGrants?.find((g) => g.id === id && g.enabled)
      return id && grant?.binding && setup?.bindings?.[id] === grant.binding
    })
  const complete = [
    !!data.officialCatalog?.models.length,
    !!data.organization?.model && enabled(plugins.find((m) => m.id === data.setupOptions?.text)),
    !!saved,
    !!narrative,
    false,
  ]
  const first = readOnly ? steps.length - 1 : complete.indexOf(false)
  const [requested, setStep] = useState(first)
  const current = Math.min(requested, first)
  const [selected, select] = useState<string>()
  const dialog = !readOnly && plugins.find((m) => m.id === selected)
  const configure = readOnly ? undefined : (plugin: ModelPlugin) => select(plugin.id)
  const heading = useRef<HTMLHeadingElement>(null)
  const [, , title, Icon] = steps[current]
  const models = plugins.filter((m) => m.kind === 'text' && !m.reason)
  const presets = data.presets ?? []
  function move(to: number) {
    setStep(to)
    requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true })
      heading.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  async function next() {
    if (readOnly) {
      if (current < steps.length - 1) move(current + 1)
      return
    }
    if (busy) return
    if (current === 4) {
      if (first === 4) await send({ action: 'setup', operation: 'start' }, true)
      return
    }
    if (current === 2 && !saved) {
      if (!chosen || !choices.execution || !choices.board) return
      if (
        !(await send({
          action: 'setup',
          operation: 'select',
          execution: choices.execution,
          board: choices.board,
        }))
      )
        return
      setDraft(undefined)
    } else if (!complete[current]) return
    move(current + 1)
  }

  if (readOnly && !guide)
    return (
      <section className="setup-wizard setup-finished surface">
        <CircleCheck aria-hidden />
        <h1>{setup?.completedAt ? '初期設定が完了しました' : '現在の運用設定'}</h1>
        <Summary data={data} />
        <ReviewScope />
        <div className="actions">
          <button
            className="link"
            type="button"
            onClick={() => {
              const chat = data.endpoints.find((m) => m.id === data.organization?.model)
              setDraft({
                execution:
                  data.setupOptions?.activeExecution ??
                  setup?.execution ??
                  models.find((m) => m.name === chat?.name)?.id,
                board:
                  data.setupOptions?.activeBoard ??
                  setup?.board ??
                  models.find((m) => m.name === data.boardRoute?.name)?.id,
              })
              showGuide(true)
              move(0)
            }}
          >
            <BookOpen aria-hidden />
            初期設定の手順を見る
          </button>
          <a className="secondary" href="#connections">
            外部接続を確認
          </a>
          <a className="primary" href="#home">
            作戦室へ
            <ArrowRight aria-hidden />
          </a>
        </div>
      </section>
    )

  return (
    <div className="setup-wizard">
      <header className="row wrap">
        <h1>Vivant の初期設定</h1>
        {readOnly ? (
          <button className="link" type="button" onClick={() => showGuide(false)}>
            <ArrowLeft aria-hidden />
            概要に戻る
          </button>
        ) : (
          <a href="#home" className="link">
            あとで続ける
            <ArrowRight aria-hidden />
          </a>
        )}
      </header>
      {readOnly && (
        <p className="setup-preview">
          <Eye aria-hidden />
          閲覧のみ　各ステップを自由に確認できます。モデルの選択を変えても、運用中の設定には反映されません。
        </p>
      )}
      <div className="setup-shell">
        <nav aria-label="初期設定の手順">
          <ol>
            {steps.map(([label, short], i) => (
              <li key={label} data-done={!readOnly && complete[i]}>
                <button
                  type="button"
                  aria-current={i === current ? 'step' : undefined}
                  aria-label={label + (!readOnly && complete[i] ? '（完了）' : '')}
                  disabled={i > first || (!readOnly && busy)}
                  onClick={() => move(i)}
                >
                  <span>{!readOnly && complete[i] ? <Check aria-hidden /> : i + 1}</span>
                  <b>{label}</b>
                  <small>{short}</small>
                </button>
              </li>
            ))}
          </ol>
          {!readOnly && (
            <small>
              保存した設定は残ります。
              <br />
              作戦室から再開できます。
            </small>
          )}
        </nav>
        <section className="setup-step" aria-labelledby="setup-heading">
          <header>
            <div>
              <small>
                <Icon aria-hidden />
                ステップ {current + 1} / {steps.length}
              </small>
              <h2 id="setup-heading" ref={heading} tabIndex={-1}>
                {title}
              </h2>
            </div>
            {current === 1 && <HayatoPortrait decorative />}
          </header>
          <div className="setup-body">
            {current === 0 && (
              <>
                <p>
                  Microsoft の公式情報をもとに利用候補を集めます。この段階ではモデルは有効になりません。
                </p>
                <Catalog {...props} busy={readOnly || busy} />
              </>
            )}
            {current === 1 && <Conversation data={data} configure={configure} />}
            {current === 2 && (
              <>
                {!readOnly && selectionsMatch && !saved && (
                  <p role="status" className="setup-warning">
                    接続先が変更されました。利用するモデルを確認し、もう一度保存してください。
                  </p>
                )}
                <p>
                  用途に合うモデルを選び、接続を有効にしてください。同じモデルを両方に使うこともできます。
                </p>
                <Purpose
                  label="定例業務の実行モデル"
                  effort="medium"
                  guidance="要約や集計には汎用モデルが向いています。数値や日付の照合には推論力を重視してください。"
                  plugins={models}
                  allowed={execution}
                  selected={choices.execution}
                  choose={(id) => setDraft({ ...choices, execution: id })}
                  configure={configure}
                />
                <Purpose
                  label="経営ボードの審議モデル"
                  effort="high"
                  guidance="費用・品質・リスクを比較して承認を判断するため、複雑な条件を扱える高推論モデルを使います。"
                  plugins={models.filter((m) => data.setupOptions?.boardCandidates.includes(m.id))}
                  allowed={board}
                  selected={choices.board}
                  shared={choices.execution === choices.board}
                  choose={(id) => setDraft({ ...choices, board: id })}
                  configure={configure}
                />
                <ReviewScope />
              </>
            )}
            {current === 3 && (
              <>
                <p>
                  会社の使命や大切にする価値観、人に判断を委ねる範囲を登録します。経営ボードの 5
                  人が、この原則をもとに業務を審議します。
                </p>
                <div className="setup-notice">
                  <BookOpen aria-hidden />
                  <div>
                    <b>{narrative ? '企業の原則　第' + narrative.version + '版' : '会社のナラティブ'}</b>
                    <p>
                      {narrative?.mission ||
                        '企業サイトのURLを入力すると、関連ページや添付PDFを探して候補を仮入力します。会社資料のアップロードや手入力もできます。'}
                    </p>
                    {readOnly ? (
                      <button className="secondary" type="button" disabled>
                        企業の原則を登録
                      </button>
                    ) : (
                      <a className="secondary" href="#principles/setup">
                        {narrative ? '企業の原則を確認' : '企業の原則を登録'}
                        <ArrowRight aria-hidden />
                      </a>
                    )}
                  </div>
                </div>
                <DocumentServices data={data} configure={configure} />
                {!readOnly &&
                  !!data.officialCatalog?.models.length &&
                  (!data.officialCatalog.services?.length || data.officialCatalog.servicesWarning) && (
                    <div>
                      {data.officialCatalog.servicesWarning && (
                        <small className="setup-warning">{data.officialCatalog.servicesWarning}</small>
                      )}
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() => void send({ action: 'refreshCatalog' }, true)}
                      >
                        <RefreshCw aria-hidden />
                        サービス一覧を取得
                      </button>
                    </div>
                  )}
              </>
            )}
            {current === 4 && (
              <>
                <Summary data={data} preview={readOnly ? draft : undefined} />
                {!!presets.length && (
                  <details>
                    <summary>自動運用の対象　定例業務 {presets.length} 件</summary>
                    {presets.map((task) => (
                      <div className="row" key={task.id}>
                        <span>{task.title}</span>
                        <small>{task.frequency}</small>
                      </div>
                    ))}
                  </details>
                )}
                <p>
                  開始すると、定例業務がスケジュールに沿って動きます。許可したモデルに業務情報が送信され、利用量に応じて費用が発生します。
                </p>
              </>
            )}
          </div>
          <footer>
            {current > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => move(current - 1)}
                disabled={!readOnly && busy}
              >
                <ArrowLeft aria-hidden />
                戻る
              </button>
            )}
            <button
              type="button"
              className="primary"
              onClick={next}
              disabled={
                readOnly
                  ? current === 4
                  : busy || (current === 2 ? !chosen : current !== 4 && !complete[current])
              }
            >
              {current === 4 ? (
                <>
                  <Play aria-hidden />
                  自動運用を開始
                </>
              ) : (
                <>
                  {current === 2 && !saved && !readOnly ? '保存して次へ' : '次へ'}
                  <ArrowRight aria-hidden />
                </>
              )}
            </button>
          </footer>
        </section>
      </div>
      {dialog && (
        <ModelPluginDialog {...props} key={dialog.id} plugin={dialog} close={() => select(undefined)} />
      )}
    </div>
  )
}

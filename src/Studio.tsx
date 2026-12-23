import { limits } from '../server/limits.ts'
import { productLabel } from '../server/productName.ts'
import { QualityTrace, qualityLabels, revisionNotice } from './QualityHistory'
import { AdvisoryReport } from './AdvisoryReport'
import { PriceDetails } from './PriceDetails'
import { isWebTool, officialTools, webDescription, webTools } from '../server/webTools'
import { CopilotStudio } from './CopilotStudio'
import { WebInputs, WebReferences } from './WebInputs'
import { businessDay } from '../server/businessDay'
import { useState, useEffect } from 'react'
import {
  AudioLines,
  AudioWaveform,
  Speech,
  ArrowRight,
  BrainCircuit,
  Cable,
  Globe,
  Search,
  ScanText,
  Route,
  RefreshCw,
  Database,
  Monitor,
  Check,
  ChevronRight,
  ChevronDown,
  FileDown,
  FileOutput,
  Images,
  ListChecks,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  Split,
  Tags,
  Trash2,
  VectorSquare,
  Workflow,
} from 'lucide-react'
import {
  formats,
  missing,
  pluginRequest,
  routes,
  type Assignment,
  type FactCheckPlan,
  type QualityCheck,
  type Result,
  type Dashboard,
  type Command,
  type Source,
  type Step,
  type ModelConnection,
  type ModelPlugin,
} from '../server/schema'
import { modelEndpoints, toolEndpoints, toolRequirements } from './connectionPages'
import { AgentRoster } from './AgentRoster'
import { FoundryCatalog, catalogCandidates, modelKey } from './FoundryCatalog'
import {
  indexCatalog,
  ModelDetails,
  ModelStatus,
  Source as CatalogSource,
  type CatalogIndex,
  type Facts,
} from './ModelFacts'
import { serviceCategory, serviceOf } from './connectionCategories'
import { ManualModelDialog, ModelPluginDialog, PluginAction, type Configure } from './ModelPlugin'
import { ServiceInput } from './ServiceRunner'
import { ModelLifecycle } from './ModelLifecycle'
import { ConnectionTagEditor, TagFilter, TagButton, tagGroup, type TagGroup } from './ConnectionTags'
import { headquartersName } from '../server/headquarters'
import { StaffLabel } from './StaffLabel'
import { assignmentView, boardApproved, needsHuman, reviewNeeds } from './overview'
import { BoardControls, boardNotice, BoardReport } from './Board'
import { WorkflowEditor } from './TeamDesign'
import { factCheckNote, QualityPlan, qualitySteps, workflowCounts } from './WorkflowDiagram'
import { decisionFor, ExecutionModels, executionModels, hasBranches } from './ExecutionModels'
import { MediaReview, useWorkAudio, WorkOutputs } from './WorkMedia'
import { CostOverview, ResultCost } from './Costs'
import { Routine, RoutineInput } from './Routine'
import { InterruptionNotice, SchedulePanel } from './WorkSchedule'
import { pendingInterruption } from './scheduleInfo'
import { ReviewPanels } from './ReviewPanels'
import type { Tab } from './journey'
import { operations } from './openapi'
import './Job.css'

export type Props = {
  data: Dashboard
  busy: boolean
  chatBusy?: boolean
  refresh?: () => Promise<void>
  send: (command: Command, confirmation?: string | true) => Promise<boolean>
}
type Inside = Props & { job: Assignment }
const modelName = (d: Dashboard, id: string) => d.endpoints.find((e) => e.id === id)?.name ?? '未設定'
// For a standard routine, job.model is the shared endpoint, not the
// administrator's choice. A subsequent approved plan owns its own routing.
function workModel(data: Dashboard, job: Assignment) {
  if (!job.presetId || job.executionPlan || !data.state.setup) return modelName(data, job.model)
  const id = data.state.setup.execution
  return id ? (data.modelPlugins?.find((m) => m.id === id)?.name ?? id) + '・推論 medium' : '初期設定で選択'
}
const awaitingSetup = (data: Dashboard, job: Assignment) =>
  !!(job.presetId && data.state.setup && !data.state.setup.completedAt)
function Model({
  data,
  value,
  onChange,
  label,
}: {
  label: string
  data: Dashboard
  value: string
  onChange: (id: string) => void
}) {
  const models = data.endpoints.filter((ep) => ep.protocol === 'LLM')
  return (
    <div>
      <label>
        {label}
        <select value={value} disabled={!models.length} onChange={(e) => onChange(e.target.value)}>
          <option value="">{models.length ? '選択してください' : '未設定'}</option>
          {models.map((m) => (
            <option value={m.id} key={m.id}>
              {m.name} · {formats[m.format ?? 'chat']}
            </option>
          ))}
        </select>
      </label>
      {!models.length && (
        <small>
          接続設定は<a href="#connections">AIモデル</a>で確認できます。
        </small>
      )}
    </div>
  )
}
function Plugin({ source }: { source: Source }) {
  return (
    <a
      className="link"
      href={
        'data:application/json;charset=utf-8,' +
        encodeURIComponent(JSON.stringify(pluginRequest(source), null, 2))
      }
      download="connector-requirement.json"
    >
      <FileDown />
      要件書を保存
    </a>
  )
}
function SourceLine({
  source,
  data,
  automated,
  onTools,
}: {
  source: Source
  data: Dashboard
  automated?: boolean
  onTools?: boolean
}) {
  const endpoint = data.endpoints.find((e) => e.protocol === source.route && e.id === source.endpoint)
  return (
    <div className="sourcecopy">
      <b>{source.name}</b>
      <p>{source.scope}</p>
      <small>
        {automated && source.route === 'manual' ? 'VIVANTが自動で用意' : routes[source.route]}　
        {webDescription(source.endpoint, source.operation)}{' '}
        {endpoint ? ' · ' + endpoint.name : source.route === 'manual' ? '' : ' · 未解決'}
        {!onTools && source.route !== 'manual' && (
          <a href="#tools" className="tool-link">
            ツールを確認
          </a>
        )}
      </small>
      {source.route === 'plugin' && <Plugin source={source} />}
    </div>
  )
}

type ConnectionRow = {
  usage?: { label: string; href: string }[]
  restricted?: boolean
  key: string
  category: string
  name: string
  icon: typeof MessageCircle
  purpose: string
  method: string
  efforts?: ModelConnection['efforts']
  deployment?: string
  facts?: Facts
  status?: ModelConnection['status']
}

const modelMethods = {
  text: formats.responses,
  image: 'Images API',
  embedding: 'Embeddings API',
  decision: 'Decision API',
}
const modelIcons = { text: BrainCircuit, image: Images, embedding: VectorSquare, decision: Split }
const modelTags = { text: 'テキスト生成', image: '画像生成', embedding: '埋め込み', decision: '意思決定' }

function registeredModels(data: Dashboard) {
  const index = indexCatalog(data)
  const models: ConnectionRow[] = []
  const services: ConnectionRow[] = []
  const catalog = data.modelCatalog ?? []
  const router = decisionFor(data, data.organization?.model)
  const conversation = data.endpoints.find((ep) => ep.id === data.organization?.model)?.name
  // Foundry can expose the same deployment through the conversation endpoint,
  // the advisory roster and the execution catalog. Keep one authoritative row.
  const listed = new Set<string>()
  function add(row: ConnectionRow) {
    const name = modelKey(row.name)
    if (listed.has(name)) return
    listed.add(name)
    const facts = index.facts(row.key.replace(/^foundry:/, ''), row.name)
    // An external endpoint can share a display name with a catalog model.
    // Its row must never control the Foundry connection.
    if (!row.key.startsWith('foundry:')) delete facts.plugin
    models.push({ ...row, facts })
  }
  for (const plugin of data.modelPlugins ?? []) {
    const service = serviceOf(plugin)
    if (plugin.status === 'candidate' && !service) continue
    const { kind, id, name, deployment, purpose } = plugin
    const meta = catalog.find((m) => m.id === id)
    const common = {
      key: 'foundry:' + id,
      name,
      purpose: plugin.operation === 'foundryIQ' ? '外部文書の検索用。VIVANTの業務知識は登録不要です。' : purpose,
      deployment,
      efforts: meta?.efforts,
    }
    if (kind === 'speech' || service) {
      const row = {
        ...common,
        category: serviceCategory(service ?? 'speech'),
        icon:
          kind === 'speech'
            ? id === 'speech:tts'
              ? Speech
              : AudioWaveform
            : service === 'document-intelligence'
              ? ScanText
              : Cable,
        method:
          kind === 'speech'
            ? 'Speech REST API'
            : plugin.operation === 'immersiveReader'
              ? 'Web ビュー'
              : plugin.configurable || plugin.connection
                ? 'REST API'
                : '情報のみ',
      }
      if (plugin.status === 'candidate') {
        services.push({ ...row, facts: index.facts(id) })
        continue
      }
      add(row)
    } else if (kind === 'voice')
      add({ ...common, category: 'リアルタイム音声', icon: AudioLines, method: 'WebRTC' })
    else if (kind === 'other')
      add({
        ...common,
        category: 'その他',
        icon: BrainCircuit,
        method: 'API未指定',
      })
    else add({ ...common, category: modelTags[kind], icon: modelIcons[kind], method: modelMethods[kind] })
    listed.add(modelKey(id))
    if (deployment && !plugin.connection) listed.add(modelKey(deployment))
  }
  for (const model of data.modelPlugins ? [] : catalog) {
    const aliases = [model.name, model.id, model.deployment].filter((n): n is string => !!n).map(modelKey)
    const matches = (name?: string) => !!name && aliases.includes(modelKey(name))
    const dedicated =
      model.status === 'unconfigured' &&
      (matches(conversation) ||
        data.advisors?.some(matches) ||
        matches(data.boardRoute?.name) ||
        matches(router))
    if (model.status !== 'ready' && !dedicated && !model.deployment) continue
    add({
      key: 'foundry:' + model.id,
      category: modelTags[model.kind],
      name: model.name,
      icon: modelIcons[model.kind],
      purpose: model.purpose,
      method: modelMethods[model.kind],
      deployment: model.deployment,
      status: dedicated ? 'ready' : model.status,
      efforts: model.efforts,
    })
    for (const alias of aliases) listed.add(alias)
  }
  for (const ep of modelEndpoints(data.endpoints)) {
    if (ep.protocol === 'LLM') {
      if (listed.has(modelKey(ep.id))) continue
      add({
        key: ep.id,
        category: modelTags.text,
        name: ep.name,
        icon: MessageCircle,
        purpose: 'テキスト会話・要約・要件整理',
        method: formats[ep.format ?? 'chat'],
      })
      listed.add(modelKey(ep.id))
    } else {
      add({
        key: ep.id,
        category: '音声',
        name: ep.name,
        icon: AudioLines,
        purpose: '音声会話',
        method: ep.protocol,
      })
    }
  }
  for (const name of data.advisors ?? [])
    add({
      key: 'advisor:' + name,
      category: modelTags.text,
      name,
      icon: BrainCircuit,
      purpose: '専門検討・高推論',
      method: formats.responses,
    })
  if (
    data.voice?.configured &&
    !data.modelPlugins?.some((p) => p.kind === 'voice' && p.status === 'enabled')
  )
    add({
      key: 'voice:live',
      category: 'リアルタイム音声',
      name: data.voice.name ?? '音声モデル',
      icon: AudioLines,
      purpose: 'リアルタイム音声会話',
      method: 'WebRTC',
    })
  const candidates = catalogCandidates(catalog, listed, index)
  const tagged = (row: ConnectionRow) => ({
    ...row,
    group: tagGroup(
      row.method === 'VOICE'
        ? 'endpoint:' + row.key
        : 'model:' +
            modelKey(row.facts?.plugin?.kind === 'speech' ? row.name : (row.facts?.plugin?.id ?? row.name)),
      row.name,
      [row.category],
      data.state.connectionTags,
    ),
  })
  return { registered: models.map(tagged), services: services.map(tagged), candidates, index }
}

function useConnectionFilter(rows: (ConnectionRow & { group: TagGroup })[]) {
  const [filter, setFilter] = useState('')
  const [editing, edit] = useState<TagGroup>()
  const groups = rows.map((row) => row.group)
  const active = groups.some((g) => g.values.includes(filter)) ? filter : ''
  useEffect(() => {
    if (filter && !active) setFilter('')
  }, [filter, active])
  const filtered = rows.filter((row) => !active || row.group.values.includes(active))
  return { groups, filtered, active, setFilter, editing, edit }
}

function ConnectionTable({
  rows,
  models = false,
  services = false,
  index,
  title,
  edit,
  configure,
}: {
  rows: (ConnectionRow & { group: TagGroup })[]
  models?: boolean
  services?: boolean
  index?: CatalogIndex
  title?: string
  edit: (group: TagGroup) => void
  configure?: Configure
}) {
  if (!rows.length) return null
  return (
    <table
      className={models ? 'connection-table model-catalog' : 'connection-table'}
      aria-label={title ?? (models ? '登録済みのモデル' : '情報源と外部エージェント')}
    >
      <thead>
        <tr>
          <th scope="col">{models ? 'モデル名' : services ? 'サービス名' : '接続先名'}</th>
          <th scope="col">カテゴリ</th>
          <th scope="col">用途</th>
          <th scope="col">接続方式</th>
          {models && <th scope="col">推論強度の候補</th>}
          <th scope="col">利用状態</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(
          ({
            key,
            name,
            icon: Icon,
            purpose,
            method,
            deployment,
            efforts,
            group,
            facts,
            status = 'ready',
            usage,
            restricted,
          }) => (
            <tr key={key} id={facts?.plugin && 'registered-model-' + facts.plugin.id}>
              <th scope="row" aria-label={name}>
                <span>
                  <Icon aria-hidden="true" />
                  {name}
                </span>
                {!facts?.plugin && deployment && deployment !== name && (
                  <small title={models ? '配備名' : '取得元'}>{deployment}</small>
                )}
                {facts?.plugin?.documentModels && (
                  <small>
                    登録モデル　
                    {facts.plugin.documentModels.map((id) => id[0].toUpperCase() + id.slice(1)).join('・')}
                  </small>
                )}
                {facts && index && <ModelDetails name={name} facts={facts} index={index} />}
              </th>
              <td data-label="カテゴリ">
                <TagButton group={group} edit={edit} />
              </td>
              <td data-label="用途">
                {purpose}
                {!!usage?.length && (
                  <div className="tool-links">
                    {usage.map((u) => (
                      <a key={u.href} href={u.href}>
                        {u.label}
                        <ChevronRight />
                      </a>
                    ))}
                  </div>
                )}
              </td>
              <td data-label="接続方式">{method}</td>
              {models && (
                <td data-label="推論強度">
                  <div className="connection-efforts">
                    {efforts?.length
                      ? efforts.map((effort) => (
                          <span key={effort} data-effort={effort}>
                            {effort}
                          </span>
                        ))
                      : '—'}
                  </div>
                </td>
              )}
              <td className="connection-state">
                {restricted ? (
                  <span data-status="fixed">定例専用</span>
                ) : (
                  <ModelStatus facts={facts} status={status} />
                )}
                {facts?.plugin && configure && <PluginAction plugin={facts.plugin} configure={configure} />}
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  )
}

export function Connections(props: Props & { section?: string; error?: string }) {
  const { data } = props
  const { registered, candidates, services, index } = registeredModels(data)
  const unpriced = [...registered, ...services].filter(
    (row) => row.facts?.plugin && !row.facts.rates.length && row.facts.service?.state !== 'retired',
  )
  const [adding, setAdding] = useState(false)
  const [selected, select] = useState<ModelPlugin>()
  const plugin =
    data.modelPlugins?.find((p) => p.id === selected?.id) ??
    (selected?.status === 'candidate' ? selected : undefined)
  const configure = (model: ModelPlugin) => {
    setAdding(false)
    select(model)
  }
  function showCandidates(id = 'foundry-candidates') {
    const section = document.getElementById(id)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'start' })
  }
  useEffect(() => {
    if (props.section === 'catalog') showCandidates()
  }, [props.section])
  const { groups, filtered: models, active, setFilter, editing, edit } = useConnectionFilter(registered)
  const serviceTags = useConnectionFilter(services)
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (props.section === 'knowledge') {
      setQuery('Foundry IQ')
      showCandidates('service-candidates')
    }
  }, [props.section])
  const terms = query.trim().split(/\s+/).map(modelKey).filter(Boolean)
  const matches = serviceTags.filtered.filter(({ key, name, facts, method, purpose, group }) =>
    terms.every((term) =>
      [key, name, facts?.service?.name, method, purpose, ...group.values].some(
        (field) => field && modelKey(field).includes(term),
      ),
    ),
  )
  const { serviceSource, servicesAsOf, servicesWarning } = index.catalog
  const canRefresh = !!index.catalog.models.length && (!index.catalog.services?.length || !!servicesWarning)
  const count = registered.length
  const issue = data.catalogIssue ?? data.state.catalogIssue
  function close(focus = false) {
    select(undefined)
    if (!focus) return
    setFilter('')
    requestAnimationFrame(() => {
      const row = document.getElementById('registered-model-' + selected?.id)
      row?.querySelector<HTMLButtonElement>('.plugin-action')?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'center' })
    })
  }
  return (
    <div className="stack connections">
      <ModelLifecycle data={data} showCandidates={() => showCandidates()} />
      <section className="surface stack">
        <div className="row wrap">
          <h2>
            登録済みのモデル <span className="number">{count}</span>
          </h2>
          <div className="actions">
            {index.managed && (
              <button
                type="button"
                className="secondary"
                aria-haspopup="dialog"
                onClick={() => setAdding(true)}
              >
                <Plus aria-hidden /> モデルIDで追加
              </button>
            )}
            {[
              { id: 'foundry-candidates', title: 'Foundry の追加候補', count: candidates.length },
              { id: 'service-candidates', title: 'Azure AI サービス', count: services.length },
            ].map(({ id, title, count }) => (
              <button
                type="button"
                key={id}
                className="secondary"
                aria-controls={id}
                onClick={() => showCandidates(id)}
              >
                <Plus aria-hidden /> {title} {count}件 <ChevronDown aria-hidden />
              </button>
            ))}
          </div>
        </div>
        {index.priceUpdate?.status === 'done' && unpriced.length > 0 && (
          <details className="note">
            <summary>公開単価を照合できなかった登録モデル・Azure AI サービス　{unpriced.length}件</summary>
            <p>{unpriced.map((row) => row.name).join('、')}</p>
          </details>
        )}
        {!!count && (
          <>
            <TagFilter label="登録済みのカテゴリ" groups={groups} active={active} select={setFilter} />
            <small className="tag-hint">
              <Tags aria-hidden />
              各行のカテゴリからタグを編集できます。
              {index.managed && '接続設定から組織での利用を許可・停止できます。'}
            </small>
          </>
        )}
        <ConnectionTable rows={models} index={index} models edit={edit} configure={configure} />
        {!count && (
          <p className="note">
            AIモデルやサービスはまだ登録されていません。モデルIDを入力するか、下の追加候補から選んでください。
          </p>
        )}
        <details>
          <summary>モデルとサービスの登録方法</summary>
          <div className="stack">
            <ol>
              <li>
                使いたいモデルやサービスの「登録」を選びます。台帳にないモデルは「モデルIDで追加」から設定できます。
              </li>
              <li>
                接続先URLと認証方式を指定します。モデルは配備名を入力し、APIを自動判別できない場合は接続先の仕様に合わせて選択します。
              </li>
              <li>
                接続定義を保存し、「接続確認」で応答を確認できます。「利用を許可して有効化」で組織に利用を許可します。
              </li>
            </ol>
            <p>管理者が用意した設定も選べます。接続先を変更するときは、一度無効化してから編集します。</p>
            <div>
              <h3>その他の外部モデル</h3>
              <p>
                {Object.values(formats).join(' / ')} に対応しています。追加の接続先は管理者がサーバーの
                <code>VIVANT_ENDPOINTS</code> で設定します。
              </p>
            </div>
          </div>
        </details>
      </section>
      {data.copilotStudioEnabled && <CopilotStudio />}
      <FoundryCatalog
        candidates={candidates}
        index={index}
        overrides={data.state.connectionTags}
        edit={edit}
        configure={configure}
        issue={issue}
        busy={props.busy}
        refresh={() => void props.send({ action: 'refreshCatalog' }, true)}
      />
      <section
        className="surface stack foundry-candidates"
        id="service-candidates"
        aria-label="Azure AI サービスの追加候補"
        tabIndex={-1}
      >
        <div className="row wrap">
          <h2>
            <Cable aria-hidden /> Azure AI サービス <span className="number">{services.length}</span>
          </h2>
          <div className="actions">
            <CatalogSource catalog={{ asOf: servicesAsOf ?? '', source: serviceSource ?? '' }} />
            {canRefresh && (
              <button
                className="secondary"
                type="button"
                disabled={props.busy}
                onClick={() => void props.send({ action: 'refreshCatalog' }, true)}
              >
                <RefreshCw aria-hidden /> サービス一覧を取得
              </button>
            )}
          </div>
        </div>
        {servicesWarning && <small role="status">{servicesWarning}</small>}
        {services.length ? (
          <>
            <p>
              「登録」からサービスの接続先と認証方式を指定できます。リアルタイム音声会話用のモデルは Foundry
              の追加候補にあります。
            </p>
            <TagFilter
              label="サービスのカテゴリ"
              groups={serviceTags.groups}
              active={serviceTags.active}
              select={serviceTags.setFilter}
            />
            <div className="catalog-filters">
              <label>
                <Search aria-hidden />
                <input
                  type="search"
                  aria-label="サービスの追加候補を検索"
                  placeholder="サービス名・用途・タグで検索"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <div className="row wrap catalog-counter">
                <small role="status">{matches.length}件該当</small>
                {(query || serviceTags.active) && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setQuery('')
                      serviceTags.setFilter('')
                    }}
                  >
                    条件を解除
                  </button>
                )}
              </div>
            </div>
            <ConnectionTable
              title="追加候補のサービス"
              rows={matches}
              index={index}
              services
              edit={edit}
              configure={configure}
            />
            {!matches.length && <p className="note">条件に合うサービスはありません。</p>}
          </>
        ) : (
          <p className="note">
            {index.catalog.services?.length
              ? '追加できるサービスはありません。'
              : 'サービスの一覧は未取得です。台帳の更新後に候補が表示されます。'}
          </p>
        )}
      </section>
      {adding && <ManualModelDialog data={data} configure={configure} close={() => setAdding(false)} />}
      {plugin && <ModelPluginDialog key={plugin.id} {...props} plugin={plugin} close={close} />}
      {editing && <ConnectionTagEditor {...props} group={editing} close={() => edit(undefined)} />}
    </div>
  )
}

export function Tools(props: Props) {
  const { data } = props
  const jobs = data.state.assignments.filter((j) => !j.supersededBy)
  const usage = (items: Assignment[]) =>
    items.map((j) => ({ label: j.title ?? j.brief, href: '#job/' + j.id }))
  const webIcons = { search: Search, page: Globe, crawl: Route, scrape: ScanText, browser: Monitor }
  const rows: (ConnectionRow & { group: TagGroup })[] = toolEndpoints(data.endpoints).map(
    ({ id, name, category, method, purpose }) => ({
      key: id,
      category,
      name,
      icon: isWebTool(id) ? webIcons[webTools[id].mode] : Workflow,
      purpose,
      method,
      usage: usage(jobs.filter((j) => j.sources.some((s) => s.endpoint === id))),
      group: tagGroup('endpoint:' + id, name, [category], data.state.connectionTags),
    }),
  )
  for (const { id, name, host, category, purpose, method } of officialTools) {
    const key = 'official:' + id
    rows.push({
      key,
      name,
      category,
      purpose,
      method,
      icon: id === 'prices' ? Database : ScanText,
      restricted: true,
      deployment: host,
      usage: usage(jobs.filter((j) => j.presetId === id)),
      group: tagGroup(key, name, [category, '定例専用'], data.state.connectionTags),
    })
  }
  const { groups, filtered, active, setFilter, editing, edit } = useConnectionFilter(rows)
  const requests = toolRequirements(data.state)
  return (
    <div className="stack connections">
      <section className="surface stack">
        <h2>
          登録済みのツール <span className="number">{rows.length}</span>
        </h2>
        {rows.length ? (
          <>
            <TagFilter label="登録済みのカテゴリ" groups={groups} active={active} select={setFilter} />
            <small className="tag-hint">
              <Tags aria-hidden />
              カテゴリは編集できます。用途の下に、このツールを使う業務を表示します。
            </small>
            <ConnectionTable rows={filtered} edit={edit} />
          </>
        ) : (
          <div className="tool-empty">
            <Cable aria-hidden />
            <h3>ツールはまだ登録されていません</h3>
            <p>業務で参照する情報源や外部エージェントを、API・MCP・A2Aで接続できます。</p>
          </div>
        )}
        <details>
          <summary>Web情報の取得ルールとツールの登録方法</summary>
          <div className="stack">
            <p>
              連絡官の業務設計で「情報源」を編集し、「Web検索・公開ページ」を選びます。公開可能な検索語か、利用条件を確認したURLを指定してください。試行前に経営ボードが取得条件を審議します。
            </p>
            <p>
              VIVANTのWeb巡回機能はサイトごとのrobots.txtと取得間隔を守ります。巡回は同じサイト内の1階層、開始ページを含め最大5ページです。制限を受けたら停止し、ログインやアクセス制限の回避は行いません。
            </p>
            {!rows.some((r) => r.key === 'vivant-web-browser') && (
              <p>動的ページの取得は未設定です。隔離レンダラを接続すると利用できます。</p>
            )}
            {!rows.some((r) => r.key === 'vivant-web-search') && (
              <p>Web検索は組織用のResponses API接続を設定すると利用できます。</p>
            )}
            <p>
              サーバーの環境変数 <code>VIVANT_ENDPOINTS</code>{' '}
              に許可した接続先を設定し、再起動します。認証情報は別の環境変数に保存してください。設定例は{' '}
              <code>docs/connections.md</code> にあります。
            </p>
            <p>
              固定のGET、読み取り用のPOST、MCPの資料と読み取り用ツール、A2Aの完了済みタスクに対応します。APIの操作候補は業務の情報源を編集するときにOpenAPI
              3.xのJSONから選べます。
            </p>
          </div>
        </details>
      </section>
      {editing && <ConnectionTagEditor {...props} group={editing} close={() => edit(undefined)} tools />}
      <section className="surface stack tool-requirements">
        <h2>
          業務から見つかった接続要件 <span className="number">{requests.length}</span>
        </h2>
        {!requests.length && (
          <p>
            まだ接続要件はありません。<a href="#liaison">ハヤトに業務を相談する</a>
          </p>
        )}
        {requests.map(({ source, job }, i) => (
          <div className="row rule" key={job.id + '/' + i}>
            <SourceLine source={source} data={data} onTools />
            <a href={'#job/' + job.id}>
              {job.title || '業務を開く'}
              <ChevronRight />
            </a>
          </div>
        ))}
      </section>
    </div>
  )
}

function OpenAPI({ value, select }: { value: string; select: (id: string) => void }) {
  const [ops, setOps] = useState<ReturnType<typeof operations>>([])
  const [error, setError] = useState('')
  return (
    <details>
      <summary>OpenAPIの定義から操作を選ぶ</summary>
      <div className="stack">
        <small>
          JSON形式の定義書をこの画面内で解析します。保存するのは選んだ操作のメソッドとパスだけです。
        </small>
        <input
          aria-label="OpenAPIのJSONファイル"
          type="file"
          accept=".json,application/json"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setError('')
            setOps([])
            try {
              if (file.size > 2000000) throw Error('2MB以内のJSONを選んでください。')
              setOps(operations(await file.text()))
            } catch (e) {
              setError(e instanceof Error ? e.message : 'ファイルを確認してください。')
            }
          }}
        />
        {error && <p className="alert">{error}</p>}
        {!!ops.length && (
          <select aria-label="OpenAPIの操作" value={value} onChange={(e) => select(e.target.value)}>
            <option value="">選択してください</option>
            {ops.map((o) => (
              <option key={o.id} value={o.id}>
                {o.id}
                {o.label !== o.id ? ' · ' + o.label : ''}
                {o.needsInput ? '（引数・認証などを要確認）' : ''}
              </option>
            ))}
          </select>
        )}
      </div>
    </details>
  )
}
const emptySource: Source = { name: '', scope: '', route: 'unknown', endpoint: '', operation: '' }
function SourceForm({
  job,
  data,
  busy,
  send,
  index,
  close,
}: Inside & { index: number; close: () => void }) {
  const [s, set] = useState<Source>(job.sources[index] ?? emptySource)
  const available = data.endpoints.filter((e) => e.protocol === s.route)
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault()
        if (await send({ action: 'source', target: job.id, index, source: s })) close()
      }}
    >
      <h2>何を見て、どんな情報を使いますか？</h2>
      <p>
        資料やシステムの名前だけでも始められます。接続できるか分からない場合は、確認したい点を残してください。
      </p>
      <label>
        情報源の名前
        <input
          aria-label="情報源の名前"
          required
          value={s.name}
          maxLength={limits.workflow.sourceNameLength}
          onChange={(e) => set({ ...s, name: e.target.value })}
        />
      </label>
      <label>
        必要な情報と権限
        <textarea
          aria-label="必要な情報と権限"
          required
          rows={3}
          placeholder="必要な項目や、利用の許可を確認する相手など"
          value={s.scope}
          onChange={(e) => set({ ...s, scope: e.target.value })}
        />
      </label>
      <label>
        接続方法
        <select
          aria-label="接続方法"
          value={s.route}
          onChange={(e) =>
            set({ ...s, route: e.target.value as Source['route'], operation: '', endpoint: '' })
          }
        >
          {Object.entries(routes).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {s.route === 'WEB' && <WebInputs source={s} set={set} data={data} />}
      {['API', 'MCP', 'A2A'].includes(s.route) && (
        <>
          {s.route === 'API' && (
            <>
              <OpenAPI value={s.operation} select={(operation) => set({ ...s, operation })} />
              {s.operation && (
                <div className="row">
                  <small>{s.operation}</small>
                  <button className="link" type="button" onClick={() => set({ ...s, operation: '' })}>
                    選択を解除
                  </button>
                </div>
              )}
            </>
          )}
          <label>
            利用できる接続先
            <select value={s.endpoint} onChange={(e) => set({ ...s, endpoint: e.target.value })}>
              <option value="">
                {available.length ? '接続設計担当に選定を任せる' : '未定のまま要件を保存'}
              </option>
              {available.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.name}
                </option>
              ))}
            </select>
          </label>
          <small>
            実行時は登録済みの読み取り操作だけを利用できます。キーやパスワードは入力しないでください。
          </small>
        </>
      )}
      {s.route === 'plugin' && (
        <p className="note">
          既存の接続方式では足りない機能を「必要な情報と権限」に記入してください。要件書を作成します。プラグインの実装・有効化は別途必要です。
        </p>
      )}
      <div className="actions">
        {!!job.sources.length && (
          <button type="button" className="link" onClick={close}>
            キャンセル
          </button>
        )}
        <button className="primary" disabled={busy}>
          情報源を保存
          <Check />
        </button>
      </div>
    </form>
  )
}
function DesignerRecords({ job }: { job: Assignment }) {
  return (
    <>
      {!!job.designAgents?.length && (
        <details>
          <summary>設計エージェントの記録（{job.designAgents.length}体）</summary>
          <AgentRoster kind="design" agents={job.designAgents} />
        </details>
      )}
      {job.namingAgent && (
        <details>
          <summary>組織デザイナーによる命名の記録</summary>
          <AgentRoster kind="design" agents={[job.namingAgent]} />
        </details>
      )}
    </>
  )
}

function Design({ job, data, busy, send, onDirty }: Inside & { onDirty: (dirty: boolean) => void }) {
  const active = data.state.active?.target === job.id ? data.state.active : undefined
  const multiple = data.endpoints.filter((e) => e.protocol === 'LLM').length > 1
  const [model, setModel] = useState(
    job.presetId ? job.model : job.model || data.defaults?.execution || data.defaults?.design || '',
  )
  const [planner, setPlanner] = useState(data.defaults?.design || job.model || '')
  const designModel = multiple ? planner : model
  const [steps, setSteps] = useState<Step[]>(job.steps.length ? job.steps : [{ role: '', instruction: '' }])
  const stepsChanged =
    steps.length !== job.steps.length ||
    steps.some(
      (s, i) => s.role.trim() !== job.steps[i].role || s.instruction.trim() !== job.steps[i].instruction,
    )
  const dirty = model !== job.model || stepsChanged
  useEffect(() => {
    onDirty(dirty)
    return () => onDirty(false)
  }, [dirty, onDirty])
  const designer = data.organization?.model
  const needsNames = designer && job.steps.some((step) => !step.name)
  // A name follows the role, even if a user reorders, removes or repeats a step.
  const change = (index: number, fields: Partial<Pick<Step, 'role' | 'instruction'>>) =>
    setSteps(
      steps.map((s, i) => {
        if (i !== index) return s
        if (fields.role === undefined) return { ...s, ...fields }
        const role = fields.role
        const name = job.steps.find((saved) => saved.role === role.trim())?.name
        return { role, instruction: s.instruction, ...(name && { name }) }
      }),
    )
  const confirmed = boardApproved(job)
  const reviewLocked = job.approved || needsHuman(job) || !!job.boardQueue
  const locked = !!job.presetId || reviewLocked
  const team = new Map(
    data.directory?.filter((e) => e.scope === job.id && e.status === 'active').map((e) => [e.role, e.id]),
  )
  const executionNeeds = missing(job, data.endpoints)
  const planned = !job.approved ? (job.candidate?.decision ?? job.lastReview)?.proposal : undefined
  const sameDesign =
    planned &&
    planned.steps.length === steps.length &&
    planned.steps.every(
      (s, i) =>
        s.role === steps[i].role && s.name === steps[i].name && s.instruction === steps[i].instruction,
    )
  const current = sameDesign ? planned : job
  const executionPlan = dirty ? undefined : current.executionPlan
  const router = decisionFor(data, model)
  const modelNote = executionPlan
    ? undefined
    : router
      ? confirmed
        ? '現行の業務は既定モデルを維持します。日次点検で工程別のモデルと推論強度を再評価し、変更案は試行・再審議します。'
        : router + ' が開始審議で業務工程と本部の確認工程ごとにモデル・推論強度を選定します。'
      : model
        ? '各工程では業務の既定モデルを使用します。'
        : '実行モデルは未設定です。'
  const needs = confirmed ? executionNeeds : reviewNeeds(job, data)
  const ready = [designModel, model].every((id) =>
    data.endpoints.some((e) => e.id === id && e.protocol === 'LLM'),
  )
  return (
    <section className="surface stack">
      <h2>
        <Workflow />
        チームと工程
      </h2>
      <WorkflowEditor
        steps={job.presetId ? steps.map((step) => ({ ...step, instruction: productLabel(step.instruction) })) : steps}
        factCheck={stepsChanged ? undefined : current.factCheck}
        executionPlan={executionPlan}
        modelNote={modelNote}
        locked={locked}
        team={team}
        busy={busy}
        dirty={dirty}
        change={change}
        setSteps={setSteps}
        save={() => send({ action: 'plan', target: job.id, model, steps })}
      />
      {modelNote && <small>{modelNote}</small>}
      {executionPlan && (
        <>
          <small>
            {confirmed ? '運用中' : '審議案'}　職務を選ぶとモデルと推論強度の選定理由を確認できます。
          </small>
          <ExecutionModels executionPlan={executionPlan} steps={steps} />
        </>
      )}
      {planned?.executionPlan && !sameDesign && !dirty && (
        <div>
          <small>審議案は上の業務設計と異なります。審議案での担当とモデルはこちらです。</small>
          <ExecutionModels executionPlan={planned.executionPlan} steps={planned.steps} />
        </div>
      )}
      {stepsChanged && job.factCheck?.required === false && (
        <small>業務工程の変更を保存すると、事実照合の省略は解除されます。</small>
      )}
      {active?.action !== 'design' && active?.action !== 'nameTeam' && <DesignerRecords job={job} />}
      {locked ? (
        <p>
          業務の既定モデル　{workModel(data, job)}　·　{new Set(job.steps.map((s) => s.role)).size}
          職務 / {workflowCounts(current)}
        </p>
      ) : (
        <details className="design-model" open={!job.steps.length || !ready}>
          <summary>モデルと再設計　{modelName(data, model)}</summary>
          <div className="stack">
            <p>
              組織デザイナーの{headquartersName('組織デザイナー')}
              がAI社員の名前と職務を提案します。設計がそろうと経営ボードが試行前審議を始めます。チームの配置には隔離試行と試行後の全員承認が必要です。
            </p>
            {multiple && <Model label="設計モデル" data={data} value={planner} onChange={setPlanner} />}
            <Model
              label={multiple ? '業務の既定モデル' : '外部モデル（設計・実行）'}
              data={data}
              value={model}
              onChange={setModel}
            />
            <button
              className="secondary"
              disabled={!ready || busy}
              onClick={() =>
                send(
                  {
                    action: 'design',
                    target: job.id,
                    model: designModel,
                    executionModel: model,
                    submitBoard: true,
                  },
                  modelName(data, designModel) +
                    ' に依頼、成果、情報源の要件、手順を送信します。モデルを複数回呼ぶ場合があります。' +
                    boardNotice(data, model) +
                    (data.state.narrative ? '' : '作戦室で「企業の原則」を登録するまで審議を待機します。') +
                    '現在の工程案を置き換え、条件がそろえば自動で審議を始めますか？',
                )
              }
            >
              AIに設計を依頼
            </button>
            {active?.action === 'design' && <AgentRoster kind="design" agents={active.agents} />}
          </div>
        </details>
      )}
      {needsNames && !job.presetId && !needsHuman(job) && (
        <>
          <button
            className="secondary"
            disabled={busy || dirty}
            onClick={() =>
              send(
                { action: 'nameTeam', target: job.id },
                'まだ名前のない担当の職務名を ' +
                  modelName(data, designer) +
                  ' に送り、組織デザイナーがAI社員の名前を決めます。よろしいですか？',
              )
            }
          >
            <Tags />
            {headquartersName('組織デザイナー')}に命名を依頼
          </button>
          <small>
            {dirty
              ? '先に設計案を保存してください。'
              : locked
                ? '社員IDや過去の実行記録は変わりません。'
                : '担当の名前が決まると審議を依頼できます。'}
          </small>
          {active?.action === 'nameTeam' && <AgentRoster kind="design" agents={active.agents} />}
        </>
      )}
      {needs.length > 0 && (
        <p className="note">
          実行前に確認が必要です。
          <br />
          {needs.join('、')}
        </p>
      )}
      {!confirmed && !needs.length && executionNeeds.length > 0 && (
        <small>
          接続設計担当の{headquartersName('接続設計担当')}
          が、登録済みの候補から読み取り専用の接続先を選びます。
        </small>
      )}
      {!reviewLocked && !job.candidate && (
        <BoardControls
          job={job}
          data={data}
          busy={busy}
          send={send}
          ready={!dirty && !needs.length && !needsNames}
        />
      )}
      {job.candidate && !job.approved && !job.presetId && (
        <small>
          審議済みの案にだけ試行が許可されています。設計を変更すると、試行前審議が必要になります。
        </small>
      )}
      {job.approved && !needsHuman(job) && !awaitingSetup(data, job) && (
        <button className="link" disabled={busy} onClick={() => send({ action: 'reopen', target: job.id })}>
          {job.presetId ? '承認を解除して定例実行を停止' : '運用を停止して編集'}
        </button>
      )}
      {!active && data.state.lastAgents?.target === job.id && (
        <AgentRoster kind="interruption" agents={data.state.lastAgents.agents} />
      )}
    </section>
  )
}
function RunWork({ job, data, busy, send }: Inside) {
  const [input, setInput] = useState('')
  const audio = useWorkAudio(job.executionPlan, data.modelPlugins)
  const manual = !job.presetId && job.sources.some((s) => s.route === 'manual')
  const interrupted = !!pendingInterruption(job)
  const confirmed = boardApproved(job)
  const latestPost = job.presetId === 'blog' ? data.blog?.[0] : undefined
  const publishedToday =
    !!latestPost && businessDay(Date.parse(latestPost.publishedAt)) >= businessDay(Date.now())
  const active = data.state.active?.target === job.id ? data.state.active : undefined
  const needs = missing(job, data.endpoints)
  const checks = qualitySteps(job.factCheck)
  const recipients = executionModels(job.executionPlan)
  const names = new Map(data.directory?.map((e) => [e.id, e.name]))
  const pending = awaitingSetup(data, job)
  const presetModel = recipients.join('、') || workModel(data, job)
  const boardModel = data.boardRoute?.name ? data.boardRoute.name + '・推論 high' : '未設定'
  const withBoard = job.presetId && !['prices', 'catalog'].includes(job.presetId)
  if (pending)
    return (
      <div className="stack">
        <Routine job={job} data={data} />
        <p className="note">
          この定例業務は管理者が<a href="#setup">初期設定</a>を完了し、自動運用を開始すると実行できます。
        </p>
        <JobResults job={job} data={data} names={names} />
      </div>
    )
  return (
    <div className="stack">
      <Routine job={job} data={data} />
      <InterruptionNotice job={job} send={send} busy={busy} />
      {!job.presetId && !job.supersededBy && (confirmed || job.schedule) && (
        <SchedulePanel
          key={job.schedule?.digest ?? 'new'}
          job={job}
          send={send}
          busy={busy}
          model={presetModel}
          audio={audio.required}
          blocked={
            !confirmed ||
            !!job.boardQueue ||
            !!job.candidate ||
            (!!job.lastReview && !job.lastReview.human) ||
            (!!data.state.setup && !data.state.setup.completedAt) ||
            !data.state.narrative ||
            job.board?.charter !== data.state.narrative.version ||
            !!needs.length
          }
        />
      )}
      <section className="surface stack">
        {!confirmed && <p>試行の結果を経営ボード全員が承認すると、通常の業務を実行できます。</p>}
        {confirmed && !!needs.length && <p className="note">実行に必要な項目　{needs.join('、')}</p>}
        {confirmed && (
          <>
            <h3>現行チームで業務を実行</h3>
            {job.candidate?.periodic && (
              <p className="note">
                この実行が成功すると比較の基準が更新され、試行待ちの改善案は再点検が必要になります。
              </p>
            )}
            {job.presetId ? (
              <>
                <RoutineInput id={job.presetId} />
                <small>
                  実行モデル　{presetModel}
                  {withBoard && '　／　経営ボード　' + boardModel}
                </small>
              </>
            ) : (
              <>
                {audio.field(busy)}
                <label>
                  今回の入力
                  {audio.required
                    ? '（補足の文章・資料は任意）'
                    : manual
                      ? '（手渡しの資料を含めてください）'
                      : '（任意）'}
                  <textarea
                    rows={4}
                    value={input}
                    disabled={busy}
                    onChange={(e) => setInput(e.target.value)}
                  />
                </label>
                <ServiceInput
                  data={data}
                  disabled={busy}
                  append={(text) => setInput((prior) => [prior, text].filter(Boolean).join('\n\n'))}
                />
              </>
            )}
            <QualityPlan factCheck={job.factCheck} />
            <ExecutionModels executionPlan={job.executionPlan} steps={job.steps} />
            <MediaReview plan={job.executionPlan} />
            <small>共通確認 {checks.length}工程をすべて通過した成果物だけを保存します。</small>
            <button
              className="primary"
              disabled={
                busy ||
                publishedToday ||
                interrupted ||
                !!job.boardQueue ||
                !!needs.length ||
                (!job.presetId && (audio.required ? audio.missing : manual && !input.trim()))
              }
              onClick={async () => {
                if (
                  await send(
                    {
                      action: 'run',
                      target: job.id,
                      text: job.presetId ? '' : input,
                      ...(!job.presetId && audio.payload),
                    },
                    job.presetId
                      ? 'VIVANTが用意した資料と業務要件・各工程の成果を必要な範囲で ' +
                          presetModel +
                          ' に送信し、品質確認に合格した成果を保存します。改善案の試行で資料と成果を再利用します。' +
                          (job.presetId === 'blog'
                            ? '執筆担当の' +
                              boardModel +
                              'に組織の活動と審議の匿名集計を共有します。記事は品質確認に合格した場合のみVIVANT内の経営ブログに掲載します。'
                            : job.presetId === 'advisory'
                              ? '経営ボード（' +
                                boardModel +
                                '）に接続の改善案と稼働実績を共有し、提案資料を作成します。接続設定は変更しません。'
                              : job.presetId === 'daily' || job.presetId === 'weekly'
                                ? '経営ボード（' +
                                  boardModel +
                                  '）の会議は、議題の品質確認に合格した後、開催条件がそろうと始まります。'
                                : '品質確認に合格した場合のみ、公式情報を台帳に反映します。') +
                          '\n' +
                          revisionNotice +
                          '\n' +
                          'この定例業務を今すぐ実行しますか？'
                      : (audio.required
                          ? '音声は Azure Speech STT に送り、文字起こしを業務で使用します。'
                          : '') +
                          '選択した情報源を読み取り、取得内容、今回の入力、業務の要件、各工程の成果を必要な範囲で ' +
                          (recipients.join('、') || modelName(data, job.model)) +
                          ' に送信します。検証や修正のため、1工程でモデルを複数回呼ぶ場合があります。' +
                          '成功した直近の入力と資料' +
                          (audio.required ? '（音声を含む）' : '') +
                          'は再試行用に保存します。日次の改善や週次の再編案を試す際に、その案で選定されたモデルへ再送します。' +
                          (data.boardRoute && data.boardRoute.executionModel === job.model
                            ? data.boardRoute.name +
                              'の分析担当には、入力・資料と、前回と試行の最終成果を送ります。'
                            : '') +
                          '\n業務 ' +
                          job.steps.length +
                          (hasBranches(job.executionPlan)
                            ? '工程のうち指定された経路をたどり、共通確認 '
                            : '工程に続いて、共通確認 ') +
                          checks.length +
                          '工程（' +
                          checks.map((s) => s.name).join(' → ') +
                          '）を行います。すべての確認に合格した場合だけ納品します。\n' +
                          revisionNotice +
                          '\n実行しますか？',
                  )
                ) {
                  setInput('')
                  audio.clear()
                }
              }}
            >
              <Play />
              {publishedToday
                ? '本日の記事は掲載済みです'
                : job.presetId
                  ? '定例業務を今すぐ実行'
                  : 'チームを生成して実行'}
            </button>
            {active?.action === 'run' && (
              <AgentRoster kind="run" agents={active.agents} steps={job.steps} currentStep={active.step} />
            )}
          </>
        )}
      </section>
      <JobResults job={job} data={data} names={names} />
    </div>
  )
}

function Answer({
  job,
  field,
  busy,
  send,
  close,
}: Inside & { field: 'outcome' | 'rules'; close: () => void }) {
  const [text, setText] = useState(job[field])
  const first = field === 'outcome'
  return (
    <form
      className="surface stack"
      onSubmit={async (e) => {
        e.preventDefault()
        if (await send({ action: field, text, target: job.id })) close()
      }}
    >
      <h2>
        {first
          ? 'どんな状態になれば、仕事は完了ですか？'
          : '普段の進め方や、判断を任せる範囲を教えてください。'}
      </h2>
      <p>
        {first
          ? '誰に、何を、いつまでに届けるか。分かっている範囲で書いてください。'
          : 'タイミングや例外、どこで人の確認が必要かを残します。運用の承認後に「実行・成果物」で繰り返し実行を設定できます。'}
      </p>
      <label>
        {first ? '成果と完了条件' : '手順と承認条件'}
        <textarea
          aria-label={first ? '成果と完了条件' : '手順と承認条件'}
          required
          value={text}
          rows={4}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="actions">
        {job[field] && (
          <button type="button" className="link" onClick={close}>
            キャンセル
          </button>
        )}
        <button className="primary" disabled={busy || !text.trim()}>
          {job[field] ? '変更を保存' : first ? '次へ' : '設計に進む'}
          <ArrowRight />
        </button>
      </div>
    </form>
  )
}
function IntakeQuestions({ job }: { job: Assignment }) {
  if (!job.intakeQuestions?.length) return null
  return (
    <details>
      <summary>引き継ぎ時に未確認だった項目（{job.intakeQuestions.length}件）</summary>
      <ul>
        {job.intakeQuestions.map((question) => (
          <li key={question}>{question}</li>
        ))}
      </ul>
    </details>
  )
}

export function JobOperations({ tab, href, ...props }: Inside & { tab: Tab; href: string }) {
  const { job } = props
  const [dirty, setDirty] = useState(false)
  // Keep form drafts alive while inspecting evidence. Route to the live session
  // only if the operation originated here and the user is still on that tab.
  const send: Props['send'] = async (cmd, consent) => {
    const from = location.hash
    const promise = props.send(cmd, consent)
    if (
      (cmd.action === 'approve' || cmd.action === 'trial' || cmd.action === 'reviewBoard') &&
      consent === true &&
      location.hash === from
    )
      location.hash = href + '/manage'
    const ok = await promise
    if (
      ok &&
      location.hash === from &&
      (cmd.action === 'design' || (cmd.action === 'humanDecision' && cmd.accept))
    )
      location.hash = href + '/manage'
    return ok
  }
  const controls = { ...props, send }
  return (
    <div className="studio job-operations" hidden={tab === 'chat'}>
      <div hidden={tab !== 'design'}>
        <JobDesign {...controls} onDirty={setDirty} />
      </div>
      <ReviewPanels {...controls} href={href} tab={tab} dirty={dirty} />
      <div hidden={tab !== 'run'}>
        <RunWork key={job.id + ':' + job.board?.id} {...controls} />
      </div>
    </div>
  )
}

function JobDesign({ onDirty, ...props }: Inside & { onDirty: (dirty: boolean) => void }) {
  const { job, busy, send } = props
  const [editing, setEditing] = useState<'outcome' | 'rules' | number | null>(null)
  const close = () => setEditing(null)
  const stage = job.presetId
    ? 'plan'
    : (editing ?? (!job.outcome ? 'outcome' : !job.sources.length ? 0 : !job.rules ? 'rules' : 'plan'))
  const editable = !job.presetId && !job.approved && !busy && !needsHuman(job) && !job.boardQueue
  const current = stage === 'outcome' ? 0 : typeof stage === 'number' ? 1 : stage === 'rules' ? 2 : 3
  return (
    <div className="stack">
      {stage === 'plan' && (
        <Design {...props} key={JSON.stringify([job.model, job.steps])} onDirty={onDirty} />
      )}
      {stage !== 'plan' && (
        <ol className="track">
          {['成果', '情報源', '手順と権限', 'チーム設計'].map((s, i) => (
            <li key={s} aria-current={i === current ? 'step' : undefined}>
              <i>{i < current ? <Check /> : i + 1}</i>
              {s}
            </li>
          ))}
        </ol>
      )}
      {typeof stage === 'number' ? (
        <div className="surface">
          <SourceForm {...props} index={stage} key={stage} close={close} />
        </div>
      ) : stage === 'plan' ? null : (
        <Answer {...props} key={stage} field={stage} close={close} />
      )}
      <h2>依頼と業務要件</h2>
      {job.presetId && (
        <small>VIVANTの定例業務です。要件と接続先は固定で、工程の改善は経営ボードが審議します。</small>
      )}
      <p>{job.presetId ? productLabel(job.brief) : job.brief}</p>
      <IntakeQuestions job={job} />
      {!!job.outcome && (
        <section className="surface list">
          <div className="item">
            <div>
              <small>成果と完了条件</small>
              <p>{job.outcome}</p>
            </div>
            {editable && (
              <button className="link" aria-label="成果の編集" onClick={() => setEditing('outcome')}>
                <Pencil />
              </button>
            )}
          </div>
          {job.sources.map((s, i) => (
            <div key={i} className="item">
              <SourceLine source={s} data={props.data} automated={!!job.presetId} />
              {editable && (
                <>
                  <button className="link" aria-label={s.name + 'を編集'} onClick={() => setEditing(i)}>
                    <Pencil />
                  </button>
                  <button
                    className="link"
                    aria-label={s.name + 'を解除'}
                    onClick={async () => {
                      if (
                        confirm('この業務の情報源から外しますか？') &&
                        (await send({ action: 'remove', target: job.id, index: i }))
                      )
                        close()
                    }}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
          ))}
          {editable && typeof stage !== 'number' && job.sources.length < limits.workflow.sources && (
            <div className="item">
              <button className="link" onClick={() => setEditing(job.sources.length)}>
                <Plus />
                情報源を追加
              </button>
            </div>
          )}
          {job.rules && (
            <div className="item">
              <div>
                <small>手順と承認条件</small>
                <p>{job.presetId ? productLabel(job.rules) : job.rules}</p>
              </div>
              {editable && (
                <button className="link" aria-label="手順の編集" onClick={() => setEditing('rules')}>
                  <Pencil />
                </button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}

const resultTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  dateStyle: 'medium',
  timeStyle: 'medium',
  hourCycle: 'h23',
})

function QualityRecord({ checks, factCheck }: { checks: QualityCheck[]; factCheck?: FactCheckPlan }) {
  return (
    <div className="quality-record" aria-label="品質確認">
      {factCheck && <small>{factCheckNote(factCheck)}</small>}
      {checks.map(({ role, status, reason, agent }) => (
        <details key={role} open={status !== 'pass'}>
          <summary>
            <b>{agent.name ?? headquartersName(role)}</b> {role}
            <span data-ok={status === 'pass'}>{qualityLabels[status]}</span>
          </summary>
          <p>{reason}</p>
        </details>
      ))}
    </div>
  )
}

function resultSessions(result?: Result) {
  const history = result?.qualityHistory
  const initialAuthor = history?.initialAuthor ?? result?.blogAuthor?.agent
  const rounds = history?.rounds ?? [{ checks: result?.quality ?? [] }]
  let revision = 1
  const sessions = [
    ...(initialAuthor ? [{ ...initialAuthor, activity: '初回執筆' }] : []),
    ...(result?.agents ?? []).map((a) => ({
      ...a,
      activity: history?.revisions.length ? '初回実行' : undefined,
    })),
    ...(history?.revisions ?? []).map((a) => {
      const rewrite = initialAuthor?.employeeId && a.employeeId === initialAuthor.employeeId
      const activity = '修正' + revision + '回目' + (rewrite ? '・再執筆' : '')
      if (!rewrite) revision++
      return { ...a, activity }
    }),
    ...rounds.flatMap(({ checks }, i) =>
      checks.map(({ agent }) => ({
        ...agent,
        activity: i ? '修正' + i + '回目の検査' : '初回検査',
      })),
    ),
  ]
  return new Map(sessions.map((a) => [a.id, a]))
}

function JobResults({
  job,
  data,
  names,
}: Pick<Inside, 'job' | 'data'> & {
  names: ReadonlyMap<string, string | undefined>
}) {
  const [at, select] = useState('')
  const result = job.results.find((r) => r.at === at) ?? job.results[0]
  const sessions = resultSessions(result)
  const post =
    job.presetId === 'blog' && result?.reference
      ? data.blog?.find((p) => p.id === result.reference)
      : undefined
  return (
    <section className="surface stack job-results" aria-label="成果物">
      <header className="row wrap">
        <h2>
          <FileOutput />
          成果物 <span className="number">{job.results.length}</span>
        </h2>
        {job.results.length > 1 && (
          <select aria-label="表示する成果物" value={at} onChange={(event) => select(event.target.value)}>
            {job.results.map((r, index) => (
              <option value={index ? r.at : ''} key={r.at}>
                {index ? '' : '最新　'}
                {resultTime.format(new Date(r.at))} JST
              </option>
            ))}
          </select>
        )}
        {job.results.length === 1 && (
          <small>
            <time dateTime={result.at}>{resultTime.format(new Date(result.at))} JST</time>
          </small>
        )}
      </header>
      {job.lastQualityHold && (
        <div className="stack" role="status">
          <strong>納品保留　{resultTime.format(new Date(job.lastQualityHold.at))} JST</strong>
          <small>この実行の成果物は保存されていません。指摘に沿って入力や設計を確認してください。</small>
          <QualityRecord checks={job.lastQualityHold.quality} factCheck={job.lastQualityHold.factCheck} />
          <QualityTrace history={job.lastQualityHold.qualityHistory} />
          <ExecutionModels
            executionPlan={job.lastQualityHold.executionPlan}
            steps={job.lastQualityHold.steps}
          />
        </div>
      )}
      {!result ? (
        <p>まだ成果物はありません。</p>
      ) : (
        <div className="stack" key={result.at}>
          {job.lastQualityHold && <strong>以前に保存した成果物</strong>}
          {result.scheduledFor && (
            <small>
              定期実行の予定日時　
              <time dateTime={result.scheduledFor}>
                {resultTime.format(new Date(result.scheduledFor))} JST
              </time>
              {result.inputDigest && (
                <>
                  　入力の版　<code>{result.inputDigest}</code>
                </>
              )}
            </small>
          )}
          {post && (
            <div className="row wrap">
              <span>
                執筆　{post.name}（{post.role}）
              </span>
              <a href={'#blog/' + post.id}>
                経営ブログでこの記事を読む <ChevronRight />
              </a>
            </div>
          )}
          <ResultCost data={data} job={job} result={result} />
          {result.quality ? (
            <QualityRecord checks={result.quality} factCheck={result.factCheck} />
          ) : (
            <small>この実行には共通の品質確認の記録がありません。</small>
          )}
          <QualityTrace history={result.qualityHistory} />
          {job.presetId === 'prices' && result.priceReview && (
            <>
              <PriceDetails review={result.priceReview} />
              <h3>AIの所見</h3>
            </>
          )}
          {job.presetId === 'advisory' && result.advisory ? (
            <AdvisoryReport result={result} />
          ) : (
            <p className="job-output">{result.steps.at(-1)?.output}</p>
          )}
          <WorkOutputs result={result} />
          {!!result.knowledgeSources?.length && (
            <section className="web-references">
              <h3>Foundry IQ で参照した資料</h3>
              {result.knowledgeSources.map((source) => (
                <div key={source}>{source}</div>
              ))}
            </section>
          )}
          <WebReferences result={result} />
          <small>
            {result.executionPlan ? '業務の既定モデル' : '実行モデル'}　
            {job.presetId && !result.executionPlan
              ? (result.agents?.[0]?.model ?? modelName(data, result.model))
              : modelName(data, result.model)}
          </small>
          <ExecutionModels executionPlan={result.executionPlan} steps={result.steps} />
          {result.steps.some((step) => step.stepNumber) && (
            <small>
              実行経路　{result.steps.map((s, i) => '工程 ' + (s.stepNumber ?? i + 1)).join(' → ')}
            </small>
          )}
          <details>
            <summary>各工程の記録</summary>
            <ol className="job-process">
              {result.steps.map((step, index) => {
                const agent = sessions.get(step.id)
                // Prior runs predate naming. Only an employee ID can link a run to its current name.
                const name =
                  step.name ?? agent?.name ?? (agent?.employeeId ? names.get(agent.employeeId) : undefined)
                return (
                  <li key={index + ':' + step.id}>
                    <div className="row wrap">
                      {step.stepNumber && (
                        <small>
                          実行順 {index + 1}　工程 {step.stepNumber}
                        </small>
                      )}
                      <StaffLabel name={name} role={step.role} />
                      {agent && <code>実行ID {step.id.slice(0, 8)}…</code>}
                    </div>
                    <small>{job.presetId ? productLabel(step.instruction) : step.instruction}</small>
                    <p>{step.output}</p>
                  </li>
                )
              })}
            </ol>
          </details>
          <AgentRoster
            kind="history"
            agents={[...sessions.values()]}
            steps={result.steps}
            employeeNames={names}
          />
        </div>
      )}
    </section>
  )
}

function PendingReview({ job, data }: Pick<Inside, 'job' | 'data'>) {
  if (!data.state.pendingPortfolio?.portfolio.before.some((j) => j.id === job.id)) return null
  return (
    <p className="note">
      <a href="#home/board">
        週次会議の再編案を確認 <ArrowRight />
      </a>
      この業務を変更・再実行すると、判断待ちの案は無効になります。
    </p>
  )
}

function Lineage({ job, data }: Pick<Inside, 'job' | 'data'>) {
  if (!job.supersededBy && !job.predecessors) return null
  const links = (ids: string[]) =>
    ids.map((id) => {
      const other = data.state.assignments.find((item) => item.id === id)
      const removed = !other && data.state.trash?.find((item) => item.job.id === id)
      return (
        <a key={id} href={other ? '#job/' + id : '#jobs/trash'}>
          <ArrowRight />{' '}
          {other?.title ??
            other?.brief ??
            (removed ? (removed.job.title || removed.job.brief) + '（ごみ箱）' : '関連業務を確認')}
        </a>
      )
    })
  return (
    <section className="surface stack job-lineage" aria-label="再編履歴">
      {job.supersededBy && (
        <>
          <h3>再編後の業務</h3>
          <p>この業務は再編済みです。ここでは変更前の担当、成果物、議事録を確認できます。</p>
          {links(job.supersededBy)}
        </>
      )}
      {job.predecessors && (
        <>
          <h3>引き継いだ業務</h3>
          {links(job.predecessors)}
        </>
      )}
      <a href="#home/board">
        経営ボードで議事録を確認 <ArrowRight />
      </a>
    </section>
  )
}

export function Job({
  job,
  data,
  busy,
  send,
  threadHref,
  threadTitle,
}: Inside & { threadHref: string; threadTitle: string }) {
  const work = assignmentView(job, data)
  const active = data.state.active?.target === job.id ? data.state.active : undefined
  const names = new Map(data.directory?.map((entry) => [entry.id, entry.name]))
  const team = new Map(
    data.directory
      ?.filter((entry) => entry.scope === job.id && entry.status === 'active')
      .map((entry) => [entry.role, entry]),
  )
  return (
    <div className="stack studio job-view">
      <div className="row wrap">
        <span className="chip">
          {boardApproved(job) &&
            (job.board?.human?.accept
              ? job.board.status === 'approved'
                ? 'ボード・人間承認済み · '
                : '人間が運用を許可 · '
              : '全員承認 · ')}
          {work.label}
        </span>
        <small>
          {job.supersededBy ? '再編前の担当' : boardApproved(job) ? 'AI社員' : 'AI社員の候補'}{' '}
          {work.roles.length}体　·　
          {job.steps.length && !job.supersededBy
            ? workflowCounts(job)
            : '業務 ' + job.steps.length + '工程'}
          　·　情報源 {job.sources.length}件
        </small>
      </div>
      <h1>{job.title || job.brief}</h1>
      <CostOverview data={data} job={job} />
      <InterruptionNotice job={job} send={send} busy={busy} />
      <Routine job={job} data={data} href={threadHref} />
      <Lineage job={job} data={data} />
      <PendingReview job={job} data={data} />
      <a
        className="job-thread"
        href={threadHref}
        aria-label="ハヤトとの会話を開く"
        aria-description={threadTitle}
      >
        <MessageCircle />
        <div>
          <small>関連スレッド</small>
          <strong title={threadTitle}>{threadTitle}</strong>
        </div>
        <span>ハヤトとの会話を開く</span>
        <ArrowRight />
      </a>
      {active?.action === 'run' && (
        <AgentRoster
          kind="run"
          agents={active.agents}
          steps={job.steps}
          currentStep={active.step}
          employeeNames={names}
        />
      )}
      {!active && data.state.lastAgents?.target === job.id && (
        <AgentRoster kind="interruption" agents={data.state.lastAgents.agents} employeeNames={names} />
      )}
      <JobResults job={job} data={data} names={names} />
      <section className="surface stack">
        <BoardReport job={job} data={data} />
        {!job.supersededBy && (
          <a href={threadHref + '/manage'}>
            {job.candidate
              ? 'ハヤトと隔離試行に進む'
              : needsHuman(job)
                ? '最終判断を行う'
                : '連絡官で進捗を確認'}{' '}
            <ArrowRight />
          </a>
        )}
      </section>
      <section className="surface stack">
        <h2>
          <Workflow />
          チームと工程
        </h2>
        {work.pending.length > 0 && <p>要確認　{work.pending.join('、')}</p>}
        {!job.presetId &&
          !job.supersededBy &&
          data.organization?.model &&
          job.steps.some((step) => !step.name) && (
            <small>ハヤトとの会話で「業務設計」を開くと、組織デザイナーに命名を依頼できます。</small>
          )}
        {active?.action === 'design' || active?.action === 'nameTeam' ? (
          <AgentRoster kind="design" agents={active.agents} />
        ) : (
          <DesignerRecords job={job} />
        )}
        {!!job.steps.length && (
          <ol className="job-process">
            {job.steps.map((step, index) => {
              const employee = team.get(step.role)
              return (
                <li key={index} aria-current={index === work.activeStep ? 'step' : undefined}>
                  <div className="row wrap">
                    <StaffLabel name={step.name ?? employee?.name} role={step.role} />
                    {index === work.activeStep && <span className="chip">稼働中</span>}
                    {employee && (
                      <small>
                        社員ID <code>{employee.id}</code>
                      </small>
                    )}
                  </div>
                  <p>{job.presetId ? productLabel(step.instruction) : step.instruction}</p>
                </li>
              )
            })}
          </ol>
        )}
        {!!job.steps.length && !job.supersededBy && <QualityPlan factCheck={job.factCheck} />}
        <ExecutionModels executionPlan={job.executionPlan} steps={job.steps} />
      </section>
      <section className="surface stack">
        <h2>
          <ListChecks />
          業務要件
        </h2>
        <dl className="job-requirements">
          <dt>成果と完了条件</dt>
          <dd>
            <p>{job.outcome || '未確認'}</p>
          </dd>
          <dt>情報源</dt>
          <dd>
            {job.sources.length
              ? job.sources.map((source, index) => (
                  <SourceLine key={index} source={source} data={data} automated={!!job.presetId} />
                ))
              : '未確認'}
          </dd>
          <dt>手順と承認条件</dt>
          <dd>
            <p>{job.rules || '未確認'}</p>
          </dd>
          <dt>業務の既定モデル</dt>
          <dd>{workModel(data, job)}</dd>
        </dl>
        <IntakeQuestions job={job} />
      </section>
    </div>
  )
}

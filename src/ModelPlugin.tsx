import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Pencil, PlugZap, Plus, Settings2, X } from 'lucide-react'
import {
  deploymentName,
  directEndpoint,
  fixedGatewayDeployment,
  gatewayKeyReference,
  keyReference,
  isGatewayRoute,
  modelEndpoint,
  requestURL,
  validEndpoint,
  validServiceOptions,
} from '../server/pluginRoute'
import type { Command, ModelApi, ModelPlugin, ModelRoute, ServiceOptions } from '../server/schema'
import { interactive, serviceOperations } from '../server/azureServices'
import { ServiceSettings } from './ServiceSettings'
import { ServiceRunner } from './ServiceRunner'
import { gatewayBase } from '../server/modelGateway'
import { inferModelApi, isModelApi, validModelId } from '../server/modelApi'
import { modelKey } from '../server/foundryCatalog'
import type { Props } from './Studio'
import { serviceOf } from './connectionCategories'
import { ConnectionCheck, DocumentModels, EndpointPreview } from './ConnectionCheck'
import './ModelPlugin.css'

type Change = Extract<Command, { action: 'modelPlugin' }>
type Update = Omit<Change, 'action' | 'target'>
export type Configure = (plugin: ModelPlugin) => void

const apiLabels: Record<ModelApi, string> = {
  text: 'テキスト生成（Responses API）',
  image: '画像生成（Images API）',
  embedding: '埋め込み（Embeddings API）',
  voice: 'リアルタイム音声（Live API）',
  decision: '意思決定（System One API）',
}

export function ManualModelDialog({
  data,
  configure,
  close,
}: Pick<Props, 'data'> & { configure: Configure; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState('')
  const id = input.trim()
  const match = data.modelPlugins?.find((item) => modelKey(item.id) === modelKey(id))
  const valid = match ? !serviceOf(match) : validModelId(id)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  function openModel() {
    if (!valid) return
    if (match) return configure(match)
    const suggestedApi = inferModelApi(id)
    configure({
      id,
      name: id,
      purpose: '接続先で指定された配備名と認証方式を設定してください。',
      kind: suggestedApi ?? 'other',
      operation: suggestedApi,
      suggestedApi,
      status: 'candidate',
      deployments: [],
      configurable: true,
      apim: true,
      ...data.modelConnectionDefaults,
    })
  }
  return (
    <dialog ref={dialog} className="plugin-dialog" aria-labelledby="manual-title" onCancel={close}>
      <header className="row">
        <h2 id="manual-title">
          <PlugZap aria-hidden /> モデルIDで追加
        </h2>
        <button type="button" className="square" aria-label="閉じる" onClick={close}>
          <X />
        </button>
      </header>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          openModel()
        }}
      >
        <p>台帳にないモデルも、Foundry やゲートウェイで使うIDを入力して接続先を設定できます。</p>
        <label>
          モデルID
          <input
            autoFocus
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="例　team-model-v1"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </label>
        {!!id && !valid && <small className="plugin-warning">モデルIDの形式を確認してください。</small>}
        {match && valid && <small>「{match.name}」の接続設定を開きます。</small>}
        <footer className="actions">
          <button type="button" className="secondary" onClick={close}>
            キャンセル
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            接続設定へ
          </button>
        </footer>
      </form>
    </dialog>
  )
}

export function pluginStatus(plugin: ModelPlugin) {
  const { status, reason } = plugin
  if (reason) {
    const unsupported = status === 'candidate' && serviceOf(plugin) && !plugin.configurable
    return { tone: 'unavailable', label: unsupported ? '接続未対応' : '利用不可' }
  }
  if (status === 'enabled') return { tone: 'ready', label: '有効' }
  return status === 'candidate'
    ? { tone: 'unconfigured', label: '未設定' }
    : { tone: 'unconfigured', label: '無効' }
}

export function PluginAction({ plugin, configure }: { plugin: ModelPlugin; configure: Configure }) {
  const candidate = plugin.status === 'candidate'
  const label = candidate ? (plugin.reason ? '理由を見る' : '登録') : '接続設定'
  const Icon = candidate ? (plugin.reason ? CircleAlert : Plus) : Settings2
  return (
    <button
      className="link plugin-action"
      type="button"
      aria-label={candidate && !plugin.reason ? plugin.name + ' を登録' : plugin.name + ' の' + label}
      aria-haspopup="dialog"
      onClick={() => configure(plugin)}
    >
      <Icon aria-hidden />
      {label}
    </button>
  )
}

function directLabel(plugin: ModelPlugin) {
  return serviceOf(plugin) ? 'Azure AI サービス 直接接続' : 'Foundry 直接接続'
}

function ConnectionSummary({ plugin }: { plugin: ModelPlugin }) {
  const { connection, deployment, managed } = plugin
  const api = isModelApi(plugin.operation) ? plugin.operation : undefined
  const gateway = !!connection && isGatewayRoute(connection)
  const source =
    managed || !connection ? '環境の設定' : gateway ? 'API Management（APIM）' : directLabel(plugin)
  return (
    <dl className="plugin-definition">
      <dt>接続方法</dt>
      <dd>{source}</dd>
      {connection?.endpoint && (
        <>
          <dt>接続先URL</dt>
          <dd>{connection.endpoint}</dd>
        </>
      )}
      {connection?.serviceOptions?.region && (
        <>
          <dt>リージョン</dt>
          <dd>{connection.serviceOptions.region}</dd>
        </>
      )}
      {!serviceOf(plugin) && (
        <>
          <dt>配備名</dt>
          <dd>{connection?.deployment ?? deployment ?? '未設定'}</dd>
          <dt>API方式</dt>
          <dd>{api ? apiLabels[api] : '未指定'}</dd>
        </>
      )}
      {(!serviceOf(plugin) || interactive(plugin.operation)) && (
        <>
          <dt>接続確認</dt>
          <dd>
            {plugin.check ? (
              <>
                <span className={plugin.check.ok ? 'plugin-saved' : 'plugin-warning'}>
                  {plugin.check.ok ? '接続確認成功' : '接続確認失敗'}
                </span>
                <small>
                  {new Date(plugin.check.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })} JST
                </small>
              </>
            ) : (
              '未確認'
            )}
          </dd>
        </>
      )}
      <dt>認証方式</dt>
      <dd>
        {!connection || managed
          ? '環境の設定を使用'
          : connection.auth === 'entra'
            ? 'Microsoft Entra ID'
            : gateway
              ? 'APIM 購読キー'
              : 'APIキー'}
      </dd>
      {connection?.keyEnv && !managed && (
        <>
          <dt>キーの設定名</dt>
          <dd>{connection.keyEnv}</dd>
        </>
      )}
    </dl>
  )
}

function ConnectionEditor({
  plugin,
  onChecking,
  disabled,
  cancel,
  save,
}: {
  plugin: ModelPlugin
  disabled: boolean
  onChecking: (checking: boolean) => void
  cancel: () => void
  save: (update: Update) => void
}) {
  const { id, status, deployments, configurable, directKey } = plugin
  const documents = id === serviceOperations.read.id
  const service = !!serviceOf(plugin)
  const current = plugin.managed ? undefined : plugin.connection
  const existing = status === 'registered'
  const [manual, setManual] = useState(!!current || !deployments.length)
  const custom = !!configurable && (manual || !deployments.length)
  const [gateway, selectGateway] = useState(
    current ? isGatewayRoute(current) : !!plugin.apim && !!plugin.gateway,
  )
  const [revision, setRevision] = useState(0)
  const [directURL, setDirectURL] = useState(gateway ? '' : (current?.endpoint ?? ''))
  const [gatewayURL, setGatewayURL] = useState((gateway && current?.endpoint) || plugin.gateway || '')
  const endpoint = gateway ? gatewayURL : directURL
  const parsed = service ? { endpoint: endpoint.trim() } : modelEndpoint(endpoint.trim(), gateway)
  const suggested =
    parsed.api ??
    plugin.suggestedApi ??
    (!current?.api && isModelApi(plugin.operation) ? plugin.operation : undefined)
  const [choice, setChoice] = useState<ModelApi | ''>(
    current?.api && current.api !== suggested ? current.api : '',
  )
  const api = service ? undefined : choice || suggested
  const operation = service ? plugin.operation : api
  const [options, setOptions] = useState<ServiceOptions | undefined>(
    current?.serviceOptions ?? (operation === 'customVision' ? { prediction: 'classify' } : undefined),
  )
  const mismatch = !!parsed.api && api !== parsed.api
  const [profile, setProfile] = useState(() => {
    const selected = plugin.deployment
    return selected && deployments.includes(selected)
      ? selected
      : deployments.length === 1
        ? deployments[0]
        : ''
  })
  const gatewayAuth = directKey ? 'direct' : 'key'
  const [customDeployment, setDeployment] = useState(current?.deployment)
  const defaultName = api === 'voice' || api === 'decision' ? fixedGatewayDeployment[api] : id
  const deployment = customDeployment ?? (gateway ? defaultName : '')
  const [auth, setAuth] = useState(
    current?.auth === 'key'
      ? current.keyEnv || !directKey
        ? 'key'
        : 'direct'
      : gateway || operation === 'customVision'
        ? gatewayAuth
        : 'entra',
  )
  const [keyEnv, setKeyEnv] = useState(current?.keyEnv ?? (gateway ? 'VIVANT_APIM_KEY_MAIN' : ''))
  // Keep the secret out of React state, local storage, URLs and request retries.
  const secret = useRef<HTMLInputElement>(null)
  const [hasSecret, setHasSecret] = useState(false)
  function clearSecret() {
    if (secret.current) secret.current.value = ''
    setHasSecret(false)
  }
  function switchTarget(apim: boolean) {
    if (apim === gateway) return
    clearSecret()
    selectGateway(apim)
    setAuth(apim ? gatewayAuth : 'entra')
    setDeployment(undefined)
    setKeyEnv(apim ? 'VIVANT_APIM_KEY_MAIN' : '')
  }
  const request = !mismatch && operation && requestURL(parsed.endpoint, operation, gateway, options)
  const preview = custom ? request : plugin.managedURL
  const validURL =
    service && !gateway
      ? !!directEndpoint(parsed.endpoint, operation)
      : operation
        ? !!request
        : gateway
          ? !!gatewayBase(parsed.endpoint)
          : validEndpoint(parsed.endpoint, service)
  const validName = service || deploymentName.test(deployment.trim())
  const matchesServer = !gateway || (!!plugin.gateway && gatewayBase(parsed.endpoint) === plugin.gateway)
  const validKey = (gateway ? gatewayKeyReference : keyReference).test(keyEnv.trim())
  const valid = custom
    ? validURL &&
      validServiceOptions(operation, options) &&
      validName &&
      (auth === 'entra' ? !gateway : auth === 'key' ? matchesServer && validKey : directKey && hasSecret)
    : deployments.includes(profile)
  function draft() {
    if (!custom) return { deployment: profile }
    const connection: ModelRoute = {
      endpoint: parsed.endpoint,
      ...(options && { serviceOptions: options }),
      deployment: service ? '' : deployment.trim(),
      ...(api && { api }),
      auth: auth === 'entra' ? 'entra' : 'key',
      ...(auth === 'key' && { keyEnv: keyEnv.trim() }),
      ...(gateway && { gateway: true }),
    }
    return { connection, ...(auth === 'direct' && { apiKey: secret.current?.value }) }
  }
  function submit() {
    if (disabled || !valid) return
    const data = draft()
    clearSecret()
    setRevision((v) => v + 1)
    save({ operation: existing ? 'update' : 'register', ...data })
  }
  function chooseManual(next: boolean) {
    if (manual === next) return
    clearSecret()
    setRevision((v) => v + 1)
    setManual(next)
  }
  return (
    <>
      <fieldset className="plugin-fields" disabled={disabled} onChange={() => setRevision((v) => v + 1)}>
        {!!deployments.length && configurable && (
          <div role="group" className="plugin-choice" aria-label="接続方法">
            <button type="button" aria-pressed={!custom} onClick={() => chooseManual(false)}>
              環境の設定を使う
            </button>
            <button type="button" aria-pressed={custom} onClick={() => chooseManual(true)}>
              個別に入力
            </button>
          </div>
        )}
        {custom ? (
          <>
            {!service && (
              <div>
                <label>
                  API方式
                  <select
                    value={choice}
                    onChange={(event) => {
                      clearSecret()
                      setChoice(event.target.value as ModelApi | '')
                    }}
                  >
                    <option value="">
                      自動判別{suggested ? '　' + apiLabels[suggested] : '（未判明）'}
                    </option>
                    {Object.entries(apiLabels).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {!api && (
                  <small>
                    API方式を特定できません。設定は保存できます。接続確認と有効化には方式を選んでください。
                  </small>
                )}
              </div>
            )}
            {plugin.apim && (
              <label>
                接続経路
                <select
                  value={gateway ? 'apim' : 'azure'}
                  onChange={(e) => switchTarget(e.target.value === 'apim')}
                >
                  <option value="apim">API Management（APIM）</option>
                  <option value="azure">{directLabel(plugin)}</option>
                </select>
              </label>
            )}
            <div>
              <label>
                {gateway ? 'ゲートウェイURL' : '接続先URL'}
                <input
                  type={gateway ? 'text' : 'url'}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  placeholder={
                    gateway
                      ? 'https://gateway.example.org/team'
                      : operation === 'foundryIQ'
                        ? 'https://<resource>.search.windows.net'
                        : operation === 'contentUnderstanding'
                          ? 'https://<resource>.services.ai.azure.com'
                          : service
                            ? 'https://<resource>.cognitiveservices.azure.com'
                            : 'https://<resource>.openai.azure.com'
                  }
                  value={endpoint}
                  onChange={(event) => {
                    // Never carry an entered key over to another destination.
                    clearSecret()
                    if (gateway) setGatewayURL(event.target.value)
                    else setDirectURL(event.target.value)
                  }}
                />
              </label>
              <small className={endpoint && !validURL ? 'plugin-warning' : ''}>
                {mismatch
                  ? 'URLと選択したAPI方式が異なります。URLを確認するか「自動判別」を選んでください。'
                  : endpoint && !validURL
                    ? 'HTTPS のURLを確認してください。ポート番号、クエリ、キーは含めません。'
                    : operation === 'foundryIQ'
                      ? 'Azure AI Search のベースURLを入力します。'
                      : service
                        ? (gateway ? 'ゲートウェイ' : 'Azure AI サービス') + ' のベースURLを入力します。'
                        : 'ベースURLまたはAPIのURLを入力します。APIのパスがあるときは、その方式を優先して自動判別します。'}
              </small>
            </div>
            {service && <ServiceSettings operation={operation} options={options} change={setOptions} />}
            {preview && <EndpointPreview url={preview} documents={documents} operation={operation} />}
            <div className="plugin-inputs">
              {!service && (
                <div>
                  <label>
                    配備名
                    <input
                      autoComplete="off"
                      spellCheck={false}
                      autoCapitalize="off"
                      placeholder="例　team-model-01"
                      value={deployment}
                      onChange={(event) => setDeployment(event.target.value)}
                    />
                  </label>
                  {deployment && !validName && (
                    <small className="plugin-warning">配備名の形式を確認してください。</small>
                  )}
                </div>
              )}
              <label>
                認証方式
                <select
                  value={auth}
                  onChange={(event) => {
                    clearSecret()
                    setAuth(event.target.value)
                  }}
                >
                  {!gateway && operation !== 'customVision' && (
                    <option value="entra">Microsoft Entra ID（推奨）</option>
                  )}
                  {operation !== 'immersiveReader' && (
                    <option value="key">{gateway ? '購読キー' : 'APIキー'}（サーバー設定名）</option>
                  )}
                  {directKey && operation !== 'immersiveReader' && (
                    <option value="direct">{gateway ? '購読キー' : 'APIキー'}（直接入力）</option>
                  )}
                </select>
              </label>
            </div>
            {auth === 'key' ? (
              <div key="keyReference">
                <label>
                  キーの設定名
                  <input
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="off"
                    placeholder={gateway ? 'VIVANT_APIM_KEY_MAIN' : 'VIVANT_MODEL_KEY_TEAM'}
                    value={keyEnv}
                    onChange={(event) => setKeyEnv(event.target.value)}
                  />
                </label>
                {gateway && (
                  <small className={matchesServer ? '' : 'plugin-warning'}>
                    サーバーの購読キーは設定済みのゲートウェイURLと一致する場合に使えます。
                    {!matchesServer &&
                      (directKey
                        ? '別のURLでは「購読キー（直接入力）」を選んでください。'
                        : 'サーバーの設定を確認してください。')}
                  </small>
                )}
                <small className={keyEnv && !validKey ? 'plugin-warning' : ''}>
                  {gateway ? 'VIVANT_APIM_KEY_' : 'VIVANT_MODEL_KEY_'}
                  で始まるサーバーの環境変数名を指定します。キー本体は入力しないでください。
                </small>
              </div>
            ) : auth === 'direct' && directKey ? (
              <div key="secret">
                <label>
                  {gateway ? 'APIM 購読キー' : 'APIキー'}
                  <input
                    ref={secret}
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    onChange={(e) => setHasSecret(/^[!-~]{16,512}$/.test(e.target.value))}
                  />
                </label>
                <small>登録時に暗号化して保存します。URLを変更すると入力したキーは消去されます。</small>
              </div>
            ) : (
              <small>
                VIVANT の実行環境に、指定した{service ? 'サービス' : 'モデル'}を呼び出す権限が必要です。
              </small>
            )}
          </>
        ) : service ? (
          <small>管理者が用意したサービスの接続先と認証設定を使います。</small>
        ) : (
          <div>
            <label>
              配備名
              <select value={profile} onChange={(event) => setProfile(event.target.value)}>
                {!deployments.includes(profile) && <option value="">配備を選択してください</option>}
                {deployments.map((item) => (
                  <option value={item} key={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <small>管理者が用意した接続先と認証設定を使います。</small>
          </div>
        )}
      </fieldset>
      {custom && !service && (
        <small>
          {gateway ? 'ゲートウェイ' : 'Foundry'}の配備に対応するモデルIDが <code>{id}</code>{' '}
          か確認してください。
        </small>
      )}
      {!custom && preview && <EndpointPreview url={preview} documents={documents} />}
      <ConnectionCheck
        key={revision}
        target={id}
        draft={draft}
        disabled={disabled || !valid || (custom && !operation)}
        onChecking={onChecking}
      />
      <small>接続定義は無効の状態で保存されます。</small>
      <footer className="actions">
        <button className="secondary" type="button" disabled={disabled} onClick={cancel}>
          キャンセル
        </button>
        <button className="primary" type="button" disabled={disabled || !valid} onClick={submit}>
          {existing ? '変更を保存' : documents ? '3モデルを一括登録' : '接続定義を登録'}
        </button>
      </footer>
    </>
  )
}

export function ModelPluginDialog({
  data,
  plugin,
  send,
  busy,
  refresh,
  error,
  close,
}: Pick<Props, 'data' | 'send' | 'busy' | 'refresh'> & {
  plugin: ModelPlugin
  error?: string
  close: (focus?: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { name, id, status, reason, purpose, usage } = plugin
  const service = !!serviceOf(plugin)
  const subject = service ? 'サービス' : 'モデル'
  const badge = pluginStatus(plugin)
  const candidate = status === 'candidate'
  const enabled = status === 'enabled'
  const canConfigure = !!plugin.configurable || !!plugin.deployments.length
  const [view, setView] = useState<'summary' | 'edit' | 'remove'>('summary')
  const [saved, setSaved] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const documents = id === serviceOperations.read.id
  const locked = saving || checking
  const savedRoute = plugin.connection
  const preview =
    savedRoute && plugin.operation
      ? requestURL(
          savedRoute.endpoint,
          plugin.operation,
          isGatewayRoute(savedRoute),
          savedRoute.serviceOptions,
        )
      : plugin.managedURL
  const removing = view === 'remove' && status === 'registered'
  const editing = (view === 'edit' || candidate) && !enabled && canConfigure && !reason
  const canEnable =
    status === 'registered' &&
    !reason &&
    (service || !!plugin.operation) &&
    (plugin.connection || (plugin.deployment && plugin.deployments.includes(plugin.deployment)))
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  async function submit(update: Update) {
    if (busy || locked) return
    setSaving(true)
    setFailed(false)
    try {
      const ok = await send({ action: 'modelPlugin', target: id, ...update })
      if (!ok) setFailed(true)
      else if (update.operation === 'register' || update.operation === 'update') {
        setSaved(true)
        setView('summary')
        dialog.current?.focus()
      } else close(update.operation !== 'remove')
    } finally {
      setSaving(false)
    }
  }
  const dismiss = () => close(saved)
  function back() {
    if (candidate) dismiss()
    else {
      setFailed(false)
      setView('summary')
    }
  }
  return (
    <dialog
      ref={dialog}
      className="plugin-dialog"
      aria-labelledby="plugin-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) dismiss()
      }}
    >
      <header className="row">
        <h2 id="plugin-title">
          <PlugZap aria-hidden />
          {removing
            ? '接続定義の登録解除'
            : candidate
              ? subject + 'の登録'
              : editing
                ? '接続定義の編集'
                : subject + 'の接続設定'}
        </h2>
        <button type="button" className="square" aria-label="閉じる" onClick={dismiss} disabled={saving}>
          <X />
        </button>
      </header>
      <div className="plugin-identity">
        <div>
          <h3>{name}</h3>
          {name !== id && !documents && <small>{id}</small>}
        </div>
        <div className="connection-state">
          <span data-status={badge.tone}>{badge.label}</span>
        </div>
      </div>
      {failed && <p role="alert">{error || '変更を保存できません。最新の接続状態を確認してください。'}</p>}
      {removing ? (
        <>
          <p>
            VIVANTからこの接続定義を解除します。{service ? 'Azure のリソース' : 'Foundryの配備'}
            と過去の業務記録は残ります。
          </p>
          <footer className="actions">
            <button type="button" className="secondary" onClick={back} disabled={locked}>
              戻る
            </button>
            <button
              className="primary"
              type="button"
              disabled={busy || locked}
              onClick={() => submit({ operation: 'remove' })}
            >
              登録を解除
            </button>
          </footer>
        </>
      ) : (
        <>
          {documents ? <DocumentModels registered={!!plugin.documentModels} /> : <p>{purpose}</p>}
          {!!usage && <p className="plugin-usage">利用先　{usage}</p>}
          {editing ? (
            <ConnectionEditor
              key={plugin.gateway}
              onChecking={setChecking}
              plugin={plugin}
              disabled={busy || locked}
              save={submit}
              cancel={back}
            />
          ) : (
            <>
              {saved && status === 'registered' && (
                <p className="plugin-saved" role="status">
                  <Check aria-hidden />{' '}
                  {documents
                    ? '3モデルを登録しました。利用を許可すると一括で有効になります。'
                    : '保存しました。現在は無効です。'}
                </p>
              )}
              {!candidate && <ConnectionSummary plugin={plugin} />}
              {preview && (enabled || canEnable) && (
                <EndpointPreview url={preview} documents={documents} operation={plugin.operation} />
              )}
              {!reason && (enabled || canEnable) && (
                <ConnectionCheck
                  key={JSON.stringify([id, savedRoute, plugin.deployment, preview])}
                  target={id}
                  disabled={busy || locked}
                  onChecking={setChecking}
                  refresh={refresh}
                />
              )}
              {reason && <p className="plugin-warning">{reason}</p>}
              {plugin.operation === 'foundryIQ' && data.knowledgeSearch && (
                <section className="stack" aria-label="Foundry IQ の自動検索">
                  <h3>外部ナレッジの自動検索</h3>
                  <small>標準の業務知識は登録不要です。<a href="#knowledge">作戦室の知識基盤</a>で状態を確認できます。</small>
                  {data.knowledgeSearch === 'invalid' ? (
                    <p className="plugin-warning">設定を読み取れません。検索対象と利用許可を確認してください。</p>
                  ) : data.knowledgeSearch.length ? (
                    <>
                      {data.knowledgeSearch.map((policy) => (
                        <p key={policy.label}>
                          <strong>{policy.label} ・ 対象業務 {policy.count} 件</strong>
                          <small>
                            文字・音声相談 {policy.consultation ? 'あり' : 'なし'} ／ 業務実行 {policy.workflow ? 'あり' : 'なし'}
                            {' ・ '}{policy.approved ? '接続許可を確認済み' : '接続の有効化と許可の照合が必要'}
                          </small>
                        </p>
                      ))}
                      <small>検索時は許可された語句を送ります。接続が無効になると、必須の検索が必要な処理は停止します。</small>
                    </>
                  ) : <p>全社文書の自動検索は未設定です。利用する場合は外部接続と Azure の配備設定で対象と用途を指定します。</p>}
                </section>
              )}
              {enabled && !reason && interactive(plugin.operation) && (
                <ServiceRunner
                  data={data}
                  plugin={plugin}
                  disabled={busy || locked}
                  onRunning={setChecking}
                />
              )}
              {!reason && !enabled && !canEnable && !canConfigure && (
                <p className="plugin-warning">
                  利用できる接続設定がありません。管理者に設定を依頼してください。
                </p>
              )}
              {!reason && !enabled && !canEnable && canConfigure && (
                <p>
                  {!service && !plugin.operation
                    ? '接続確認と有効化には「編集」からAPI方式を指定してください。'
                    : '編集から接続先を指定してください。'}
                </p>
              )}
              {enabled && (
                <p>
                  無効にすると、この{subject}を使う機能や業務が停止する場合があります。接続定義は残ります。
                </p>
              )}
              {canEnable && (
                <p>
                  {documents
                    ? '企業調査では必要に応じて公開PDFの原本全体をこの接続先に送信します。手動で選ぶPDFは送信前に確認できます。'
                    : id === serviceOperations.language.id
                      ? '企業調査では長い資料の抜粋をこの接続先に送信し、重要な語句を抽出します。'
                      : interactive(plugin.operation)
                        ? '有効にすると、この画面や業務の入力欄から手動で送信できます。'
                        : '有効にすると、VIVANTはこの接続先に業務データを送信できます。'}
                  {!service && '用途が合う場合は、廃止予定モデルからの自動切替の候補にもなります。'}
                  試行を含め、利用量に応じて費用が発生します。
                </p>
              )}
              <footer className="actions">
                {status === 'registered' && (
                  <>
                    <button
                      type="button"
                      className="link"
                      disabled={locked}
                      onClick={() => setView('remove')}
                    >
                      登録解除
                    </button>
                    {canConfigure && !reason && (
                      <button
                        type="button"
                        className="link"
                        disabled={locked}
                        onClick={() => setView('edit')}
                      >
                        <Pencil aria-hidden /> 編集
                      </button>
                    )}
                  </>
                )}
                <button type="button" className="secondary" onClick={dismiss} disabled={saving}>
                  閉じる
                </button>
                {enabled && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || locked}
                    onClick={() => submit({ operation: 'disable' })}
                  >
                    無効化
                  </button>
                )}
                {canEnable && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || locked}
                    onClick={() =>
                      submit({
                        operation: 'enable',
                        ...((!plugin.connection || plugin.managed) && { deployment: plugin.deployment }),
                      })
                    }
                  >
                    {documents ? '3モデルの利用を許可して有効化' : '利用を許可して有効化'}
                  </button>
                )}
              </footer>
            </>
          )}
        </>
      )}
    </dialog>
  )
}

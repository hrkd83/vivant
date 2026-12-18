import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, Pencil, PlugZap, Plus, Settings2, X } from 'lucide-react'
import { deploymentName, keyReference, validEndpoint } from '../server/pluginRoute'
import type { Command, ModelPlugin, ModelRoute } from '../server/schema'
import type { Props } from './Studio'
import { serviceOf } from './connectionCategories'
import './ModelPlugin.css'

type Change = Extract<Command, { action: 'modelPlugin' }>
type Update = Omit<Change, 'action' | 'target'>
export type Configure = (plugin: ModelPlugin) => void

export function pluginStatus(plugin: ModelPlugin) {
  const { status, reason } = plugin
  if (reason) return { tone: 'unavailable', label: status === 'candidate' ? '登録不可' : '利用不可' }
  if (status === 'enabled') return { tone: 'ready', label: '有効' }
  return status === 'candidate'
    ? { tone: 'available', label: '登録可能' }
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

function ConnectionSummary({ plugin }: { plugin: ModelPlugin }) {
  const { connection, deployment, managed } = plugin
  const source = managed || !connection ? '環境の設定' : '個別に入力'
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
      {!serviceOf(plugin) && (
        <>
          <dt>配備名</dt>
          <dd>{connection?.deployment ?? deployment ?? '未設定'}</dd>
        </>
      )}
      <dt>認証方式</dt>
      <dd>
        {!connection || managed
          ? '環境の設定を使用'
          : connection.auth === 'entra'
            ? 'Microsoft Entra ID'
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
  disabled,
  cancel,
  save,
}: {
  plugin: ModelPlugin
  disabled: boolean
  cancel: () => void
  save: (update: Update) => void
}) {
  const { id, status, deployments, configurable, directKey } = plugin
  const service = !!serviceOf(plugin)
  const current = plugin.managed ? undefined : plugin.connection
  const existing = status === 'registered'
  const [manual, setManual] = useState(!!current || !deployments.length)
  const custom = configurable && (manual || !deployments.length)
  const [profile, setProfile] = useState(() => {
    const selected = plugin.deployment
    return selected && deployments.includes(selected)
      ? selected
      : deployments.length === 1
        ? deployments[0]
        : ''
  })
  const [endpoint, setEndpoint] = useState(current?.endpoint ?? '')
  const [deployment, setDeployment] = useState(current?.deployment ?? '')
  const [auth, setAuth] = useState(
    current?.auth === 'key' ? (current.keyEnv || !directKey ? 'key' : 'direct') : 'entra',
  )
  const [keyEnv, setKeyEnv] = useState(current?.keyEnv ?? '')
  // Keep the secret out of React state, local storage, URLs and request retries.
  const secret = useRef<HTMLInputElement>(null)
  const [hasSecret, setHasSecret] = useState(false)
  const validURL = validEndpoint(endpoint.trim(), service)
  const validName = service || deploymentName.test(deployment.trim())
  const validKey = keyReference.test(keyEnv.trim())
  const valid = custom
    ? validURL && validName && (auth === 'entra' || (auth === 'key' ? validKey : directKey && hasSecret))
    : deployments.includes(profile)
  function submit() {
    if (disabled || !valid) return
    const operation = existing ? 'update' : 'register'
    if (!custom) return save({ operation, deployment: profile })
    const connection: ModelRoute = {
      endpoint: endpoint.trim(),
      deployment: service ? '' : deployment.trim(),
      auth: auth === 'entra' ? 'entra' : 'key',
      ...(auth === 'key' && { keyEnv: keyEnv.trim() }),
    }
    if (auth !== 'direct') return save({ operation, connection })
    if (!directKey || !secret.current?.value) return
    const apiKey = secret.current.value
    secret.current.value = ''
    setHasSecret(false)
    save({ operation, connection, apiKey })
  }
  return (
    <>
      <fieldset className="plugin-fields" disabled={disabled}>
        {!!deployments.length && configurable && (
          <div role="group" className="plugin-choice" aria-label="接続方法">
            <button
              type="button"
              aria-pressed={!custom}
              onClick={() => {
                setManual(false)
                setHasSecret(false)
              }}
            >
              環境の設定を使う
            </button>
            <button type="button" aria-pressed={custom} onClick={() => setManual(true)}>
              個別に入力
            </button>
          </div>
        )}
        {custom ? (
          <>
            <div>
              <label>
                接続先URL
                <input
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  placeholder={
                    service
                      ? 'https://example.cognitiveservices.azure.com'
                      : 'https://example.openai.azure.com'
                  }
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                />
              </label>
              <small className={endpoint && !validURL ? 'plugin-warning' : ''}>
                {service ? 'Azure AI サービス' : 'Foundry'}{' '}
                のベースURLを入力します。クエリやキーは含めません。
              </small>
            </div>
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
                    setAuth(event.target.value)
                    setHasSecret(false)
                  }}
                >
                  <option value="entra">Microsoft Entra ID（推奨）</option>
                  <option value="key">APIキー（サーバー設定名）</option>
                  {directKey && <option value="direct">APIキー（直接入力）</option>}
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
                    placeholder="VIVANT_MODEL_KEY_TEAM"
                    value={keyEnv}
                    onChange={(event) => setKeyEnv(event.target.value)}
                  />
                </label>
                <small className={keyEnv && !validKey ? 'plugin-warning' : ''}>
                  VIVANT_MODEL_KEY_
                  で始まるサーバーの環境変数名を指定します。キー本体は入力しないでください。
                </small>
              </div>
            ) : auth === 'direct' && directKey ? (
              <div key="secret">
                <label>
                  APIキー
                  <input
                    ref={secret}
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    onChange={(e) => setHasSecret(/^[!-~]{16,512}$/.test(e.target.value))}
                  />
                </label>
                <small>暗号化して保存します。保存後は表示せず、編集時には再入力が必要です。</small>
              </div>
            ) : (
              <small>
                Vivant の実行環境に、指定した{service ? 'サービス' : 'モデル'}を呼び出す権限が必要です。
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
        <p>
          登録前に、Foundry でこの配備のモデルIDが <code>{id}</code> と一致することを確認してください。
        </p>
      )}
      <small>接続定義は無効の状態で保存されます。</small>
      <footer className="actions">
        <button className="secondary" type="button" disabled={disabled} onClick={cancel}>
          キャンセル
        </button>
        <button className="primary" type="button" disabled={disabled || !valid} onClick={submit}>
          {existing ? '変更を保存' : '接続定義を登録'}
        </button>
      </footer>
    </>
  )
}

export function ModelPluginDialog({
  plugin,
  send,
  busy,
  error,
  close,
}: Pick<Props, 'send' | 'busy'> & {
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
  const removing = view === 'remove' && status === 'registered'
  const editing = (view === 'edit' || candidate) && !enabled && canConfigure && !reason
  const canEnable =
    status === 'registered' &&
    !reason &&
    (plugin.connection || (plugin.deployment && plugin.deployments.includes(plugin.deployment)))
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  async function submit(update: Update) {
    if (busy || saving) return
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
          {name !== id && <small>{id}</small>}
        </div>
        <div className="connection-state">
          <span data-status={badge.tone}>{badge.label}</span>
        </div>
      </div>
      {failed && <p role="alert">{error || '変更を保存できません。最新の接続状態を確認してください。'}</p>}
      {removing ? (
        <>
          <p>
            Vivantからこの接続定義を解除します。{service ? 'Azure のリソース' : 'Foundryの配備'}
            と過去の業務記録は残ります。
          </p>
          <footer className="actions">
            <button type="button" className="secondary" onClick={back} disabled={saving}>
              戻る
            </button>
            <button
              className="primary"
              type="button"
              disabled={busy || saving}
              onClick={() => submit({ operation: 'remove' })}
            >
              登録を解除
            </button>
          </footer>
        </>
      ) : (
        <>
          <p>{purpose}</p>
          {!!usage && <p className="plugin-usage">利用先　{usage}</p>}
          {editing ? (
            <ConnectionEditor plugin={plugin} disabled={busy || saving} save={submit} cancel={back} />
          ) : (
            <>
              {saved && status === 'registered' && (
                <p className="plugin-saved" role="status">
                  <Check aria-hidden /> 保存しました。現在は無効です。
                </p>
              )}
              {!candidate && <ConnectionSummary plugin={plugin} />}
              {reason && <p className="plugin-warning">{reason}</p>}
              {!reason && !enabled && !canEnable && !canConfigure && (
                <p className="plugin-warning">
                  利用できる接続設定がありません。管理者に設定を依頼してください。
                </p>
              )}
              {!reason && !enabled && !canEnable && canConfigure && (
                <p>編集から接続先を指定してください。</p>
              )}
              {enabled && (
                <p>
                  無効にすると、この{subject}を使う機能や業務が停止する場合があります。接続定義は残ります。
                </p>
              )}
              {canEnable && (
                <p>
                  有効にすると、Vivantはこの接続先に業務データを送信できます。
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
                      disabled={saving}
                      onClick={() => setView('remove')}
                    >
                      登録解除
                    </button>
                    {canConfigure && !reason && (
                      <button
                        type="button"
                        className="link"
                        disabled={saving}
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
                    disabled={busy || saving}
                    onClick={() => submit({ operation: 'disable' })}
                  >
                    無効化
                  </button>
                )}
                {canEnable && (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || saving}
                    onClick={() =>
                      submit({
                        operation: 'enable',
                        ...((!plugin.connection || plugin.managed) && { deployment: plugin.deployment }),
                      })
                    }
                  >
                    利用を許可して有効化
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

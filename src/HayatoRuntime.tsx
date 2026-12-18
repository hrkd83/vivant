import { ChevronDown, Cpu } from 'lucide-react'
import type { Dashboard } from '../server/schema'

type Runtime = NonNullable<Dashboard['hayato']>
const stateLabel = { ready: '待機中', working: '処理中', offline: '停止中' }

export function HayatoRuntimeFacts({ runtime }: { runtime: Runtime }) {
  return (
    <>
      <dt>実行基盤</dt>
      <dd>
        {runtime.name} {runtime.version && <code>{runtime.version}</code>}
      </dd>
      {!runtime.hosted && !!runtime.pid && (
        <>
          <dt>プロセスID</dt>
          <dd>
            <code>{runtime.pid}</code>
          </dd>
        </>
      )}
      {runtime.id && (
        <>
          <dt>実行ID</dt>
          <dd>
            <code>{runtime.id}</code>
          </dd>
        </>
      )}
      {runtime.hostedVersion && (
        <>
          <dt>Foundryの配備版</dt>
          <dd>第{runtime.hostedVersion}版</dd>
        </>
      )}
      <dt>{runtime.hosted ? '実行中の処理' : '相談セッション'}</dt>
      <dd>{runtime.sessions}件（全相談の合計）</dd>
      {runtime.cleanup && (
        <>
          <dt>セッション停止</dt>
          <dd>
            確認済み {runtime.cleanup.confirmed}件 ・ 未確認 {runtime.cleanup.pending}件
          </dd>
        </>
      )}
      <dt>起動後の実行</dt>
      <dd>{runtime.runs}回</dd>
    </>
  )
}

export function HayatoState({ state }: { state: Runtime['state'] }) {
  return (
    <span className="hayato-state" data-state={state}>
      {stateLabel[state]}
    </span>
  )
}

export function HayatoRuntime({ runtime, azure }: { runtime: Runtime; azure: boolean }) {
  const hosted = azure && runtime.hosted
  return (
    <details className="hayato-runtime">
      <summary>
        <Cpu aria-hidden />
        ハヤトの実行環境
        <HayatoState state={runtime.state} />
        <ChevronDown aria-hidden />
      </summary>
      <div>
        <dl>
          <dt>社員ID</dt>
          <dd>
            <code>{runtime.employeeId}</code>
          </dd>
          {runtime.agent && (
            <>
              <dt>実行時の定義</dt>
              <dd>Vivant 第{runtime.agent.revision}版</dd>
              <dt>{hosted ? '登録名' : '登録予定名'}</dt>
              <dd>
                <code>{runtime.agent.name}</code>
              </dd>
              <dt>Hosted Agent</dt>
              <dd>{hosted ? 'Microsoft Foundry' : runtime.hosted ? 'ローカルの独立コンテナ' : '未配備'}</dd>
            </>
          )}
          <HayatoRuntimeFacts runtime={runtime} />
        </dl>
        <small>
          ハヤトは業務や記憶を確認し、専門担当を呼ぶか判断します。
          通話中は音声モデルが会話を続け、確認できたことを自然に補足・訂正します。
        </small>
      </div>
    </details>
  )
}

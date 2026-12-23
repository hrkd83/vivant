import type { PluginOperation } from '../server/pluginRoute'
import { validServiceOptions } from '../server/pluginRoute'
import type { ServiceOptions } from '../server/schema'

export function ServiceSettings({
  operation,
  options,
  change,
}: {
  operation?: PluginOperation
  options?: ServiceOptions
  change: (options?: ServiceOptions) => void
}) {
  const valid = validServiceOptions(operation, options)
  if (operation === 'translator')
    return (
      <label>
        リソースのリージョン
        <input
          placeholder="例　japaneast"
          autoCapitalize="off"
          spellCheck={false}
          value={options?.region ?? ''}
          onChange={(event) => {
            const region = event.target.value.trim().toLowerCase()
            change(region ? { region } : undefined)
          }}
        />
        <small className={!valid ? 'plugin-warning' : ''}>
          リージョン名を英数字で指定します。グローバルリソースの場合は空欄にします。
        </small>
      </label>
    )
  if (operation === 'foundryIQ')
    return (
      <label>
        ナレッジベース名
        <input
          autoCapitalize="off"
          spellCheck={false}
          placeholder="例　product-manuals"
          value={options?.knowledgeBase ?? ''}
          onChange={(event) => change({ knowledgeBase: event.target.value.trim() })}
        />
        <small className={options?.knowledgeBase && !valid ? 'plugin-warning' : ''}>
          Azure AI Search に設定した名前を小文字の英数字とハイフンで指定します。
        </small>
      </label>
    )
  if (operation === 'customVision')
    return (
      <>
        <label>
          プロジェクトID
          <input
            value={options?.projectId ?? ''}
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            onChange={(event) => change({ ...options, projectId: event.target.value.trim() })}
          />
        </label>
        <div className="plugin-inputs">
          <label>
            公開名
            <input
              value={options?.publishedName ?? ''}
              placeholder="例　Iteration1"
              onChange={(event) => change({ ...options, publishedName: event.target.value })}
            />
          </label>
          <label>
            予測の種類
            <select
              value={options?.prediction ?? 'classify'}
              onChange={(event) =>
                change({ ...options, prediction: event.target.value === 'detect' ? 'detect' : 'classify' })
              }
            >
              <option value="classify">画像分類</option>
              <option value="detect">物体検出</option>
            </select>
          </label>
        </div>
        <small className={options?.projectId && options.publishedName && !valid ? 'plugin-warning' : ''}>
          プロジェクトの UUID と公開済みイテレーションの名前を指定し、予測リソースのキーを使います。
        </small>
      </>
    )
  if (operation === 'immersiveReader')
    return <small>サーバーに設定した Immersive Reader 専用の Entra ID とサブドメインを使います。</small>
  if (operation === 'contentUnderstanding')
    return (
      <small>音声・動画の解析には、Azure 側で既定の生成モデルと埋め込みモデルを設定してください。</small>
    )
  return null
}

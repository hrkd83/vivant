import { changeGrants, modelPlugins, profileForCheck } from './ai-config.ts'
import { documentModels } from './azureServices.ts'
import { checkModelOperation, ModelCheckError, ModelCheckHttpError } from './checkModelOperation.ts'
import { gatewayTransport } from './gatewayTransport.ts'
import { pluginCredential } from './pluginAuth.ts'
import { pluginOperation, savedCredential } from './pluginBindings.ts'
import { documentURL, isDocumentModel, type DocumentModel } from './pluginRoute.ts'
import type { ModelGrant, ModelRoute } from './schema.ts'

type Input = {
  target: string
  connection?: ModelRoute
  apiKey?: string
  deployment?: string
  documentModel?: DocumentModel | 'all'
}
const failed = (message: string) => ({ ok: false, message })
const invalid = () => failed('モデル、接続経路、URL、配備名と認証方式を確認してください。')

// No writes, activation, prompts from the browser, or calls to normal workflows.
// An unsaved draft must supply its own credential. Never merge it with a saved key.
export async function checkModelConnection(
  input: Input,
  grants: ModelGrant[],
  signal: AbortSignal,
  send: typeof fetch = fetch,
) {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.target !== 'string' ||
    Object.keys(input).some(
      (k) => !['target', 'connection', 'apiKey', 'deployment', 'documentModel'].includes(k),
    )
  )
    return invalid()
  const { target, connection, apiKey, deployment } = input
  const plugin = modelPlugins(grants).find((p) => p.id === target)
  if (plugin?.reason || (!plugin && !connection)) return invalid()
  const saved = grants.find((g) => g.id === target)
  const operation = connection
    ? (connection.api ??
      (plugin && !plugin.service ? plugin.suggestedApi : pluginOperation(target, connection)))
    : plugin?.operation
  if (!operation) return failed('接続先の API を指定してから確認してください。')
  if (
    input.documentModel !== undefined &&
    (operation !== 'read' || (input.documentModel !== 'all' && !isDocumentModel(input.documentModel)))
  )
    return invalid()
  let auth
  try {
    if (connection !== undefined || apiKey !== undefined || deployment !== undefined) {
      if (
        saved?.enabled ||
        (apiKey !== undefined && (typeof apiKey !== 'string' || !/^[!-~]{16,512}$/.test(apiKey)))
      )
        return invalid()
      const draft = changeGrants(grants, {
        action: 'modelPlugin',
        target,
        operation: saved ? 'update' : 'register',
        connection,
        apiKey,
        deployment,
      })?.find((g) => g.id === target)
      if (!draft) return invalid()
      if (draft.connection) auth = await pluginCredential(draft.connection, operation, signal, apiKey)
      else if (deployment) auth = await profileForCheck(target, deployment, signal)
      else return invalid()
    } else {
      if (saved?.connection) auth = await savedCredential(target, saved.connection, signal)
      else if (saved?.deployment) auth = await profileForCheck(target, saved.deployment, signal)
      else return invalid()
    }
  } catch {
    if (operation === 'immersiveReader')
      return failed('Immersive Reader 専用の Entra ID とサブドメインの設定を確認してください。')
    return failed('認証情報を取得できません。キーの設定や実行環境の認証を確認してください。')
  }
  let checking: DocumentModel | undefined
  try {
    const transport = gatewayTransport(auth.url)
    const request: typeof fetch = (url, init) => send(url, { ...init, ...transport })
    if (operation === 'read') {
      // One credential lookup, one bounded sample per model. Stop at the first error.
      const models = input.documentModel === 'all' ? documentModels : [input.documentModel ?? 'read']
      for (const model of models) {
        checking = model
        const url = documentURL(auth.url, model)
        await checkModelOperation(operation, { ...auth, url }, signal, request)
      }
      return {
        ok: true,
        message:
          input.documentModel === 'all'
            ? 'Read・Layout・Invoice の解析要求がすべて受け付けられました。'
            : 'prebuilt-' + checking + ' の解析要求が受け付けられました。',
      }
    }
    await checkModelOperation(operation, { ...auth, target }, signal, request)
    if (operation === 'immersiveReader')
      return {
        ok: true,
        message: '専用の認証情報と閲覧画面を確認しました。利用権限は文章を開いたときに確認されます。',
      }
    if (operation === 'contentUnderstanding')
      return { ok: true, message: 'サンプル画像の解析要求が受け付けられました。' }
    return { ok: true, message: '接続を確認しました。正常な応答を受信しました。' }
  } catch (error) {
    const failure = (message: string) =>
      failed(
        checking && input.documentModel === 'all'
          ? 'prebuilt-' + checking + ' の確認で停止しました。' + message
          : message,
      )
    if (signal.aborted) return failed('接続確認を中断しました。時間をおいてお試しください。')
    if (error instanceof ModelCheckError) return failure(error.message)
    if (error instanceof ModelCheckHttpError) {
      const { status } = error
      const hint =
        status === 401 || status === 403
          ? '認証情報とモデルの利用権限を確認してください。'
          : status === 404
            ? 'リクエスト先と配備名を確認してください。'
            : status === 429
              ? '利用上限や混雑状況を確認してください。'
              : '接続先の状態とモデルの対応形式を確認してください。'
      return failure('HTTP ' + status + '　' + hint)
    }
    return failure('接続を確認できません。URL、ネットワークと応答形式を確認してください。')
  }
}

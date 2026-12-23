import { analyzeMedia } from './azureMedia.ts'
import { analyzeTextService } from './azureTextServices.ts'
import { interactive, serviceOperation } from './azureServices.ts'
import { readerSession } from './immersiveReader.ts'
import { connectionDigest, customCredential } from './pluginBindings.ts'
import { captureUsage } from './usage.ts'
import type { ModelGrant } from './schema.ts'

type Call = {
  target: string
  binding: string
  input: { text?: string; to?: string; base64?: string; mime?: string }
}

// An interactive run uses only the enabled route the user saw. A new destination
// under the same service ID requires the page to pick up its new binding first.
export async function runAzureService(
  call: Call,
  grants: ModelGrant[],
  signal: AbortSignal,
  send: typeof fetch = fetch,
) {
  const denied = { ok: false, message: '有効な接続と送信先を確認してから、もう一度実行してください。' }
  if (
    !call ||
    typeof call !== 'object' ||
    Object.keys(call).some((key) => !['target', 'binding', 'input'].includes(key))
  )
    return denied
  const { target, binding, input } = call
  const operation = serviceOperation(target)
  if (
    typeof target !== 'string' ||
    !interactive(operation) ||
    typeof binding !== 'string' ||
    !binding ||
    !grants.some((g) => g.id === target && g.enabled && g.binding === binding) ||
    connectionDigest(target) !== binding
  )
    return denied
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !['text', 'to', 'base64', 'mime'].includes(key))
  )
    return { ok: false, message: 'サービスの入力形式を確認してください。' }

  if (operation === 'immersiveReader' && Object.keys(input).length) return denied
  let status: number | undefined
  let accepted = false
  const request: typeof fetch = async (url, init) => {
    signal.throwIfAborted()
    if (connectionDigest(target) !== binding) throw Error()
    const response = await send(url, init)
    status = response.status
    accepted ||= response.ok
    return response
  }
  try {
    const auth = await customCredential(target, signal)
    signal.throwIfAborted()
    if (connectionDigest(target) !== binding) return denied
    if (operation === 'immersiveReader') {
      // The browser passes the text directly to the Reader frame.
      return { ok: true, session: readerSession(auth) }
    }
    let result: string
    if (operation === 'vision' || operation === 'customVision' || operation === 'contentUnderstanding') {
      const { base64, mime } = input
      if (typeof base64 !== 'string' || typeof mime !== 'string' || Object.keys(input).length !== 2)
        return { ok: false, message: 'ファイルを選択してください。' }
      result = await analyzeMedia(operation, auth, { base64, mime }, signal, request)
    } else {
      result = await analyzeTextService(operation, auth, input, signal, request)
    }
    signal.throwIfAborted()
    if (connectionDigest(target) !== binding) return denied
    return { ok: true, result }
  } catch {
    if (signal.aborted) return { ok: false, message: 'サービスの呼び出しを中断しました。' }
    if (connectionDigest(target) !== binding) return denied
    if (operation === 'immersiveReader')
      return {
        ok: false,
        message: 'Immersive Reader 専用の Entra ID とサブドメインの設定を確認してください。',
      }
    if (status && status >= 400)
      return {
        ok: false,
        message: 'Azure が HTTP ' + status + ' を返しました。接続設定、権限、入力を確認してください。',
      }
    return { ok: false, message: '結果を取得できませんでした。入力形式と接続設定を確認してください。' }
  } finally {
    // An accepted operation can incur charges even if a later poll fails.
    if (accepted) await captureUsage(target, undefined)
  }
}

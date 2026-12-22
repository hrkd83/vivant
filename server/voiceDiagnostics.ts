import { Conflict } from './conflict.ts'
import { ModelError, piiRejection } from './model.ts'

export type VoiceAdviceTiming = { startedAt: number; turn?: unknown }
export type AdviceIssue = 'request' | 'model' | 'connection' | 'runtime' | 'response'

const routingFailures = new Map(
  ['json', 'fields', 'plan', 'action', 'length', 'content'].map(
    (code) => ['ハヤトの通話判断を確認できませんでした。 [' + code + ']', 'routing-' + code] as const,
  ),
)

// Only fixed categories and validated numbers can reach the log. A provider
// exception can contain conversation excerpts even in its name or issue.
function category(error: unknown) {
  if (error instanceof Error && error.name === 'AbortError') return
  if (error === undefined) return 'unavailable'
  if (error instanceof ModelError) {
    if (error.issue === piiRejection) return 'model-http-422'
    const http = /^モデルの接続先が HTTP ([45]\d{2}) を返しました。$/.exec(error.issue)
    if (http) return 'model-http-' + http[1]
    if (error.issue === 'モデルの応答が時間切れになりました。') return 'model-timeout'
    if (error.issue === 'モデルとの通信を完了できませんでした。') return 'model-transport'
    if (error.issue === 'モデル応答の形式または長さを確認してください。') return 'model-response'
    return 'model'
  }
  if (error instanceof Conflict) return 'conflict'
  if (error instanceof SyntaxError) return 'invalid-json'
  if (error instanceof Error) {
    // The gateway uses private error types. Match only its complete fixed messages.
    switch (error.message) {
      case 'ハヤトの接続を確認してください。':
        return 'gateway-prepare'
      case '保存したキーを確認できません。':
      case '接続用の資格情報を確認できません。':
      case '指定したAPIキーをサーバーで確認できません。':
      case 'Foundry の認証に失敗しました。Azure CLI のログイン先と権限を確認してください。':
      case 'Microsoft Entra ID の認証に失敗しました。サーバーのIDとアクセス権を確認してください。':
        return 'gateway-auth'
      case 'ハヤトと専門検討の承認済み接続が必要です。':
      case '通話を利用できません。':
      case 'この通話にはハヤトの判断を利用できません。':
      case '接続の利用許可と認証設定を確認してください。':
      case '利用できる AI 接続先がありません。':
        return 'gateway-access'
      case 'モデルへの依頼内容と長さを確認してください。':
      case '推論の強度と出力上限を確認してください。':
        return 'gateway-request'
      case '通話の判断を確認してください。':
        return 'gateway-turn'
      case 'ハヤトの通話判断を確認できませんでした。':
        return 'routing-response'
      case 'ハヤトの実行環境を確認してください。':
        return 'sdk'
      case '本部の配備先またはセッションを確認してください。':
        return 'hosted-sdk'
    }
    return routingFailures.get(error.message) ?? 'unknown'
  }
  return 'unknown'
}

export function logVoiceAdviceFailure(
  { startedAt, turn }: VoiceAdviceTiming,
  error?: unknown,
): AdviceIssue | undefined {
  const reason = category(error)
  if (!reason) return
  console.error('通話相談エラー', {
    category: reason,
    turn: typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0 ? turn : null,
    elapsedMs: Math.round(performance.now() - startedAt),
  })
  return issueForCategory(reason)
}

export function voiceAdviceIssue(error: unknown): AdviceIssue | undefined {
  const reason = category(error)
  return reason ? issueForCategory(reason) : undefined
}

// Never send the log category, upstream status or diagnostic text to the call.
function issueForCategory(reason: string): AdviceIssue | undefined {
  if (reason.startsWith('routing-')) return 'response'
  switch (reason) {
    case 'model-response':
      return 'response'
    case 'model-transport':
    case 'model-timeout':
    case 'gateway-prepare':
    case 'gateway-auth':
    case 'gateway-access':
      return 'connection'
    case 'sdk':
    case 'hosted-sdk':
    case 'gateway-turn':
    case 'conflict':
    case 'unavailable':
      return 'runtime'
    case 'model-http-422':
      return 'request'
    case 'gateway-request':
    case 'model':
      return 'model'
    default:
      if (reason.startsWith('model-http-')) return 'model'
  }
}

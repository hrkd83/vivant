// Product mandate. A tenant can define its own principles, never this purpose.
export const vivantPurpose =
  '人の仕事をAIに引き継ぎ、求められる成果と品質を再現する。そこから部門の枠を越え、依頼から価値が届くまでの業務と組織を、AIを前提に再設計して最適化し続ける。'

// The board has separate seats, outside the set of advisors Hayato can invite.
export const boardNames = Object.freeze({
  CEO: 'AIアキラ',
  CAIO: 'AIユイ',
  CTO: 'AIレン',
  CFO: 'AIカナメ',
  CRO: 'AIシン',
})
export type BoardRole = keyof typeof boardNames

export function isBoardRole(value: unknown): value is BoardRole {
  return typeof value === 'string' && Object.hasOwn(boardNames, value)
}

// A business employee can share a name or role with a permanent member.
// Only platform appointments belong to headquarters or the board.
export type EmployeeGroup = 'employees' | 'headquarters' | 'board'
export function employeeGroup(employee: { scope: string; role: string }): EmployeeGroup {
  if (employee.scope !== 'platform') return 'employees'
  return isBoardRole(employee.role) ? 'board' : 'headquarters'
}

// Shared verification posts have their own permanent employee IDs.
// They are neither voting seats nor ad hoc advisors on the liaison route.
export const qualityPosts = Object.freeze({
  ファクトチェッカー: 'AIシオリ',
  独立レビュー担当: 'AIリツ',
})
export type QualityRole = keyof typeof qualityPosts

export const qualityMandates: Readonly<Record<QualityRole, string>> = Object.freeze({
  ファクトチェッカー: '業務で利用が認められた取得済み資料から根拠を探し、成果物の記述と照合します。',
  独立レビュー担当:
    '作成者から独立して、事実・要件・権限と、法務・信用・コンプライアンス上の懸念を確認します。',
})

// Only a documented, explicit exemption can omit the research post.
export function requiresFactCheck(plan?: { required: boolean; reason: string }) {
  return (
    plan?.required !== false ||
    typeof plan.reason !== 'string' ||
    !plan.reason.trim() ||
    /[\u0000\p{Cs}]/u.test(plan.reason)
  )
}

export function isQualityRole(value: unknown): value is QualityRole {
  return typeof value === 'string' && Object.hasOwn(qualityPosts, value)
}

// These posts use independent employee bindings on the same MAF protocol.
// Their deployment roles are distinct from user-supplied job titles.
export const hostedPosts = Object.freeze({
  業務デザイナー: 'AIアヤ',
  組織デザイナー: 'AIツカサ',
  接続設計担当: 'AIツナグ',
  分析担当: 'AIレイ',
  ...qualityPosts,
  ...boardNames,
})
export type HostedPost = keyof typeof hostedPosts

export const headquartersNames: Readonly<Record<string, string>> = Object.freeze({
  AIハヤト: 'AIハヤト',
  ...hostedPosts,
})

export function headquartersName(role: string): string {
  return Object.hasOwn(headquartersNames, role) ? headquartersNames[role] : role
}

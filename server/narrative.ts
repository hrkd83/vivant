import type { CompanyNarrative, NarrativeFields } from './schema.ts'

export const narrativeRules = {
  mission: { title: 'ミッション', limit: 600 },
  vision: { title: 'ビジョン', limit: 600 },
  values: { title: 'バリュー', limit: 1000 },
  story: { title: '背景', limit: 1800 },
  priorities: { title: '判断の優先順位', limit: 1000 },
  boundaries: { title: 'AIの権限外', limit: 1000 },
} as const

export const narrativeKeys = Object.keys(narrativeRules) as (keyof NarrativeFields)[]

function clean(key: keyof NarrativeFields, value: unknown, preview: boolean) {
  const { title, limit } = narrativeRules[key]
  if (typeof value !== 'string') throw Error(title + 'の形式を確認してください。')
  const text = value.replace(/\r\n?/g, '\n').trim().normalize('NFC')
  if (text.length > limit) throw Error(title + 'は' + limit + '文字以内で入力してください。')
  if (!text && (key === 'story' || preview)) return ''
  if (!text.replace(/[\s\p{Cf}]/gu, '')) throw Error(title + 'を入力してください。')
  if (/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(text.replace(/[\n\t]/g, '')))
    throw Error(title + 'に使用できない制御文字があります。')
  return text
}

// Both the preview and the server use the same six inputs. Never trust a
// client-supplied principle, publication time, role or approval instruction.
export function makeNarrative(fields: NarrativeFields, version: number, preview = false): CompanyNarrative {
  if (!Number.isSafeInteger(version) || version < 1) throw Error('ナラティブの版を確認してください。')
  if (
    !fields ||
    typeof fields !== 'object' ||
    Array.isArray(fields) ||
    Object.keys(fields).length !== narrativeKeys.length ||
    !narrativeKeys.every((key) => Object.hasOwn(fields, key))
  )
    throw Error('ナラティブの入力項目を確認してください。')
  const input = {} as NarrativeFields
  for (const key of narrativeKeys) input[key] = clean(key, fields[key], preview)

  // These references are company data for deliberation only. No text in
  // the narrative can authorize a tool, a new connection, or a vote.
  const { mission, vision, values, priorities, boundaries } = input
  const principles = {
    CEO: mission
      ? `「${mission}」と会社の行動指針に照らし、業務移管時にAI組織が再現すべき成果と品質を明らかにする。移管後は、最終的な受け手への価値を高めるため、中間工程の必要性や部門の壁を問い直す。`
      : narrativeRules.mission.title + 'が未確定です。入力後に行動指針を確認してください。',
    CAIO: values
      ? `「${values}」をAI社員の役割と評価に反映する。件数に加え、品質、負荷の偏り、手戻りを調べ、配置と推論資源の配分を見直す。`
      : narrativeRules.values.title + 'が未確定です。入力後に行動指針を確認してください。',
    CTO: vision
      ? `「${vision}」に近づくために残すべき技術や知識を定める。既存の接続先や成果物を再利用できるか、出典を追えるかを確かめる。`
      : narrativeRules.vision.title + 'が未確定です。入力後に行動指針を確認してください。',
    CFO: priorities
      ? `「${priorities}」を判断の順序とし、移管効果を推論・保守・再作業の費用と比較する。根拠が足りなければ、効果を測る方法を求める。`
      : narrativeRules.priorities.title + 'が未確定です。入力後に行動指針を確認してください。',
    CRO: boundaries
      ? `「${boundaries}」をAIへの委任に関する制約として扱う。工程ごとに権限を確認し、範囲が不明な案や範囲を越える案は保留して承認を求める。`
      : narrativeRules.boundaries.title + 'が未確定です。入力後に行動指針を確認してください。',
  }
  return { ...input, version, at: new Date().toISOString(), principles }
}

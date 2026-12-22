import { ModelError } from './model.ts'

// APIM can mask prose, but it rejects a detected entity in an immutable
// string enum. Keep the choices strict and the explanation in normal text.
const labels = {
  role: {
    CEO: '経営全般',
    CAIO: 'AI人材・組織',
    CTO: '技術・基盤',
    CFO: '資本・計算資源',
    CRO: 'リスク・信頼',
  },
  remedy: {
    none: '対応不要',
    redesign: '再設計',
    input: '入力資料の補完',
    measurement: '測定・検収実績の補完',
    human: '人の判断',
  },
}

export function boardChoices(system: string, schema: Record<string, unknown>) {
  const props = schema.properties as Record<string, { type?: string; enum?: unknown }> | undefined
  if (!props) return
  const field = props.role && props.action ? 'role' : 'remedy'
  const property = props[field]
  const values = property?.enum
  const names: Record<string, string> = labels[field]
  if (
    property?.type !== 'string' ||
    !Array.isArray(values) ||
    !values.length ||
    !values.every((v) => typeof v === 'string' && Object.hasOwn(names, v))
  )
    return
  const choices = values.map((_, i) => i + 1)
  const numbered = {
    ...schema,
    properties: { ...props, [field]: { type: 'integer', enum: choices } },
  }
  // Several board prompts also show a copy of the schema. Keep the two in sync.
  const instructions = [
    system.replace(JSON.stringify(schema), () => JSON.stringify(numbered)),
    field + ' は次の選択肢から整数の番号で回答してください。',
    values.map((value, i) => choices[i] + ' = ' + value + '（' + names[value] + '）').join('、'),
  ].join('\n')
  return {
    schema: numbered,
    instructions,
    decode(text: string) {
      const invalid = () => new ModelError('審議の選択肢を確認できません。')
      let reply
      try {
        reply = JSON.parse(text)
      } catch {
        throw invalid()
      }
      const choice = reply?.[field]
      if (!choices.includes(choice)) throw invalid()
      reply[field] = values[choice - 1]
      return JSON.stringify(reply)
    },
  }
}

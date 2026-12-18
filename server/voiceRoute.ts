import { limits } from './limits.ts'
import {
  decisionSchema,
  exactFields,
  judgmentInput,
  ordinaryReply,
  selectionQuestions,
  specialties,
  validDecision,
  type Context,
  type Decision,
} from './advisorRoute.ts'
import { advisorModels, organizationAccess, type AdvisorModel } from './ai-config.ts'
import { consultHayato } from './gateway.ts'
import { hayatoInstructions, modelGuide } from './hayato.ts'
import { memoryRules } from './memory.ts'

export type VoiceChoice = { action: 'reply' | 'consult' | 'wait'; answer: string; plan: Decision }

// Only escalations pay the token cost of describing a team and lead.
function voiceSchema(available: AdvisorModel[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'answer', 'plan'],
    properties: {
      action: { type: 'string', enum: available.length ? ['reply', 'consult', 'wait'] : ['reply', 'wait'] },
      answer: { type: 'string' },
      plan: available.length ? { anyOf: [{ type: 'null' }, decisionSchema(available)] } : { type: 'null' },
    },
  }
}

function readChoice(raw: string, available: AdvisorModel[]): VoiceChoice {
  const invalid = () => Error('ハヤトの通話判断を確認できませんでした。')
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw invalid()
  }
  if (!exactFields(value, ['action', 'answer', 'plan'])) throw invalid()
  const { action, answer, plan } = value
  if (action === 'consult') {
    if (!available.length || answer !== '' || !validDecision(plan, available) || ordinaryReply(plan))
      throw invalid()
    return { action, answer, plan }
  }
  if (plan !== null || (action !== 'wait' && action !== 'reply') || typeof answer !== 'string')
    throw invalid()
  if (
    action === 'wait'
      ? answer !== ''
      : !answer.trim() || answer.length > 120 || /[\p{Cc}\p{Cs}]/u.test(answer)
  )
    throw invalid()
  return {
    action,
    answer: answer.trim(),
    plan: { lead: { model: 'primary', effort: 'low' }, specialists: [] },
  }
}

// This is Hayato's actual answer call. Only the approved primary receives the
// scoped evidence. The separate text-only classifier retains its narrower input.
export async function planVoiceTurn(
  model: string,
  input: Context,
  signal: AbortSignal,
  judge = consultHayato,
  pendingRoles?: string[],
): Promise<VoiceChoice> {
  signal.throwIfAborted()
  const grant = organizationAccess()
  if (!grant.voice || grant.model !== model) throw Error('この通話にはハヤトの判断を利用できません。')
  const available = advisorModels()
  const instructions = [
    hayatoInstructions,
    modelGuide(),
    memoryRules,
    'あなたは通話中のAIハヤトです。Liveが日常の会話をしながら、あなたが毎回、回答の補足と専門検討の必要性を判断します。今回の「相談」は最新の利用者の字幕です。句読点が省略され、直近の発言と重なることがあります。',
    'wait は発話の途中、相槌、挨拶、聞こえるかの確認、雑談やLiveだけで答えられる一般的な会話で補足が要らない場合です。answer は空文字、plan は null。業務、Vivantの製品仕様、会話の記憶、専門判断に関わる依頼や質問には、短い発言でも必ずあなたが reply か consult で応じます。',
    '日常のやり取りや一般常識の質問は、続きの質問や言い直しも含めてLiveが直接答えます。追加で確認すべき事実がなければ wait を選び、すでに話した答えを繰り返しません。業務や進行中の専門相談の明示的な取り消しには reply で取り下げる旨だけを簡潔に伝え、訂正や新たな依頼を伴う場合は最新の意図を優先して reply か consult で対応します。',
    pendingRoles?.length
      ? '「回答待ちの担当」に前の相談を依頼中です。今回の発言がその依頼を変更しない相槌、感謝、軽い雑談、待つという意思や続行への同意なら wait で元の相談を継続します。過去の発言に依頼があっても繰り返し招集しません。訂正、取消、別の検討依頼なら前の相談を中断して対応します。'
      : '',
    'reply は今すぐ自分で答える場合です。plan は null。answer は自然な話し言葉で結論から一文、長くても80字程度、上限120字。前置き、相槌、改行は不要。情報不足なら一点だけ聞き返し、権限のない操作や検討を済ませたとは言いません。',
    available.length
      ? [
          'consult は専門担当または強い推論が必要な場合です。answer は空文字。plan.lead は最終回答、specialists は必要な担当だけを重複なく0〜3人。本人の指定と相談の難しさに合わせ、各人のモデルと強度を個別に選びます。自分だけで深く考える場合は lead を上げ、specialists は空配列です。',
          '担当名の引用や説明だけで招集しません。全体相談で引き継ぐ仕事の工程と組織の設計は並行して進むため、通常は reply で受け付け、追加検討が必要な場合だけ招集します。',
          '担当 ' + JSON.stringify(specialties),
          'モデルと推論強度 ' + JSON.stringify(selectionQuestions(available)),
        ].join('\n')
      : '専門検討は利用できません。reply または wait だけを選んでください。',
  ].join('\n')
  const { 記憶, 組織情報 } = input
  const context = {
    ...judgmentInput(input, 'voice'),
    回答待ちの担当: pendingRoles,
    相談中の業務: 組織情報?.相談中の業務,
    台帳: 組織情報?.台帳,
    根拠: 組織情報?.根拠,
    引き継ぎメモ: 記憶?.引き継ぎメモ,
    整理中の要件: 記憶?.整理中の要件,
    設計案: 記憶?.設計案,
  }
  const raw = await judge(
    instructions,
    JSON.stringify(context),
    { effort: 'low', maxOutputTokens: limits.outputTokens.voiceRouting, signal },
    voiceSchema(available),
    'hayato_voice_turn',
  )
  signal.throwIfAborted()
  return readChoice(raw, available)
}

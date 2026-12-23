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
import type { VoiceFeedback } from './voiceFeedback.ts'
import { voiceLedgerAnswer } from './voiceLedger.ts'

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

function direct(answer: string): VoiceChoice {
  return {
    action: answer ? 'reply' : 'wait',
    answer,
    plan: { lead: { model: 'primary', effort: 'low' }, specialists: [] },
  }
}

// Four short speech fragments can all belong to a single question. Keep
// the same 2400-character budget for the voice answer across more turns.
function voiceInput(input: Context) {
  const context = judgmentInput(input, 'voice')
  const recent = input.記憶?.直近の発言
  if (!recent?.length) return context
  const history: typeof context.直近の発言 = []
  let remaining = 2400
  for (let i = recent.length - 1; i >= 0 && history.length < 24; i--) {
    const { role, text } = recent[i]
    const excerpt =
      text.length <= 600
        ? text
        : text.slice(0, 300).replace(/[\uD800-\uDBFF]$/, '') +
          '…' +
          text.slice(-299).replace(/^[\uDC00-\uDFFF]/, '')
    if (remaining < excerpt.length) break
    history.unshift({ role, text: excerpt })
    remaining -= excerpt.length
  }
  return { ...context, 直近の発言: history }
}

function readChoice(raw: string, available: AdvisorModel[]): VoiceChoice {
  const invalid = (reason: 'json' | 'fields' | 'plan' | 'action' | 'length' | 'content') =>
    Error('ハヤトの通話判断を確認できませんでした。 [' + reason + ']')
  let value: unknown
  try {
    // Unwrap one complete Markdown fence. Never extract a fragment from prose.
    const wrapped = /^`{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\n[ \t]*`{3}$/i.exec(raw.trim())
    value = JSON.parse(wrapped?.[1] ?? raw)
  } catch {
    throw invalid('json')
  }
  if (!exactFields(value, ['action', 'answer', 'plan'])) throw invalid('fields')
  const { action, answer, plan } = value
  if (action === 'consult') {
    if (!available.length || answer !== '' || !validDecision(plan, available) || ordinaryReply(plan))
      throw invalid('plan')
    return { action, answer, plan }
  }
  if (action !== 'wait' && action !== 'reply') throw invalid('action')
  if (plan !== null) throw invalid('plan')
  if (typeof answer !== 'string') throw invalid('content')
  if (action === 'wait') {
    if (answer !== '') throw invalid('content')
    return direct('')
  }
  // The speaking target is shorter than the transport limit. Reject overflows
  // without truncating a fact or negation.
  // Some deployments still produce a valid JSON reply with the spoken
  // response marker inside its answer. Never read that marker out loud.
  const line = answer
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/^回答[\u003a\uff1a]\s*/u, '')
  if (/[\p{Cc}\p{Cs}]/u.test(line) || !line) throw invalid('content')
  if (line.length > 300) throw invalid('length')
  return direct(line)
}

// This is Hayato's actual answer call. Only the approved primary receives the
// scoped evidence. The separate text-only classifier retains its narrower input.
export async function planVoiceTurn(
  model: string,
  input: Context,
  signal: AbortSignal,
  judge = consultHayato,
  pendingRoles?: string[],
  feedback?: VoiceFeedback,
): Promise<VoiceChoice> {
  signal.throwIfAborted()
  const grant = organizationAccess()
  if (!grant.voice || grant.model !== model) throw Error('この通話にはハヤトの判断を利用できません。')
  if (pendingRoles === undefined) {
    const reason = feedback?.終了理由
    if (
      reason &&
      /^(?:なん[、,\s]*)?(?:なんで|なぜ|どうして|理由は)(?:なの|ですか)?[?？。!！\s]*$/u.test(
        input.相談.trim(),
      )
    )
      return direct(reason)
    const inventory = voiceLedgerAnswer(input)
    if (inventory) return direct(inventory)
  }
  const available = advisorModels()
  const instructions = [
    hayatoInstructions,
    modelGuide(),
    memoryRules,
    '業務名や登録内容を聞かれたときは、個別委託が0件でも明示し、障害や実行状況はそれを聞かれた場合だけ答えます。エラー本文、HTTP番号、内部処理名は読み上げません。',
    '台帳の「審議要確認」は会議の処理でエラーが出ている状態です。必要ならそう言い換えて、業務の存在や真偽の問題と取り違えません。登録業務の一覧では業務名を優先します。',
    '業務の一覧を尋ねられたら台帳の「依頼」の名前を挙げ、標準定例と個別委託を区別します。登録の有無と現在の実行状況は別です。設計上の事実照合は「業務の真偽が未確認」という意味ではありません。省略件数がある場合は例と明示します。',
    feedback
      ? '直前の相談は既に終了しています。相槌や驚き、言いかけだけなら wait にし、古い質問を再解釈して以前の回答を続けたり変更したりしません。明示的な再調査や新しい質問にはその意図で対応します。「直前の通知」は同じ通話で前の相談がどう終わったかを示します。音声側の受付は実際の読み上げを保証しません。失敗の理由を尋ねられたら終了理由の範囲で説明し、前の質問を再実行したり別の台帳情報で補ったりしません。新しい質問はその内容に答えます。'
      : '',
    'あなたは通話中のAIハヤトです。「相談」は最新の音声字幕です。句読点や主語がなくても直近の発言とつないで意味を判断します。直近の発言に同じ質問があっても、回答済みとは限りません。',
    '質問や依頼への基本動作は reply です。会話の記憶、予定、業務の稼働状況、VIVANTの仕様はあなたが回答します。直近の発言や台帳、現行仕様に答えがあれば、そこから答えを取り出し、必ず reply で答えます。事実が確認できなければその旨を答えるか、一点だけ聞き返します。',
    'wait は無言で終了し、後から回答する機会はありません。相槌、挨拶、聞こえるかの確認、まだ質問になっていない言いかけ、雑談やLiveだけで答えられる一般的な会話に限ります。answer は空文字、plan は null。過去の会話や資料に基づく質問は短くても一般的な会話に含めません。',
    '業務や進行中の専門相談の明示的な取り消しには reply で取り下げる旨だけを簡潔に伝え、訂正や新たな依頼を伴う場合は最新の意図を優先して reply か consult で対応します。',
    pendingRoles !== undefined
      ? (pendingRoles.length
          ? '「回答待ちの担当」に前の相談を依頼中です。'
          : '前の相談をあなたが単独で検討中です。明示的な取り消しには reply で応じます。') +
        '今回の発言がその依頼を変更しない相槌、感謝、軽い雑談、待つという意思、続行への同意、または「まだ？」「本当に調べてる？」「時間かかってない？」など進捗の確認や催促だけなら wait で元の相談を継続します。過去の発言に依頼があっても繰り返し招集しません。訂正、取消、別の検討依頼なら前の相談を中断して対応します。'
      : '',
    '回答待ちの担当の項目がない場合、進行中の依頼はありません。進捗だけを聞かれても、過去の待ち案内から調査中とは答えません。',
    'reply は今すぐ自分で答える場合です。plan は null。answer は自然な話し言葉で結論から一文、通常80字程度、列挙も120字以内を目安にします。前置き、相槌、改行は不要。「確認する」「待って」だけの返答はせず、回答か、確認できないことを伝えます。情報不足なら一点だけ聞き返し、権限のない操作や検討を済ませたとは言いません。',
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
    ...voiceInput(input),
    直前の通知: feedback,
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

import { planAdvice, type Channel, type Context, type Decision } from './advisorRoute.ts'
import {
  collectAdvice,
  answerAdvice,
  type Advice,
  type CollectedAdvice,
  type seekAdvice,
} from './advisors.ts'
import type { openLedger } from './ledger.ts'
import type { Session } from './schema.ts'
import { planVoiceTurn, type VoiceChoice } from './voiceRoute.ts'
import type { VoiceFeedback } from './voiceFeedback.ts'
import type { consultHayato } from './gateway.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
type Conversation = {
  db: DB
  model: string
  ref?: { scope: string; epoch: number }
  input: Context
  channel: Channel
  signal: AbortSignal
  planned?: (plan: Decision, action?: VoiceChoice['action']) => Promise<void>
  pendingRoles?: string[]
  feedback?: VoiceFeedback
  direct?: (signal: AbortSignal) => Promise<string>
  decide?: typeof planAdvice
  consult?: typeof seekAdvice
  judge?: typeof consultHayato
}

function withSources(answer: string, input: Context, channel: Channel) {
  const sources = input.組織情報?.検索出典
  if (!answer || !sources?.length) return answer
  if (channel === 'text') return answer + '\n\n検索資料　' + sources.join('、')
  // Preserve room for the provenance when Live's answer is capped at 300.
  const brief = sources.map((source) => {
    const text = source.replace(/^Foundry IQ・/, '')
    return text.startsWith('決裁記録#') ? text : Array.from(text).slice(0, 20).join('')
  })
  const suffix = '　検索資料は' + brief.join('、') + 'です。'
  return answer.slice(0, 300 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
}

// Only this request's allowed callbacks can access model credentials and data.
// The SDK chooses whether to invoke the specialist tool from the routing reply.
// The child cannot select new endpoints, modify the plan or add specialists.
export async function askLiaison({
  db,
  model,
  ref,
  input,
  channel,
  signal,
  planned,
  pendingRoles,
  feedback,
  direct,
  decide,
  consult,
  judge,
}: Conversation): Promise<Advice | undefined> {
  const resolve = db.headquarters
  let plan: Decision | undefined
  let spoken: VoiceChoice | undefined
  let advice: Advice | undefined
  let collected: CollectedAdvice = { notes: [], missing: [], agents: [] }
  const noAdvice = new Error('この通話では専門検討を依頼できません。')
  try {
    const result = await db.hayato.run(
      ref,
      {
        mode: channel,
        question: input.相談,
        history: input.記憶?.直近の発言 ?? [],
        async decide(question, history, operation) {
          if (input.記憶) input.記憶.直近の発言 = history
          input.相談 = question
          if (input.組織情報 && channel === 'voice' && !decide) {
            spoken = await planVoiceTurn(model, input, operation, judge, pendingRoles, feedback)
            plan = spoken.plan
          } else if (input.組織情報) plan = await (decide ?? planAdvice)(model, input, channel, operation)
          operation.throwIfAborted()
          if (plan) await planned?.(plan, spoken?.action)
          else if (!direct) throw noAdvice
          return plan?.specialists.map((s) => s.role) ?? []
        },
        async consult(operation) {
          if (!plan?.specialists.length) throw noAdvice
          collected = await collectAdvice(plan, input, channel, operation, undefined, resolve)
          return { notes: collected.notes, missing: collected.missing }
        },
        async answer(operation) {
          // Keep an explicit wait inside the SDK turn. No second model call,
          // and no silent-turn marker is ever forwarded to the audio model.
          if (spoken?.action === 'wait') return JSON.stringify({ speak: false })
          if (spoken?.action === 'reply') return spoken.answer
          if (plan) {
            advice = consult
              ? await consult(plan, input, channel, operation, undefined, resolve)
              : await answerAdvice(plan, input, channel, operation, collected)
          } else if (direct) advice = { answer: await direct(operation) }
          else throw noAdvice
          return advice.answer
        },
      },
      signal,
    )
    return { ...advice, answer: spoken?.action === 'wait' ? '' : withSources(result.value, input, channel) }
  } catch (e) {
    if (e === noAdvice) return
    throw e
  }
}

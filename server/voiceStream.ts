import type { createLiveAdvice } from './liveAdvice.ts'
import { logVoiceAdviceFailure, type VoiceAdviceTiming } from './voiceDiagnostics.ts'

// A turn can be checked, delegated once, then resolved once. Keep IDs between
// the browser and its server, never in Live prompts or diagnostic logs.
export async function streamVoiceTurn(
  service: Pick<ReturnType<typeof createLiveAdvice>, 'lookup'>,
  token: unknown,
  input: unknown,
  signal: AbortSignal,
  timing: VoiceAdviceTiming,
  write: (line: string) => void,
) {
  if (!input || typeof input !== 'object') return false
  const { turn, requestId } = input as Record<string, unknown>
  if (
    typeof turn !== 'number' ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    typeof requestId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId)
  )
    return false
  let started = false
  const frame = (value: object) => {
    if (!signal.aborted) write(JSON.stringify({ turn, requestId, ...value }))
  }
  try {
    const result = await service.lookup(
      token,
      input,
      signal,
      (progress) => frame({ progress }),
      () => {
        started = true
        frame({ checking: true })
      },
    )
    if (signal.aborted) return true
    if (!result && !started) return false
    frame(result ?? { error: true, issue: logVoiceAdviceFailure(timing) })
  } catch (error) {
    if (!signal.aborted) frame({ error: true, issue: logVoiceAdviceFailure(timing, error) })
  }
  return true
}

import { createHayatoMotion } from './hayatoMotion.ts'

export type Signals = { input: number; output: number; sending: boolean; reply: number }
const clamp = (x: number) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0))
const ease = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t))

// The same performance drives the browser and the offline animation proof.
// Angles are degrees. Both portraits share the falcon's 1254-unit motion scale.
export function createArtMotion() {
  const motion = createHayatoMotion()
  let time = 0,
    mouth = 0,
    thinking = 0,
    fan = 0,
    crest = 0
  let lastReply: number | undefined
  let answer = -2
  return (seconds: number, activity: Signals) => {
    const dt = Math.min(0.1, clamp(seconds))
    time += dt
    const output = clamp(activity.output)
    const m = motion(dt, activity.input, output)
    // Output peaks arrive about every 120ms. Vary the syllable length between
    // samples and close quickly on silence, independently of the reply glow.
    const voice = Math.sqrt(clamp((output - 0.01) * 8))
    const syllable = 0.55 + 0.45 * Math.sin(26 * time + Math.sin(7 * time))
    mouth += (voice * syllable - mouth) * -Math.expm1(-dt / 0.035)
    if (lastReply !== undefined && lastReply !== activity.reply) answer = time
    lastReply = activity.reply
    const age = time - answer
    const nod = ease(age / 0.19) - ease((age - 0.22) / 0.4)
    const light = ease(age / 0.15) - ease((age - 0.22) / 0.83)
    thinking += (Number(activity.sending) - thinking) * -Math.expm1(-dt / 0.17)
    const glow = Math.max(m.glow, light)
    // The plates have separate pivots and settle at different rates.
    crest += (m.crest * 0.4 + 1.75 * glow + 0.32 * Math.sin(time * 2.1) - crest) * -Math.expm1(-dt / 0.09)
    fan += (crest * 1.3 + 0.5 * nod - fan) * -Math.expm1(-dt / 0.14)
    const pitch = m.pitch + 4.8 * nod + 2.1 * thinking
    return {
      time,
      x: m.yaw * 2.1 - pitch * 0.8,
      y: pitch * 4.8 - 1.5 * glow,
      roll: 0.64 * m.roll - 0.36 * pitch,
      lift: -11 * m.body,
      blink: m.blink,
      mouth: mouth < 0.005 ? 0 : mouth,
      listen: m.listening,
      speaking: m.speaking,
      eyeX: m.gazeX * 15 + 0.77 * m.yaw + 6 * thinking,
      eyeY: m.gazeY * 10 - 0.57 * pitch + 6 * thinking,
      glow,
      crest,
      fan,
      thinking,
    }
  }
}

export type ArtPose = ReturnType<ReturnType<typeof createArtMotion>>

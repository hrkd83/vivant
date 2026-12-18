import { createHayatoMotion } from './hayatoMotion.ts'

export type Signals = { input: number; output: number; sending: boolean; reply: number }
const clamp = (x: number) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0))
const ease = (t: number) => clamp(t) ** 2 * (3 - 2 * clamp(t))

// The same performance drives the browser and the offline animation proof.
// Angles are degrees, offsets are measured in the 1254px drawing.
export function createArtMotion() {
  const motion = createHayatoMotion()
  let time = 0,
    thinking = 0,
    fan = 0,
    crest = 0
  let lastReply: number | undefined
  let answer = -2
  return (seconds: number, activity: Signals) => {
    const dt = Math.min(0.1, clamp(seconds))
    time += dt
    const m = motion(dt, activity.input, activity.output)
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

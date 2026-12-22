const unit = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0)

function ease(x: number) {
  const u = unit(x)
  return u * u * (3 - 2 * u)
}

/** One clock per portrait. Angles are offsets in degrees, right and down positive. */
export function createHayatoMotion() {
  let t = 0
  let dt = 0
  // Reproducible variation in how long the bird holds a pose. No frame-by-frame noise.
  let seed = 71
  function variation() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }

  function damper() {
    let value = 0
    return (target: number, seconds: number) => (value += (target - value) * -Math.expm1(-dt / seconds))
  }

  // Hold through short gaps between syllables and stats samples. Only the light
  // follows loudness. Head gestures belong to phrases, not individual syllables.
  function activity() {
    const smooth = damper()
    let until = 0
    return (level: number) => {
      if (unit(level) > 0.012) until = t + 0.32
      return t < until ? smooth(1, 0.18) : smooth(0, 0.34)
    }
  }
  const mic = activity()
  const voice = activity()
  const light = damper()
  const turn = damper()
  const tilt = damper()
  const incline = damper()
  const feathers = damper()

  let blinkAt = 2.2
  let lookAt = -1
  let nextLook = 1.4
  let hold = 0
  let x = 0
  let y = 0
  let side = -1
  let nodAt = -1
  let nextNod = 0.75
  let depth = 0

  return (seconds: number, input: number, output: number) => {
    dt = Math.min(unit(seconds), 0.1) // Don't catch up in one frame after a hidden tab.
    t += dt
    const speaking = voice(output)
    const listening = mic(input) * (1 - 0.65 * speaking)
    const volume = unit((unit(output) - 0.006) * 10)
    const glow = light(volume, volume > 0 ? 0.06 : 0.19)

    const eyeTime = t - blinkAt
    const blink = ease(eyeTime / 0.075) - ease((eyeTime - 0.125) / 0.13)
    if (eyeTime >= 0.255) blinkAt += 0.255 + 2.9 + 4 * variation()

    // A short eye movement leads a more deliberate head turn. Keep glances
    // close to the caller when listening, with a longer sideways head tilt.
    if (t >= nextLook) {
      lookAt = nextLook
      side *= -1
      x = side * (0.55 + 0.45 * variation())
      y = variation() * 2 - 1
      hold = 0.55 + 0.68 * variation()
      nextLook += hold + 1.9 + 2.6 * variation()
    }
    const age = t - lookAt
    const look = ease(age / 0.075) - ease((age - hold) / 0.105)
    const lean = side * (2 * ease(age / 0.24) - 1)
    const attention = 1 - 0.68 * Math.max(listening, speaking)
    const glance = look * attention

    if (t >= nextNod && Math.max(speaking, listening) > 0.85) {
      nodAt = t
      depth = (speaking > listening ? 3.8 : 6.4) * (0.85 + 0.22 * variation())
      nextNod = t + 2.35 + 3.5 * variation()
    }
    const phase = t - nodAt
    const nod = depth * (ease(phase / 0.19) - ease((phase - 0.21) / 0.32))
    const breath = Math.sin(1.55 * t + 0.45 * Math.sin(0.84 * t))
    const yaw = turn(7 * listening + 4 * speaking + 5.6 * x * glance + 0.65 * breath, 0.16)
    const pitch = incline(2 * y * glance + nod - 1.4 * listening - 2.2 * speaking + 0.6 * breath, 0.085)
    const roll = tilt(lean * (5.8 * listening + 1.8 * speaking) + 2.8 * x * glance, 0.27)
    const crest = feathers(3.5 * listening + 2 * speaking + 0.52 * pitch + 0.5 * breath, 0.17)
    return {
      yaw,
      pitch,
      roll,
      crest,
      body: 0.38 * breath + 0.1 * listening + 0.19 * speaking,
      gazeX: 0.65 * x * glance,
      gazeY: 0.54 * y * glance,
      blink,
      glow,
      listening,
      speaking,
    }
  }
}

// Coordinates are per mille of the framed portrait. The same trajectories work
// in the small situation-room card, the large call view and after a resize.
export const entranceSeconds = 1.3
export const revealSeconds = 0.635
const colors = ['#378fff', '#60dafa', '#dcf5ff', '#40faff', '#ffcf76']
const clamp = (n: number) => Math.max(0, Math.min(1, n))
function ease(n: number) {
  const t = clamp(n)
  return t * t * (3 - 2 * t)
}

type Spark = {
  x: number
  y: number
  dx: number
  dy: number
  bend: number
  start: number
  duration: number
  radius: number
  intensity: number
  distance: number
  trail: boolean
}

// Sample the *composited plates*, not the opaque background in the source PNG.
// Keep the light/dark boundaries dense so that even the dot-only phase reads
// as a falcon, including the narrow vanes, optics and gold beak.
export function constellation(rgba: Uint8ClampedArray, side: number) {
  let seed = 1953
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  const groups = colors.map(() => [] as Spark[])
  for (let y = 1; y < side - 1; y++) {
    for (let x = 1; x < side - 1; x++) {
      const i = (y * side + x) * 4
      if (rgba[i + 3] < 140) continue
      const r = rgba[i],
        g = rgba[i + 1],
        b = rgba[i + 2]
      const edge =
        Math.max(
          Math.abs(g - rgba[i - 3]),
          Math.abs(g - rgba[i + 5]),
          Math.abs(g - rgba[i - side * 4 + 1]),
          Math.abs(g - rgba[i + side * 4 + 1]),
        ) > 58 || Math.min(rgba[i - 1], rgba[i + 7], rgba[i + 3 - side * 4], rgba[i + 3 + side * 4]) < 96
      const gold = r > 110 && r > b * 1.26 && g > b
      const cyan = g - r > 64 && g > 125
      if (random() > (edge ? 0.64 : gold || cyan ? 0.54 : 0.08 + g / 1000)) continue
      const px = ((x + random()) * 1000) / side
      const py = ((y + random()) * 1000) / side
      const distance = Math.hypot(px - 456, py - 430)
      const sideAngle = Math.atan2(py - 470, px - 480)
      const angle = sideAngle - 0.76 + (random() - 0.5) * 1.65
      const spread = Math.sqrt(random()) * 780
      const dx = 500 + Math.cos(angle) * spread - px
      const dy = 500 + Math.sin(angle) * spread - py
      const color = gold ? 4 : cyan ? 3 : g > 178 && random() > 0.35 ? 2 : edge || random() > 0.53 ? 1 : 0
      const start = random() * 0.21 + distance * 0.0001
      const arrival = 0.44 + distance * 0.00036 + random() * 0.24 + (random() > 0.95 ? 0.16 : 0)
      const depth = random()
      groups[color].push({
        x: px,
        y: py,
        dx,
        dy,
        distance,
        start,
        duration: arrival - start,
        bend: 0.13 + random() * 0.29,
        radius: 1 + depth * 1.6 + (cyan || gold ? 0.6 : 0),
        intensity: Math.min(1, 0.12 + (edge ? 0.27 : 0) + g / 365 + (cyan ? 0.3 : 0)),
        trail: depth > 0.89,
      })
    }
  }
  return groups
}

// Soft point sprites give the sparks a bright core without per-particle shadows.
function point(color: string) {
  const image = document.createElement('canvas')
  image.width = image.height = 32
  const c = image.getContext('2d')!
  const light = c.createRadialGradient(16, 16, 0, 16, 16, 16)
  light.addColorStop(0, 'white')
  light.addColorStop(0.16, color)
  light.addColorStop(0.26, color + 'ce')
  light.addColorStop(0.42, color + '36')
  light.addColorStop(1, color + '00')
  c.fillStyle = light
  c.fillRect(0, 0, 32, 32)
  return image
}

type Brush = CanvasRenderingContext2D

// Reveal the actual animated portrait from the near eye outwards. The bright
// wave front is clipped to the metal and never lights up the panel behind it.
function reveal(c: Brush, radius: number) {
  if (radius <= 0) {
    c.resetTransform()
    c.clearRect(0, 0, c.canvas.width, c.canvas.height)
    return
  }
  if (radius >= 955) return
  const field = () => c.createRadialGradient(456, 430, Math.max(0, radius - 168), 456, 430, radius)
  c.globalCompositeOperation = 'source-atop'
  const blue = field()
  blue.addColorStop(0, '#49dfff00')
  blue.addColorStop(0.6, '#6aeaffb0')
  blue.addColorStop(1, '#0b96f9ee')
  c.fillStyle = blue
  c.fillRect(0, 0, 1000, 1000)
  c.globalCompositeOperation = 'destination-in'
  const mask = field()
  mask.addColorStop(0, '#fff')
  mask.addColorStop(1, '#fff0')
  c.fillStyle = mask
  c.fillRect(0, 0, 1000, 1000)
}

export function createEntrance(c: Brush) {
  const sample = document.createElement('canvas')
  const side = 184
  sample.width = sample.height = side
  const brush = sample.getContext('2d', { willReadFrequently: true })!
  const { width, height } = c.canvas
  brush.drawImage(c.canvas, (width - height) / 2, 0, height, height, 0, 0, side, side)
  const groups = constellation(brush.getImageData(0, 0, side, side).data, side)
  const lights = colors.map(point)

  return (time: number) => {
    c.save()
    const k = c.canvas.height / 1000
    const left = (c.canvas.width - c.canvas.height) / 2
    const half = c.canvas.width / (2 * k)
    c.setTransform(k, 0, 0, k, left, 0)
    const radius = clamp((time - revealSeconds) / 0.505) * 960
    reveal(c, radius)
    c.setTransform(k, 0, 0, k, left, 0)
    c.globalCompositeOperation = 'lighter'
    for (const [index, particles] of groups.entries()) {
      c.beginPath()
      for (const p of particles) {
        const u = (time - p.start) / p.duration
        const t = ease(u)
        const remaining = 1 - t
        const arc = 4 * t * remaining * p.bend
        const x = p.x + p.dx * remaining - p.dy * arc
        const y = p.y + p.dy * remaining + p.dx * arc
        const fade = 1 - ease((radius - p.distance - 16) / 178)
        const border = Math.min(half - Math.abs(x - 500), y, 1000 - y)
        if (fade <= 0 || border < 0) continue
        const energy = ease((time - p.start + 0.15) / 0.31)
        const land = 1 - ease(Math.abs(u - 1) / 0.21)
        const alpha = (0.17 + 0.83 * energy) * (0.7 + 0.3 * Math.sin(0.04 * p.x + time * 9))
        c.globalAlpha = clamp(
          (alpha * remaining * ease(border / 125) + p.intensity * t + land * 0.22) * fade,
        )
        const r = (p.radius + land * 0.68) * 4
        c.drawImage(lights[index], x - r, y - r, 2 * r, 2 * r)
        if (p.trail && u > 0 && u < 1 && border > 60) {
          const prev = ease(u - 0.055)
          const curve = 4 * prev * (1 - prev) * p.bend
          c.moveTo(x, y)
          c.lineTo(p.x + p.dx * (1 - prev) - p.dy * curve, p.y + p.dy * (1 - prev) + p.dx * curve)
        }
      }
      c.globalAlpha = 0.45
      c.strokeStyle = colors[index]
      c.lineWidth = 1.4
      c.stroke()
    }
    const glow = ease((time - 0.72) / 0.22) * (1 - ease((time - 0.94) / 0.36))
    if (glow > 0) {
      c.globalAlpha = glow * 0.56
      c.drawImage(lights[3], 352, 326, 208, 208)
      c.globalAlpha = glow * 0.45
      c.drawImage(lights[3], 203, 419, 61, 90)
      c.globalAlpha = glow * 0.8
      c.drawImage(lights[2], 456 - glow * 191, 424, 382 * glow, 12)
    }
    c.restore()
  }
}

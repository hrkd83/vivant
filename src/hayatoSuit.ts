import art from './hayato.svg?raw'
import type { ArtPose } from './hayatoArtMotion'

type Brush = CanvasRenderingContext2D
const ink = '#020417'

// Decode the cropped plates once. The gradients, strokes and silhouette come
// from the same local SVG used for the still and conversation thumbnails.
async function plates() {
  const svg = new DOMParser().parseFromString(art, 'image/svg+xml')
  const part = (id: string) => {
    const node = svg.getElementById(id)
    if (!node) throw Error('Missing Hayato layer: ' + id)
    return node
  }
  const path = (id: string) => new Path2D(part(id).getAttribute('d')!)
  const defs = svg.querySelector('defs')!.outerHTML
  async function layer(ids: string, x: number, y: number, w: number, h: number) {
    const body = ids.split(' ').map((id) => part(id).outerHTML).join('')
    const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}"
      width="${w * 2}" height="${h * 2}" fill="${ink}" stroke-linecap="round"
      stroke-linejoin="round">${defs}${body}</svg>`
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source)
    await image.decode()
    const plate = document.createElement('canvas')
    plate.width = w * 2
    plate.height = h * 2
    plate.getContext('2d')!.drawImage(image, 0, 0)
    return (c: Brush) => c.drawImage(plate, x, y, w, h)
  }
  const [legs, body, arms, head, hair, nose, smile] = await Promise.all([
    layer('legs', 540, 550, 220, 140),
    layer('torso', 520, 386, 250, 230),
    layer('arms', 498, 380, 292, 155),
    layer('ears cheeks fringe-shadow', 450, 160, 380, 280),
    layer('hair', 450, 75, 375, 255),
    layer('nose', 610, 325, 55, 45),
    layer('smile', 585, 362, 100, 60),
  ])
  const eyes = ['left', 'right'].map((side) => ({
    brow: path('brow-' + side),
    white: path('sclera-' + side),
    pupil: path('pupil-' + side),
    top: path('lid-' + side),
    bottom: path('lower-lid-' + side),
  }))
  return { legs, body, arms, head, hair, nose, smile, eyes }
}

let cached: ReturnType<typeof plates> | undefined

export async function createSuit(c: Brush) {
  const layers = await (cached ??= plates())
  return (p: ArtPose) => {
    const { width, height } = c.canvas
    const scale = height / 672
    c.resetTransform()
    c.clearRect(0, 0, width, height)
    c.setTransform(scale, 0, 0, scale, (width - height) / 2 - 304 * scale, -49 * scale)
    layers.legs(c)

    // Breathe upwards from the waist, keeping the shoes planted. The clasped
    // hands travel with both sleeves, a little ahead of the chest.
    c.save()
    c.translate(640 + p.x * 0.1, 592)
    c.scale(1 - p.lift * 0.001, 1 - p.lift * 0.003)
    c.translate(-640, -592)
    layers.body(c)
    c.translate(p.x * 0.13, p.lift * 0.42 - 3 * p.thinking - 2 * p.glow)
    layers.arms(c)
    c.restore()

    // Use the collar as the hinge. Features lead the skull in yaw and pitch,
    // and the fringe settles behind the head as it returns from a nod.
    const dx = p.x * 0.36
    const dy = p.y * 0.32
    c.translate(637 + dx, 422 + dy + p.lift * 0.74)
    c.rotate((p.roll * Math.PI) / 180)
    c.translate(-637, -422)
    layers.head(c)
    c.save()
    c.translate(dx * 0.95, dy * 0.67 - 1.6 * p.listen)
    c.fillStyle = ink
    for (const [i, eye] of layers.eyes.entries()) {
      c.save()
      c.translate(0, -p.listen * (i ? 6 : 2) - p.glow * 2 + 2 * p.thinking)
      c.fill(eye.brow)
      c.restore()

      const hinge = i ? 337 : 342
      c.save()
      c.translate(0, hinge)
      c.scale(1, Math.max(0.04, 1 - p.blink))
      c.translate(0, -hinge)
      c.fillStyle = '#d5e8f3'
      c.fill(eye.white)
      c.fillStyle = ink
      c.save()
      c.clip(eye.white)
      c.translate(p.eyeX * 0.56, p.eyeY * 0.45)
      c.fill(eye.pupil)
      c.restore()
      c.fill(eye.top)
      c.fill(eye.bottom)
      c.restore()
      if (p.blink > 0.4) {
        c.save()
        c.globalAlpha = (p.blink - 0.4) / 0.6
        c.fill(eye.bottom)
        c.restore()
      }
    }
    layers.nose(c)

    // Keep the original grin at rest. Syllables change the lower jaw, not the
    // whole face. The lip line retains its weight when the mouth closes.
    const rest = 1 - 0.88 * Math.max(p.listen, p.thinking)
    const open = Math.min(1.08, rest * (1 - p.speaking) + p.mouth * 1.18)
    c.save()
    c.translate(636, 378)
    c.scale(1 - p.speaking * 0.13, Math.max(0.02, open))
    c.translate(-636, -378)
    layers.smile(c)
    c.restore()
    if (open < 0.94) {
      c.strokeStyle = ink
      c.lineCap = 'round'
      c.lineWidth = 4.5 * (1 - open)
      c.beginPath()
      c.moveTo(600 + p.speaking * 5, 377)
      c.bezierCurveTo(613, 381, 618, 377, 632, 378)
      c.bezierCurveTo(646, 379, 659, 382, 671 - p.speaking * 5, 377)
      c.stroke()
    }
    c.restore()

    c.translate(640 + dx * 0.24, 270 + dy * 0.16)
    c.rotate((p.crest - p.fan) * 0.009)
    c.translate(-640, -270)
    layers.hair(c)
  }
}

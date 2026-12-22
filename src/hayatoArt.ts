import { createArtMotion, type ArtPose, type Signals } from './hayatoArtMotion'
import { createEntrance, entranceSeconds, revealSeconds } from './hayatoEntrance'
import { createSuit } from './hayatoSuit'

// All contours trace the original art in its native coordinates. The torso,
// helmet, overlapping vanes and optics keep their own rigid frames. Only
// the shutters occlude the irises. No remeshing or crossfade between poses.
const size = 1254
const rad = Math.PI / 180
type Brush = CanvasRenderingContext2D
const shape = (path: string) => new Path2D(path)
const mantle = shape(`
 M42 1254 L68 1201 L64 1207 Q80 1144 112 1116 Q203 1027 293 996
 L243 867 Q272 830 380 798 L366 705 L882 648 L864 728
 Q941 740 959 767 L905 911 L926 938 Q958 934 975 939
 L1099 1046 Q1122 1067 1133 1101 L1101 1072 Q1205 1158 1255 1255 Z`)
// This inset is normally behind the jaw. A nod reveals the dark neck joint.
const throat = shape(`M366 704 L886 645 L867 728 L841 784 L790 798 L722 808 L651 804
 L584 839 L568 813 L451 896 L426 867 L386 834 L380 797 Z`)
const helm = shape(`
 M185 472 Q199 405 232 349 L235 349 Q260 275 391 181
 L372 218 Q450 139 573 86 L638 133 Q788 111 887 132
 Q841 143 789 181 L727 223 L822 261 L935 274 L965 414
 Q1026 581 934 657 Q910 687 858 691 Q804 771 747 789 L774 739
 L703 749 L710 729 L653 775 L626 799 L580 835
 L607 762 L545 786 L431 847 L322 748 L298 741 L325 779
 Q283 757 248 697 L242 732 Q211 691 218 630 L201 652
 Q203 613 217 584 Q203 532 200 486 Z`)
const crown = shape(`M452 249 Q468 156 580 83 Q710 25 867 19
 Q815 55 777 122 C673 119 558 166 452 249 Z`)
const underwing = shape(`M511 155 L733 55 L775 111 L749 162 L564 191 Z
 M732 198 L866 206 L1052 257 L1051 268 L921 352 L775 292 Z`)
const primary = shape(`M725 231 L739 185 Q760 167 830 164
 C985 158 1100 158 1191 83 Q1141 253 1054 321 Q1010 342 928 348
 L944 310 L1053 265 Q934 241 826 247 Z`)
const rear = shape(`M897 335 C995 321 1104 351 1202 311 Q1166 416 1101 469
 L1012 455 L1101 575 Q1047 581 992 567 Q1023 632 1022 690
 L926 618 L857 594 Z`)
const brow = shape(`M404 586 Q420 453 583 323 C686 275 829 228 1051 266
 Q927 302 844 377 C709 396 550 452 404 586 Z`)
const ear = shape(`M858 360 L897 347 Q964 382 982 488
 C997 583 966 670 892 688 Q829 705 796 626 Q763 504 844 377 Z`)
const ports = shape(
  'M634 1182 Q643 1138 704 1106 L741 1092 Q692 1113 634 1182 M244 1123 L233 1087 L243 1050 Z',
)

// Apertures follow the canthi underneath the metal visor. The far eye is
// foreshortened, so its pupil travels less than the near one.
const optics = [
  {
    mask: shape('M490 590 L504 539 Q570 485 665 450 C668 533 624 600 565 599 Q526 601 490 590 Z'),
    x: 572,
    y: 529,
    width: 190,
    height: 136,
    parallax: 1,
  },
  {
    mask: shape('M238 518 Q284 554 318 589 L326 625 C260 635 244 597 238 518 Z'),
    x: 283,
    y: 574,
    width: 104,
    height: 115,
    parallax: 0.62,
  },
]

function pivot(c: Brush, x: number, y: number, degrees: number) {
  c.translate(x, y)
  c.rotate(rad * degrees)
  c.translate(-x, -y)
}

function eyes(c: Brush, art: HTMLImageElement, pose: ArtPose) {
  for (const { mask, x, y, width: w, height: h, parallax } of optics) {
    c.save()
    c.clip(mask)
    c.fillStyle = '#020f19'
    c.fillRect(x - w, y - h, 2 * w, 2 * h)
    c.save()
    c.translate(pose.eyeX * parallax, pose.eyeY)
    c.clip(mask)
    c.drawImage(art, x - w, y - h, 2 * w, 2 * h, x - w, y - h, 2 * w, 2 * h)
    c.restore()
    if (pose.glow > 0.01) {
      c.globalCompositeOperation = 'screen'
      c.fillStyle = 'rgba(6,186,226,' + pose.glow * 0.13 + ')'
      c.fillRect(x - w, y - h, 2 * w, 2 * h)
      c.globalCompositeOperation = 'source-over'
    }
    // Complementary shell travel. A curved bevel remains when fully shut.
    const b = pose.blink
    if (b > 0.001) {
      const seam = y + h * 0.19
      const above = seam - (1 - b) * h * 0.87
      const below = seam + (1 - b) * h * 0.48
      const metal = c.createLinearGradient(x - w * 0.28, y - h * 0.55, x + w * 0.24, y + h * 0.38)
      metal.addColorStop(0, '#050917')
      metal.addColorStop(0.69, '#24314a')
      metal.addColorStop(1, '#080e1b')
      c.fillStyle = metal
      c.lineWidth = 2.3
      c.strokeStyle = '#65859e'
      for (const [edge, limit] of [
        [above + 1, y - h],
        [below - 1, y + h],
      ]) {
        c.beginPath()
        c.moveTo(x - w, limit)
        c.lineTo(x - w, edge - h * 0.42)
        c.quadraticCurveTo(x, edge + h * 0.57, x + w, edge - h * 0.42)
        c.lineTo(x + w, limit)
        c.fill()
        c.stroke()
      }
    }
    c.restore()
  }
}

function signal(c: Brush, p: ArtPose) {
  c.save()
  c.globalCompositeOperation = 'screen'
  c.lineWidth = 10
  c.strokeStyle = '#5cffff'
  c.shadowBlur = 12
  c.shadowColor = '#00dafc'
  c.globalAlpha = 0.12 + p.glow * 0.8
  c.beginPath()
  c.ellipse(910, 550, 49, 81, 0.035, 0, Math.PI * 2)
  c.stroke()
  // A short highlight runs along the rim while the assistant is thinking.
  if (p.thinking > 0.005) {
    c.globalAlpha = p.thinking * 0.95
    c.strokeStyle = '#dcffff'
    c.lineCap = 'round'
    c.beginPath()
    c.ellipse(910, 550, 49, 81, 0.035, p.time * 4, p.time * 4 + 1.45)
    c.stroke()
  }
  c.restore()
}

// Cut once, including the original metallic highlights on each plate.
// Tight local bounds avoid sampling a full portrait for the small feathers.
function plate(image: HTMLImageElement, mask: Path2D, x: number, y: number, w: number, h: number) {
  const layer = document.createElement('canvas')
  layer.width = w
  layer.height = h
  const c = layer.getContext('2d')
  if (!c) throw Error('Canvas2D')
  c.translate(-x, -y)
  c.clip(mask)
  c.drawImage(image, 0, 0)
  return (target: Brush) => target.drawImage(layer, x, y)
}

export function createPortrait(c: Brush, art: HTMLImageElement) {
  const body = plate(art, mantle, 38, 624, 1216, 630)
  const face = plate(art, helm, 182, 80, 825, 770)
  const top = plate(art, crown, 450, 16, 420, 236)
  const back = plate(art, rear, 855, 308, 351, 386)
  const side = plate(art, primary, 721, 79, 476, 275)
  const front = plate(art, brow, 401, 242, 653, 348)
  const receiver = plate(art, ear, 765, 341, 222, 360)
  const neck = c.createLinearGradient(374, 760, 874, 800)
  neck.addColorStop(0, '#030610')
  neck.addColorStop(0.12, '#111929')
  neck.addColorStop(0.22, '#050912')
  neck.addColorStop(0.68, '#0a0d1b')
  neck.addColorStop(1, '#22293b')
  return (p: ArtPose) => {
    const { width, height } = c.canvas
    const k = height / (size + 68)
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, width, height)
    c.setTransform(k, 0, 0, k, (width - height) / 2 + 34 * k, (38 + p.lift) * k)
    body(c)
    c.fillStyle = neck
    c.fill(throat)
    if (p.glow > 0.01) {
      c.save()
      c.globalCompositeOperation = 'screen'
      c.globalAlpha = p.glow * 0.65
      c.shadowColor = '#00cafe'
      c.shadowBlur = 10
      c.fillStyle = '#62fcff'
      c.fill(ports)
      c.restore()
    }
    c.translate(p.x, p.y)
    pivot(c, 595, 708, p.roll)
    c.fillStyle = '#171c30'
    c.fill(underwing)
    c.save()
    pivot(c, 930, 445, -p.fan)
    back(c)
    c.restore()
    c.save()
    pivot(c, 745, 279, -p.crest)
    side(c)
    c.restore()
    face(c)
    receiver(c)
    front(c)
    if (p.glow > 0.01) {
      c.save()
      c.clip(brow)
      const x = 405 + ((p.time * 0.62) % 1) * 810
      const shine = c.createLinearGradient(x - 182, 355, x, 437)
      shine.addColorStop(0, '#d1faff00')
      shine.addColorStop(0.63, 'rgba(204,246,255,' + p.glow * 0.39 + ')')
      shine.addColorStop(1, '#e1fcff00')
      c.globalCompositeOperation = 'screen'
      c.fillStyle = shine
      c.fillRect(398, 239, 665, 355)
      c.restore()
    }
    c.save()
    pivot(c, 466, 245, -p.crest * 0.7)
    top(c)
    c.restore()
    eyes(c, art, p)
    signal(c, p)
  }
}

export async function startArt(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  signal: AbortSignal,
  read: () => Signals,
  ready: () => void,
  fail: () => void,
  enter = true,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return fail()
  const paint =
    import.meta.env.VITE_HAYATO_STYLE === 'silver' ? createPortrait(ctx, image) : await createSuit(ctx)
  if (signal.aborted) return
  const prepare = () => createEntrance(ctx)
  const move = createArtMotion()
  let intro: ReturnType<typeof createEntrance> | undefined
  let elapsed = 0
  let frame = 0,
    last = 0,
    painted = false
  function draw(now: number) {
    if (signal.aborted || document.hidden) return
    frame = requestAnimationFrame(draw)
    if (now - last < (intro ? 14 : 31) && last) return
    const width = canvas.clientWidth
    const side = Math.min(width, canvas.clientHeight)
    if (!side) return
    const n = Math.min(1100, Math.round(side * 2))
    // Spread the flight paths across the wider card. After the flight, allow
    // object-fit to center the square again and reclaim the unused pixels.
    const w = intro || (!painted && enter) ? Math.min(n * 2, Math.round((width * n) / side)) : n
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== n) canvas.height = n
    try {
      const dt = last ? (now - last) / 1000 : 0
      const pose = move(dt, read())
      if (intro) elapsed += dt
      if (!intro || elapsed >= revealSeconds) paint(pose)
      if (!painted) {
        if (enter) {
          try {
            intro = prepare()
          } catch {
            /* Pixel sampling is optional. */
          }
        }
        canvas.dataset.entrance = intro ? 'forming' : 'complete'
      }
      if (intro) {
        if (elapsed < entranceSeconds) intro(elapsed)
        else {
          intro = undefined
          canvas.dataset.entrance = 'complete'
        }
      }
      last = now
      if (!painted) {
        painted = true
        ready()
      }
    } catch {
      fail()
    }
  }
  function visibility() {
    cancelAnimationFrame(frame)
    last = 0
    if (!document.hidden) frame = requestAnimationFrame(draw)
  }
  document.addEventListener('visibilitychange', visibility, { signal })
  canvas.addEventListener('contextlost', fail, { signal })
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true })
  visibility()
}

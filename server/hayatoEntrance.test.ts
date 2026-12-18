import assert from 'node:assert/strict'
import test from 'node:test'
import { constellation, entranceSeconds, revealSeconds } from '../src/hayatoEntrance.ts'

test('登場の粒子は原画を切り抜いた内側だけに集まり、瞳とくちばしの色を残す', () => {
  const side = 96
  const pixels = new Uint8ClampedArray(side * side * 4)
  assert.equal(constellation(pixels, side).flat().length, 0)
  for (let y = 16; y < 80; y++)
    for (let x = 16; x < 80; x++)
      pixels.set(x < 48 ? [0, 220, 255, 255] : [224, 153, 65, 255], (y * side + x) * 4)
  const groups = constellation(pixels, side)
  assert.deepEqual(groups, constellation(pixels, side))
  const [blue, gold] = groups.slice(-2)
  assert.ok(blue.length > 0 && blue.every((p) => p.x < 500))
  assert.ok(gold.length > 0 && gold.every((p) => p.x >= 500))
  const points = groups.flat()
  const inside = (n: number) => n >= 1000 / 6 && n < 5000 / 6
  assert.ok(points.every((p) => inside(p.x) && inside(p.y)))
  assert.ok(points.some((p) => !inside(p.x + p.dx) || !inside(p.y + p.dy)))
  assert.ok(points.every((p) => p.duration > 0 && p.start + p.duration < entranceSeconds))
  assert.ok(points.some((p) => p.start + p.duration < revealSeconds))
})

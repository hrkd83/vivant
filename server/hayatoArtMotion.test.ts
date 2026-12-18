import test from 'node:test'
import assert from 'node:assert/strict'
import { createArtMotion } from '../src/hayatoArtMotion.ts'

const still = { input: 0, output: 0, sending: false, reply: 0 }
const dt = 1 / 30

test('原画の動きは聞き手の傾きと話し手の光を別々に追い、割り込み後も継続する', () => {
  const move = createArtMotion()
  const user = { ...still, input: 0.08 }
  const listen = Array.from({ length: 48 }, () => move(dt, user))
  assert.ok(listen.every((p) => p.glow === 0))
  assert.ok(listen.some((p) => Math.abs(p.roll) > 2 && p.eyeX > 3))
  assert.ok(listen.some((p) => p.y > 15))
  const overlap = Array.from({ length: 18 }, () => move(dt, { ...user, output: 0.1 }))
  assert.ok(overlap.at(-1)!.glow > 0.9)
  assert.ok(overlap.at(-1)!.crest > listen[18].crest)
  assert.ok(overlap.at(-1)!.fan > listen[18].fan)
  const resume = Array.from({ length: 30 }, () => move(dt, user))
  assert.ok(resume[5].glow < 0.4 && resume[5].glow > 0)
  assert.ok(resume.at(-1)!.glow < 0.01)
  assert.ok(resume.some((p) => p.blink > 0.92))
  assert.ok(resume.at(-1)!.time > 2.6)
})

test('テキストは回答の作成中に目線を落とし、新しい返信で一度だけうなずく', () => {
  const move = createArtMotion()
  const start = { ...still, reply: 6 }
  assert.equal(move(0, start).glow, 0)
  const think = Array.from({ length: 24 }, () => move(dt, { ...start, sending: true })).at(-1)!
  assert.ok(think.thinking > 0.95 && think.eyeY > 3)
  const answer = Array.from({ length: 90 }, () => move(dt, { ...start, reply: 7 }))
  assert.ok(answer[7].y > 20 && answer[7].glow > 0.9)
  assert.ok(answer.slice(33).every((p) => p.glow === 0 && p.thinking < 0.01))
})

test('未接続の待機中は通話を演じず、ゆっくり呼吸しながら視線とまぶたを動かす', () => {
  const move = createArtMotion()
  const idle = Array.from({ length: 270 }, () => move(dt, still))
  assert.ok(idle.every((p) => p.glow === 0 && p.thinking === 0))
  assert.ok(idle.some((p) => p.blink > 0.95))
  assert.ok(idle.some((p) => p.eyeX > 3))
  assert.ok(idle.some((p) => p.lift > 2) && idle.some((p) => p.lift < -2))
})

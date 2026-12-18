import assert from 'node:assert/strict'
import test from 'node:test'
import { createHayatoMotion } from '../src/hayatoMotion.ts'

const dt = 1 / 30

test('聞くときは首を傾げてうなずき、応答時の光は受信音声だけに連動する', () => {
  const listen = createHayatoMotion()
  const speak = createHayatoMotion()
  const human = Array.from({ length: 40 }, () => listen(dt, 0.08, 0))
  const ai = Array.from({ length: 40 }, () => speak(dt, 0, 0.08))
  assert.ok(human.every((p) => p.glow === 0))
  assert.ok(Math.abs(human[22].roll) > Math.abs(ai[22].roll) + 2)
  assert.ok(human[22].yaw > ai[22].yaw)
  assert.ok(human.some((p) => p.pitch > 3))
  assert.ok(ai[22].glow > 0.65)
  for (let i = 0; i < 6; i++) speak(dt, 0, 0)
  const gap = speak(dt, 0, 0)
  assert.ok(gap.glow < 0.3 && gap.yaw > 3, '短い無音で話す姿勢が解除されました')
})

test('待機中の視線・首振り・まばたきは同じ時間軸で再現できる', () => {
  const idle = createHayatoMotion()
  const frames = Array.from({ length: 600 }, () => idle(dt, 0, 0))
  assert.ok(frames.some((p) => p.gazeX > 0.3 && p.yaw < 2))
  assert.ok(frames.some((p) => p.yaw > 2.5))
  assert.ok(frames.some((p) => p.yaw < -2.5))
  const closed = frames.filter((p) => p.blink > 0.95)
  assert.ok(closed.length >= 3 && closed.length < 24)
  const replay = createHayatoMotion()
  for (const frame of frames) assert.deepEqual(replay(dt, 0, 0), frame)
})

test('音声の重なりや欠損、描画の中断でも関節と視線が可動範囲を超えない', () => {
  const step = createHayatoMotion()
  let last = step(0, 0, 0)
  for (let i = 0; i < 3600; i++) {
    const seconds = i % 100 === 0 ? NaN : i % 77 === 0 ? 300 : dt
    const pose = step(seconds, i % 80 < 40 ? 1 : NaN, i % 135 < 60 ? 0.25 : 0)
    for (const key of ['yaw', 'pitch', 'roll', 'crest'] as const) {
      assert.ok(Math.abs(pose[key]) < 11)
      if (seconds === dt) assert.ok(Math.abs(pose[key] - last[key]) < 2)
    }
    for (const value of [pose.body, pose.gazeX, pose.gazeY]) assert.ok(Math.abs(value) <= 1)
    for (const value of [pose.blink, pose.glow]) assert.ok(value >= 0 && value <= 1)
    last = pose
  }
})

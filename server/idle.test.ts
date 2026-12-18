import assert from 'node:assert/strict'
import test from 'node:test'
import { appCredentials } from '../src/appRequest.ts'
import {
  dashboardInterval,
  heartbeat,
  idleAfter,
  memoryInterval,
  watchActivity,
  type Activity,
} from '../src/idle.ts'

test('無操作で定期取得を止め、タブ復帰・入力・ページ復元で再開する', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 })
  const screen = new EventTarget()
  const page = Object.assign(new EventTarget(), { hidden: false })
  for (const [key, value] of [
    ['window', screen],
    ['document', page],
  ] as const) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const states: Activity[] = []
  const close = watchActivity((state) => states.push(state))
  t.mock.timers.tick(idleAfter - 100)
  screen.dispatchEvent(new Event('keydown'))
  t.mock.timers.tick(100)
  assert.deepEqual(states, ['active'])
  t.mock.timers.tick(idleAfter - 100)
  assert.equal(states.at(-1), 'idle')
  screen.dispatchEvent(new Event('pointerdown'))
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  screen.dispatchEvent(new Event('focus'))
  t.mock.timers.tick(idleAfter)
  assert.deepEqual(states, ['active', 'idle', 'active', 'hidden'])
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(idleAfter)
  screen.dispatchEvent(new Event('pageshow'))
  close()
  t.mock.timers.tick(idleAfter)
  screen.dispatchEvent(new Event('focus'))
  assert.deepEqual(states.slice(4), ['active', 'idle', 'active'])
})

test('通話や処理が続く間だけ、非表示でも疎通と処理完了を確認する', () => {
  for (const state of ['hidden', 'idle'] as const) {
    assert.equal(dashboardInterval(state, false, false), 0)
    assert.equal(dashboardInterval(state, true, false), heartbeat)
    assert.equal(dashboardInterval(state, true, true), heartbeat)
  }
  assert.equal(dashboardInterval('active', false, false), 4000)
  assert.equal(dashboardInterval('active', true, true), 750)
  assert.equal(memoryInterval(false, false, false, false, false), 0)
  assert.equal(memoryInterval(false, false, true, false, false), heartbeat)
  assert.equal(memoryInterval(false, false, false, true, false), heartbeat)
  assert.equal(memoryInterval(false, false, true, true, true), 0)
  assert.equal(memoryInterval(true, true, false, false, false), 650)
})

test('AzureのHTTPSでのみ音声・記憶APIに同一オリジンのサインイン情報を渡す', () => {
  const hostname = 'vivant-test-id.japaneast.azurecontainerapps.io'
  assert.equal(appCredentials({ protocol: 'https:', hostname }), 'same-origin')
  assert.equal(appCredentials({ protocol: 'http:', hostname }), 'omit')
  assert.equal(appCredentials({ protocol: 'http:', hostname: '127.0.0.1' }), 'omit')
  assert.equal(appCredentials({ protocol: 'https:', hostname: hostname + '.other.invalid' }), 'omit')
})

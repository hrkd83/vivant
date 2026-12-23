import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import type { CopilotTarget, createCopilotStudio } from './copilotStudio.ts'
import { studioRoute } from './copilotStudioRoute.ts'

const personal: CopilotTarget = { id: 'interactive', mode: 'delegated', name: '本人' }
const service: CopilotTarget = { id: 'scheduled', mode: 's2s', name: '無人' }
const env = { VIVANT_TENANT_ID: randomUUID(), VIVANT_COPILOT_STUDIO_CLIENT_ID: randomUUID() }
const host = 'test.example.org'
const headers = {
  host,
  origin: 'https://' + host,
  'x-vivant': 'local',
  'x-vivant-external': 'confirmed',
  'content-type': 'application/json; charset=utf-8',
}
const body = { id: service.id, mode: service.mode, text: '確認' }
const signal = new AbortController().signal
type Invoke = ReturnType<typeof createCopilotStudio>['invoke']

function azureOrigin(t: TestContext) {
  const before = { VIVANT_RUNTIME: process.env.VIVANT_RUNTIME, VIVANT_HOST: process.env.VIVANT_HOST }
  process.env.VIVANT_RUNTIME = 'azure'
  process.env.VIVANT_HOST = host
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

test('Copilot Studio stays disabled without an explicitly registered target', () => {
  const invoke = async () => assert.fail('must not contact any external service')
  const empty = studioRoute({ list: () => [], invoke }, env)
  assert.equal(empty.enabled, false)
  assert.equal(empty.delegated, false)
  const serviceOnly = studioRoute({ list: () => [service], invoke }, env)
  assert.equal(serviceOnly.enabled, true)
  assert.equal(serviceOnly.delegated, false)
})

test('Copilot Studio GET exposes SPA metadata only when delegated access is configured', async () => {
  const unused = async () => assert.fail('GET must not read or send a body')
  const directory = (items: CopilotTarget[]) =>
    studioRoute({ list: () => items, invoke: unused }, env).handle
  await assert.rejects(directory([])('GET', {}, unused, signal), { status: 403 })
  assert.deepEqual(await directory([service])('GET', headers, unused, signal), { targets: [service] })
  assert.deepEqual(await directory([personal])('GET', headers, unused, signal), {
    targets: [personal],
    tenantId: env.VIVANT_TENANT_ID,
    clientId: env.VIVANT_COPILOT_STUDIO_CLIENT_ID,
  })
})

test('Copilot Studio POST requires a same-origin confirmed JSON request and an explicit execution method', async (t) => {
  azureOrigin(t)
  const calls: Parameters<Invoke>[] = []
  const { handle } = studioRoute(
    {
      list: () => [personal, service],
      invoke: async (...args) => {
        calls.push(args)
        return '回答'
      },
    },
    env,
  )
  const unused = async () => assert.fail('do not read unauthorised requests')
  for (const change of [
    { origin: 'https://foreign.example.org' },
    { host: 'foreign.example.org' },
    { 'x-vivant': undefined },
    { 'x-vivant-external': undefined },
    { 'content-type': 'text/plain' },
  ])
    await assert.rejects(handle('POST', { ...headers, ...change }, unused, signal), { status: 403 })
  await assert.rejects(handle('PUT', headers, unused, signal), { status: 403 })
  for (const input of [
    null,
    {},
    { ...body, mode: undefined },
    { ...body, mode: 'auto' },
    { ...body, connectionUrl: 'ignored' },
    { ...body, userToken: 'unexpected' },
    { ...body, mode: 'delegated' },
    { ...body, mode: 'delegated', userToken: '' },
    { ...body, text: 12 },
  ])
    await assert.rejects(
      handle('POST', headers, async () => input, signal),
      { status: 400 },
    )
  assert.deepEqual(calls, [])
  assert.deepEqual(await handle('POST', headers, async () => body, signal), { answer: '回答' })
  const interactive = { id: personal.id, mode: personal.mode, text: '依頼', userToken: 'mock-access' }
  assert.deepEqual(await handle('POST', headers, async () => interactive, signal), { answer: '回答' })
  assert.deepEqual(calls, [
    [service.id, 's2s', '確認', signal, undefined],
    [personal.id, 'delegated', '依頼', signal, 'mock-access'],
  ])
})

test('Copilot Studio blocks simultaneous sends and releases the route after a failed call', async (t) => {
  azureOrigin(t)
  const { handle } = studioRoute({ list: () => [service], invoke: async () => '完了' }, env)
  let fail!: (error: Error) => void
  const blocked = new Promise((_resolve, reject) => {
    fail = reject
  })
  const first = handle('POST', headers, () => blocked, signal)
  await assert.rejects(
    handle('POST', headers, async () => body, signal),
    { status: 409 },
  )
  fail(new Error('cancelled'))
  await assert.rejects(first, /cancelled/)
  assert.deepEqual(await handle('POST', headers, async () => body, signal), { answer: '完了' })
})

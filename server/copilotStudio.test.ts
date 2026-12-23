import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { generateKeyPair, SignJWT, type JWTPayload } from 'jose'
import { graphResource, powerPlatformResource } from './azure.ts'
import { createCopilotStudio, CopilotStudioError } from './copilotStudio.ts'
import { runCopilotStudioJob } from './copilotStudioJob.ts'
import { invokeStudioSdk, studioTransport, studioTurn } from './copilotStudioSdk.ts'

const keys = await generateKeyPair('RS256')
const tenantId = randomUUID()
const operatorId = randomUUID()
const managedApp = randomUUID()
const spa = randomUUID()
const permission = 'CopilotStudio.Copilots.Invoke'
const connectionUrl =
  'https://example.00.environment.api.powerplatform.com/copilotstudio/dataverse-backed/authenticated/bots/example_test/conversations?api-version=2022-03-01-preview'
const delegated = {
  id: 'help',
  name: '業務サポート',
  objectId: randomUUID(),
  appId: randomUUID(),
  mode: 'delegated',
  harness: 'copilot',
  authentication: 'entra',
  connectionUrl,
}
const unattended = { ...delegated, id: 'job', mode: 's2s', authentication: 'none' }
const identity = {
  '@odata.type': '#microsoft.graph.agentIdentity',
  id: delegated.objectId,
  appId: delegated.appId,
  accountEnabled: true,
  agentIdentityBlueprintId: randomUUID(),
}
const env = {
  VIVANT_RUNTIME: 'azure',
  VIVANT_COPILOT_STUDIO_BLUEPRINT_ID: identity.agentIdentityBlueprintId,
  VIVANT_POWER_PLATFORM_APP_ID: randomUUID(),
  VIVANT_TENANT_ID: tenantId,
  VIVANT_OPERATOR_ID: operatorId,
  AZURE_CLIENT_ID: managedApp,
  VIVANT_COPILOT_STUDIO_CLIENT_ID: spa,
  VIVANT_COPILOT_STUDIO_BINDINGS: JSON.stringify([delegated, unattended]),
}
const signal = new AbortController().signal
const delegatedClaims = { oid: operatorId, azp: spa, scp: 'Other ' + permission }
const appClaims = { oid: randomUUID(), appid: managedApp, roles: [permission], idtyp: 'app' }

async function sign(changes: JWTPayload, pair = keys) {
  return new SignJWT({
    iss: 'https://login.microsoftonline.com/' + tenantId + '/v2.0',
    tid: tenantId,
    aud: powerPlatformResource,
    exp: Math.floor(Date.now() / 1000) + 120,
    ...changes,
  })
    .setProtectedHeader({ alg: 'RS256' })
    .sign(pair.privateKey)
}

type Mock = NonNullable<Parameters<typeof createCopilotStudio>[1]>
function fixture(overrides: Mock = {}) {
  const calls: string[] = []
  const studio = createCopilotStudio(env, {
    keys: async () => keys.publicKey,
    credential: async (resource) => {
      calls.push(resource)
      return resource === graphResource ? 'graph-only' : sign(appClaims)
    },
    request: async (url, options) => {
      assert.equal(
        String(url),
        graphResource +
          '/v1.0/servicePrincipals/' +
          identity.id +
          '/microsoft.graph.agentIdentity?$select=id,appId,agentIdentityBlueprintId,accountEnabled',
      )
      assert.equal(options?.redirect, 'error')
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer graph-only')
      calls.push('graph')
      return Response.json(identity)
    },
    run: async (url, token, text) => {
      assert.equal(url, connectionUrl)
      assert.notEqual(token, 'graph-only')
      calls.push(text)
      return '回答'
    },
    ...overrides,
  })
  return { ...studio, calls }
}

const denied = (error: unknown) => error instanceof CopilotStudioError && error.status === 403

test('Copilot Studio targets expose only selectable data and require explicit, valid bindings', () => {
  assert.deepEqual(createCopilotStudio({}).list(), [])
  for (const key of ['VIVANT_COPILOT_STUDIO_BLUEPRINT_ID', 'VIVANT_POWER_PLATFORM_APP_ID'])
    assert.throws(() => createCopilotStudio({ ...env, [key]: undefined }), CopilotStudioError)
  assert.deepEqual(
    fixture().list(),
    [delegated, unattended].map(({ id, name, mode }) => ({ id, name, mode })),
  )
  const configure = (...targets: unknown[]) =>
    createCopilotStudio({ ...env, VIVANT_COPILOT_STUDIO_BINDINGS: JSON.stringify(targets) })
  for (const target of [
    { ...unattended, harness: 'standard' },
    { ...unattended, authentication: 'entra' },
    { ...delegated, authentication: 'none' },
    { ...delegated, appId: '' },
    { ...delegated, objectId: undefined },
    { ...delegated, mode: 'auto' },
    { ...delegated, extra: 'unknown' },
    { ...delegated, id: 'invalid name' },
    { ...delegated, connectionUrl: connectionUrl.replace('platform.com', 'platform.com.example.org') },
    { ...delegated, connectionUrl: connectionUrl.replace('authenticated', 'anonymous') },
    { ...delegated, connectionUrl: connectionUrl + '&url=example' },
  ])
    assert.throws(() => configure(target), CopilotStudioError)
  assert.throws(() => configure(delegated, delegated), CopilotStudioError)
  assert.throws(() => configure(delegated, { ...unattended, objectId: randomUUID() }), CopilotStudioError)
  assert.throws(() => createCopilotStudio({ ...env, VIVANT_RUNTIME: 'local' }), CopilotStudioError)
  assert.throws(
    () => createCopilotStudio({ ...env, VIVANT_COPILOT_STUDIO_CLIENT_ID: '' }),
    CopilotStudioError,
  )
  assert.equal(configure({ ...delegated, harness: 'standard' }).list().length, 1)
})

test('Delegation binds the signed Power Platform token to this tenant, SPA and signed-in operator', async () => {
  const { invoke, calls } = fixture()
  await assert.rejects(invoke('help', 'delegated', '質問', signal), denied)
  for (const change of [
    { tid: randomUUID() },
    { oid: randomUUID() },
    { aud: graphResource },
    { azp: randomUUID() },
    { iss: 'https://example.org' },
    { scp: permission + '.other' },
    { exp: 1 },
    { idtyp: 'app' },
  ])
    await assert.rejects(
      invoke('help', 'delegated', '質問', signal, await sign({ ...delegatedClaims, ...change })),
      denied,
    )
  const invalid = await sign(delegatedClaims, await generateKeyPair('RS256'))
  await assert.rejects(invoke('help', 'delegated', '質問', signal, invalid), denied)
  assert.deepEqual(calls, [])
  assert.equal(await invoke('help', 'delegated', '質問', signal, await sign(delegatedClaims)), '回答')
  assert.deepEqual(calls, [graphResource, 'graph', '質問'])
})

test('Only the selected S2S caller with the application role can run a scheduled job', async () => {
  const studio = fixture()
  const settings = { ...env, VIVANT_COPILOT_STUDIO_JOB_ID: 'job', VIVANT_COPILOT_STUDIO_JOB_TEXT: '確認' }
  await assert.rejects(
    runCopilotStudioJob({ ...settings, VIVANT_COPILOT_STUDIO_JOB_ID: 'help' }, signal, studio),
    denied,
  )
  await assert.rejects(studio.invoke('job', 's2s', '質問', signal, await sign(delegatedClaims)), denied)
  await assert.rejects(studio.invoke('unknown', 's2s', '質問', signal), denied)
  await assert.rejects(studio.invoke('job', 's2s', ' '.repeat(10), signal), { status: 400 })
  await assert.rejects(studio.invoke('job', 's2s', 'A'.repeat(8001), signal), { status: 400 })
  assert.deepEqual(studio.calls, [])
  for (const change of [
    { appid: randomUUID() },
    { roles: [] },
    { roles: [permission + '.other'] },
    { scp: permission },
    { idtyp: 'user' },
    { aud: graphResource },
  ]) {
    const rejected = fixture({ credential: async () => sign({ ...appClaims, ...change }) })
    await assert.rejects(runCopilotStudioJob(settings, signal, rejected), denied)
    assert.deepEqual(rejected.calls, [])
  }
  assert.equal(await runCopilotStudioJob(settings, signal, studio), undefined)
  assert.deepEqual(studio.calls, [powerPlatformResource, graphResource, 'graph', '確認'])
})

test('A disabled, missing, legacy or different Agent ID stops execution before the SDK', async () => {
  for (const change of [
    { accountEnabled: false },
    { id: randomUUID() },
    { appId: randomUUID() },
    { agentIdentityBlueprintId: randomUUID() },
    { agentIdentityBlueprintId: undefined },
    { '@odata.type': '#microsoft.graph.servicePrincipal' },
    null,
  ]) {
    const { invoke, calls } = fixture({
      request: async () =>
        change ? Response.json({ ...identity, ...change }) : new Response(null, { status: 403 }),
    })
    await assert.rejects(invoke('job', 's2s', '質問', signal), denied)
    assert.deepEqual(calls, [powerPlatformResource, graphResource])
  }
})

test('An uncertain result is sanitized and is never resubmitted or switched to another mode', async () => {
  let attempts = 0
  const { invoke } = fixture({
    run: async () => {
      attempts++
      throw Error('private diagnostics')
    },
  })
  await assert.rejects(
    invoke('job', 's2s', '確認', signal),
    (error: unknown) =>
      error instanceof CopilotStudioError && error.status === 502 && !error.message.includes('private'),
  )
  await assert.rejects(invoke('job', 's2s', '確認', AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(attempts, 1)
})

const turn = { connectionUrl, token: randomUUID(), text: '依頼文' }

test(
  'Microsoft SDK uses only the registered endpoint and a fresh conversation for the question',
  { timeout: 30000 },
  async (t) => {
    const urls: string[] = []
    const payloads: unknown[] = []
    const transport = studioTransport(
      turn,
      async (url, init) => {
        urls.push(String(url))
        assert.equal(init?.redirect, 'error')
        payloads.push(JSON.parse(String(init?.body)))
        const activities =
          urls.length === 1
            ? []
            : [
                { type: 'typing', text: '途中' },
                { type: 'message', text: '回答1' },
                { type: 'message', text: '回答2' },
              ]
        const stream = activities
          .map((item) => 'event: activity\ndata: ' + JSON.stringify(item) + '\n\n')
          .join('')
        return new Response(stream + 'event: end\ndata: {}\n\n', {
          headers: { 'content-type': 'text/event-stream', 'x-ms-conversationid': 'test-1' },
        })
      },
      () => {},
    )
    t.mock.method(globalThis, 'fetch', transport.send)
    assert.equal(await studioTurn(turn, transport.allowQuestion), '回答1\n\n回答2')
    assert.deepEqual(urls, [
      connectionUrl,
      connectionUrl.replace('conversations?', 'conversations/test-1?'),
    ])
    assert.ok(JSON.stringify(payloads[1]).includes(turn.text))
    assert.ok(!JSON.stringify(payloads[0]).includes(turn.text))
  },
)

test('The Studio transport blocks unknown destinations and refuses reconnects', async () => {
  let sent = 0
  const request = async () => {
    sent++
    return new Response(null, { status: 403 })
  }
  const post = { method: 'POST', headers: { Authorization: 'Bearer ' + turn.token } }
  const transport = studioTransport(turn, request, () => {})
  await assert.rejects(transport.send('https://example.org', post))
  assert.equal(sent, 0)
  const replay = studioTransport(turn, request, () => {})
  await assert.rejects(replay.send(connectionUrl, post))
  await assert.rejects(replay.send(connectionUrl, post))
  assert.equal(sent, 1)
  await assert.rejects(invokeStudioSdk(connectionUrl, turn.token, turn.text, AbortSignal.abort()), {
    name: 'AbortError',
  })
})

test('A sign-in card cannot be mistaken for a completed answer', { timeout: 30000 }, async (t) => {
  let calls = 0
  const transport = studioTransport(
    turn,
    async () => {
      calls++
      const item = {
        type: 'message',
        text: 'Sign in',
        attachments: [{ contentType: 'application/vnd.microsoft.card.oauth', content: {} }],
      }
      return new Response(
        'event: activity\ndata: ' + JSON.stringify(item) + '\n\nevent: end\ndata: {}\n\n',
        {
          headers: { 'content-type': 'text/event-stream', 'x-ms-conversationid': 'sign-in' },
        },
      )
    },
    () => {},
  )
  t.mock.method(globalThis, 'fetch', transport.send)
  await assert.rejects(studioTurn(turn, transport.allowQuestion))
  assert.equal(calls, 1)
})

test('Cancelling an active SDK thread stops the turn', async () => {
  const stop = new AbortController()
  const stopped = invokeStudioSdk('invalid-url', turn.token, turn.text, stop.signal)
  stop.abort()
  await assert.rejects(stopped, { name: 'AbortError' })
})

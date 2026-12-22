import assert from 'node:assert/strict'
import test from 'node:test'
import { initAIConfig, installLocalFoundry, modelCatalog } from './ai-config.ts'
import { knownConnection } from './connectionTags.ts'
import { currentCatalog, publishCatalog } from './modelRegistry.ts'
import { foundryCatalog } from './legacyCatalog.ts'
import { modelKey } from './foundryCatalog.ts'
import { endpoints } from './gateway.ts'
import { knowledgeFor } from './knowledge.ts'
import { Conflict, openLedger } from './ledger.ts'
import { apply, change, initial, Invalid } from './platform.ts'
import type { Command, Session } from './schema.ts'

const tags = (target: string, tags: string[]): Command => ({ action: 'setConnectionTags', target, tags })

test('分類を組織台帳に保存し、接続ごとの既定値に戻す。実行候補とハヤトの知識は変えない', async (t) => {
  const api = { id: 'files', name: '文書', protocol: 'API', url: 'https://service.invalid/list' }
  t.mock.property(process, 'env', {
    VIVANT_RUNTIME: 'local-container',
    VIVANT_AI_CONFIG: '',
    VIVANT_ENDPOINTS: JSON.stringify([api]),
  })
  t.after(() => initAIConfig())
  const account = { resource: 'tag-test', keyResourceGroup: 'test' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...account, deployment: 'gpt-6-luna' },
      voice: { ...account, deployment: 'gpt-live-1' },
      speech: true,
      decision: { ...account, deployment: 'decision-1-1' },
      organization: { text: 'tag-test/gpt-6-luna', voice: 'tag-test/gpt-live-1' },
      executionModels: ['gpt-6-luna'],
      unavailableModels: ['gpt-6.1-astra'],
    }),
    'not-a-credential-test-local-only',
  )
  const savedCatalog = currentCatalog()
  publishCatalog({ ...foundryCatalog, source: 'test' })
  t.after(() => publishCatalog(savedCatalog))
  const before = modelCatalog()
  const available = endpoints()
  const model = 'model:' + modelKey('GPT-6 Luna')
  assert.equal(model, 'model:' + modelKey('gpt-6-luna'))
  for (const entry of [...foundryCatalog.models, ...before])
    assert.ok(knownConnection('model:' + modelKey(entry.id), available))
  for (const name of ['Azure Speech TTS', 'Azure Speech STT', 'GPT-Live 1', 'Microsoft Decision-1.1'])
    assert.ok(knownConnection('model:' + modelKey(name), available))

  const db = await openLedger<Session>({ dir: 'memory://' })
  t.after(db.close)
  const sent = t.mock.method(globalThis, 'fetch', async () => assert.fail('分類変更から外部送信しない'))
  const start = await db.change('init', 0, initial)
  const request = crypto.randomUUID()
  const first = await apply(
    db,
    tags(model, ['  音声  ', '社内テスト用', '音声', 'English label']),
    request,
    start.seq,
    false,
  )
  assert.deepEqual(first.state.connectionTags, { [model]: ['音声', '社内テスト用', 'English label'] })
  const replay = await apply(db, tags(model, ['別名']), request, start.seq, false)
  assert.deepEqual(replay, first)
  const second = tags('endpoint:files', ['資料'])
  await assert.rejects(apply(db, second, crypto.randomUUID(), start.seq, false), Conflict)
  await apply(db, second, crypto.randomUUID(), first.seq, false)
  const saved = (await db.read())!
  assert.deepEqual(saved.state.connectionTags, {
    ...first.state.connectionTags,
    'endpoint:files': ['資料'],
  })
  assert.deepEqual(modelCatalog(), before)
  assert.deepEqual(endpoints(), available)
  assert.doesNotMatch(JSON.stringify(saved.events), /社内テスト用|English label/)
  for (const channel of ['text', 'voice'] as const) {
    const facts = knowledgeFor(saved, { model: 'vivant-text', query: '接続と業務の履歴' }, channel)
    assert.ok(facts)
    assert.doesNotMatch(JSON.stringify(facts), /社内テスト用|English label/)
  }
  const reset = await apply(db, tags(model, []), crypto.randomUUID(), saved.seq, false)
  assert.deepEqual(reset.state.connectionTags, { 'endpoint:files': ['資料'] })
  const cleared = await apply(db, tags('endpoint:files', []), crypto.randomUUID(), reset.seq, false)
  assert.deepEqual(cleared.state, start.state)
  assert.equal(sent.mock.callCount(), 0)
})

test('台帳外の無効な接続にも表示用タグを付けられる', () => {
  const id = 'vendor/experimental-model'
  const state = { ...initial().state, modelGrants: [{ id, enabled: false }] }
  const key = 'model:' + modelKey(id)
  const next = change(state, tags(key, ['検証用']), [])
  assert.deepEqual(next.state.connectionTags, { [key]: ['検証用'] })
  assert.equal(next.state.modelGrants?.[0].enabled, false)
})

test('未登録の外部接続、誤ったキーと不正なタグ入力は拒否する', () => {
  const state = initial().state
  for (const key of [
    'endpoint:not-found',
    'model:nonexistent',
    '__proto__',
    'model:__proto__',
    'model:',
    'platform',
  ])
    assert.throws(() => change(state, tags(key, ['表示用']), []), Invalid)
  for (const bad of [
    undefined,
    null,
    42,
    'タグ',
    [''],
    ['   '],
    ['first', null],
    ['a\n'],
    ['a\0'],
    ['\uD800'],
    ['\u202Ezzz'],
  ])
    assert.throws(() => change(state, tags('model:gpt6luna', bad as string[]), []), Invalid)
  assert.equal(state.connectionTags, undefined)
})

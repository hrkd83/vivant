import assert from 'node:assert/strict'
import test from 'node:test'
import {
  modelEndpoints,
  toolEndpoints,
  toolRequirements,
  pageTagSuggestions,
} from '../src/connectionPages.ts'
import type { Dashboard, Assignment, Source } from './schema.ts'

const endpoints: Dashboard['endpoints'] = [
  { id: 'llm', name: '共通名', protocol: 'LLM' },
  { id: 'voice', name: '音声', protocol: 'VOICE' },
  { id: 'api', name: '共通名', protocol: 'API' },
  { id: 'docs', name: '文書庫', protocol: 'MCP' },
  { id: 'worker', name: '社内エージェント', protocol: 'A2A' },
]
test('同名のモデルとツールをプロトコル別に分け、音声はモデル側に残す', () => {
  assert.deepEqual(
    modelEndpoints(endpoints).map((e) => e.id),
    ['llm', 'voice'],
  )
  assert.deepEqual(
    toolEndpoints(endpoints).map((e) => e.id),
    ['api', 'docs', 'worker'],
  )
  assert.equal(toolEndpoints(modelEndpoints(endpoints)).length, 0)
  assert.deepEqual(toolEndpoints([]), [])
})
test('モデルとツールは独自タグの候補や表示件数を共有しない', () => {
  const data = {
    endpoints,
    state: {
      assignments: [],
      chat: [],
      connectionTags: {
        'model:共通名': ['モデル用'],
        'endpoint:voice': ['通話用'],
        'endpoint:api': ['在庫'],
        'endpoint:worker': ['帳票'],
        'endpoint:removed': ['削除済み'],
      },
    },
  }
  assert.deepEqual(pageTagSuggestions(data, false), ['モデル用', '通話用'])
  assert.deepEqual(pageTagSuggestions(data, true), ['在庫', '帳票'])
})
test('業務の接続要件はツール未登録でも表示でき、手渡しと再編済み業務は含めない', () => {
  const source = (route: Source['route']): Source => ({
    route,
    name: route,
    scope: '参照',
    operation: '',
    endpoint: '',
  })
  const job: Assignment = {
    id: 'job',
    approved: false,
    brief: '集計',
    outcome: '一覧',
    rules: '',
    model: '',
    sources: [source('manual'), source('API'), source('plugin'), source('unknown')],
    discussion: [],
    steps: [],
    results: [],
  }
  const rows = toolRequirements({
    assignments: [job, { ...job, id: 'before', supersededBy: ['job'] }],
    chat: [],
  })
  assert.deepEqual(
    rows.map(({ source }) => source.route),
    ['API', 'plugin', 'unknown'],
  )
  assert.ok(rows.every((row) => row.job === job))
  assert.deepEqual(toolRequirements({ assignments: [], chat: [] }), [])
})

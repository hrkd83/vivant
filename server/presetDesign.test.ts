import assert from 'node:assert/strict'
import test from 'node:test'
import {
  catalogReviewRule,
  definitions,
  presetDesign,
  priceReviewRule,
  standardDesign,
} from './presetDesign.ts'
import type { Assignment } from './schema.ts'
import { previousProductName, productName } from './productName.ts'

test('旧表記の標準設計を変更せずに照合し、部分的な書き換えは認めない', () => {
  for (const { id } of definitions) {
    const original = presetDesign(id)
    const saved = JSON.stringify(original).replaceAll(productName, previousProductName)
    const job: Assignment = { ...JSON.parse(saved), id, model: '', approved: true, discussion: [], results: [] }
    const before = structuredClone(job)
    assert.equal(standardDesign(job), true, id)
    assert.deepEqual(job, before)
    assert.equal(standardDesign({ ...job, rules: job.rules + '変更' }), false)
    if (id === 'prices' || id === 'catalog')
      assert.equal(standardDesign({ ...job, steps: original.steps }), false)
    if (id === 'blog') assert.equal(standardDesign({ ...job, brief: original.brief }), false)
  }
})

test('標準承認はすべての定例業務で現行設計に完全一致する場合のみ有効', () => {
  for (const { id } of definitions) {
    const job: Assignment = {
      ...presetDesign(id),
      id,
      model: '',
      approved: true,
      discussion: [],
      results: [],
    }
    assert.equal(standardDesign(job), true)
    for (const change of [
      { brief: job.brief + '追加要件' },
      { outcome: '別の成果物' },
      { rules: '別の条件' },
      { sources: [{ ...job.sources[0], scope: '別の情報源' }] },
      { steps: [{ ...job.steps[0], instruction: '別の指示' }] },
      { factCheck: { required: false, reason: '省略' } },
      { predecessors: ['別の業務'] },
    ])
      assert.equal(standardDesign({ ...job, ...change }), false, id + ' ' + Object.keys(change)[0])
  }
})

test('旧版のモデル台帳業務は当時の説明・取得範囲の組み合わせに限り標準設計を維持する', () => {
  const job: Assignment = {
    ...presetDesign('catalog'),
    id: 'catalog',
    model: '',
    approved: true,
    discussion: [],
    results: [],
  }
  job.brief =
    '毎日、グローバル標準モデルとAzure AIサービスの提供状況、版別の廃止予定と履歴を調べ、利用許可と分けて記録します。'
  assert.equal(standardDesign(job), false)
  job.sources[0].scope =
    'Microsoft公式のGlobal Standard提供表、版別の廃止予定と廃止履歴、Foundry Toolsのサービス一覧と前回との差分。'
  assert.equal(standardDesign(job), true)
  job.sources[0].scope += '追加の情報源'
  assert.equal(standardDesign(job), false)
})

test('単価とモデル台帳の原本照合はVIVANT、所見の作成と審査はAIが担当する', () => {
  for (const [id, rule] of [
    ['prices', priceReviewRule],
    ['catalog', catalogReviewRule],
  ] as const) {
    const job = presetDesign(id)
    assert.equal(job.factCheck.required, true)
    assert.match(job.rules, /原本の検証と両者の検査に合格した場合に限り、VIVANTが取得原本を台帳に反映/)
    assert.match(job.rules, /試行では反映しない/)
    for (const instruction of [job.steps[0].instruction, rule]) {
      assert.match(instruction, /VIVANT/)
      assert.match(instruction, id === 'prices' ? /金額.+適用日/ : /掲載状況.+廃止日/)
      assert.match(instruction, /差分の影響と注意点/)
      assert.match(instruction, /初回の比較不能や原本明細の省略は不備に当たらない/)
      assert.match(instruction, /矛盾や必須の根拠の不足は具体的に指摘/)
      assert.match(instruction, /反映可否の判断や保留の勧告はしない/)
    }
  }
  assert.match(priceReviewRule, /金額・日付・課金IDは復元も転記もしない/)
  assert.match(catalogReviewRule, /掲載終了は廃止を意味しない/)
})

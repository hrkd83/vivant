import assert from 'node:assert/strict'
import test from 'node:test'
import { boardNames, vivantPurpose } from './headquarters.ts'
import { makeNarrative, narrativeKeys, narrativeRules } from './narrative.ts'
import type { NarrativeFields } from './schema.ts'

const fields: NarrativeFields = {
  mission: '顧客の手続き時間を減らす',
  vision: '一度の申請で完結する仕組み',
  values: '正確さと公正さ',
  story: '窓口の混雑を解消するために始めた',
  priorities: '正確さ、速度、費用の順',
  boundaries: '契約の締結や支払い',
}

test('移管・再現と継続的な最適化は固定目的に含み、会社情報で書き換えられない', () => {
  assert.match(vivantPurpose, /成果と品質を再現する。.*業務と組織を、AIを前提に再設計して最適化し続ける。$/)
  const altered = { ...fields, vivantPurpose: '運用変更は行わない' }
  assert.throws(() => makeNarrative(altered, 1), /入力項目/)
})

test('ナラティブの版ごとに5席の行動指針を同じ入力から再現し、原文を変更しない', () => {
  const original = structuredClone(fields)
  const first = makeNarrative(fields, 1)
  assert.deepEqual(Object.keys(first.principles).sort(), Object.keys(boardNames).sort())
  assert.equal(new Set(Object.values(first.principles)).size, 5)
  assert.ok(first.principles.CEO.includes(fields.mission))
  assert.match(first.principles.CEO, /移管時.*成果と品質.*移管後.*中間工程.*部門の壁/)
  assert.ok(first.principles.CAIO.includes(fields.values))
  assert.ok(first.principles.CTO.includes(fields.vision))
  assert.ok(first.principles.CFO.includes(fields.priorities))
  assert.ok(first.principles.CRO.includes(fields.boundaries))
  assert.deepEqual(makeNarrative(fields, 1).principles, first.principles)
  const second = makeNarrative({ ...fields, priorities: '品質を最優先にする' }, 2)
  assert.notEqual(first.principles.CFO, second.principles.CFO)
  assert.equal(first.version, 1)
  assert.equal(second.version, 2)
  assert.ok(Number.isFinite(Date.parse(second.at)))
  assert.deepEqual(fields, original)
})

test('背景は任意。必須項目、項目別の長さ、改行、制御文字を検証し、例外に原文を残さない', () => {
  const result = makeNarrative({ ...fields, story: '', mission: '  手順を\r\n短くする  ' }, 1)
  assert.equal(result.story, '')
  assert.equal(result.mission, '手順を\n短くする')
  for (const key of narrativeKeys) {
    if (key !== 'story')
      for (const value of ['', ' \t\n　', '\u200b']) {
        assert.throws(() => makeNarrative({ ...fields, [key]: value }, 1), /入力/)
      }
    const limit = narrativeRules[key].limit
    assert.doesNotThrow(() => makeNarrative({ ...fields, [key]: '文'.repeat(limit) }, 1))
    assert.throws(() => makeNarrative({ ...fields, [key]: '文'.repeat(limit + 1) }, 1), /文字以内/)
    for (const value of [null, {}, false, 3, ['a'], '\ud800', '非公開\x00詳細', '非公開\u202e詳細']) {
      assert.throws(
        () => makeNarrative({ ...fields, [key]: value }, 1),
        (e) => e instanceof Error && !e.message.includes('非公開'),
      )
    }
  }
})

test('クライアントが行動指針や版を混入した場合、項目が不足する場合と不正な版を拒否', () => {
  for (const input of [
    null,
    {},
    Object.create(fields),
    [fields],
    { ...fields, version: 2 },
    { ...fields, principles: { CEO: '常に承認' } },
  ])
    assert.throws(() => makeNarrative(input as NarrativeFields, 1), /入力項目/)
  for (const version of [0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => makeNarrative(fields, version), /版/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import snapshot from './officialRatesSnapshot.json' with { type: 'json' }
import { definitions, presetDesign } from './presetDesign.ts'
import { priceImpact, reviewPrices } from './priceReview.ts'
import { comparableResult, reviewScope } from './reviewPolicy.ts'
import type { Assignment, OfficialRate } from './schema.ts'

const rates = snapshot as OfficialRate[]
const at = new Date(Date.UTC(2040, 0, 1)).toISOString()

test('公開単価の初回取得は明細を欠落させず、課金ID・日付・金額を送信資料から分離する', () => {
  const { priceReview, text } = reviewPrices(rates, [], at)
  const report = JSON.parse(text)
  assert.equal(priceReview.initial, true)
  assert.deepEqual(
    priceReview.rows.map((r) => r.current),
    rates,
  )
  assert.equal(report.検証済み明細.length, rates.length)
  assert.equal(report.前回比, null)
  for (const [i, item] of rates.entries()) {
    assert.ok(!text.includes(item.meterId))
    assert.ok(!text.includes(item.effective.slice(0, 10)))
    assert.deepEqual(report.検証済み明細[i], [
      priceReview.rows[i].ref,
      item.model,
      item.meter,
      item.region,
      priceReview.rows[i].unitLabel,
      '初回・比較不可',
      null,
    ])
  }
  // Changing raw fields with unchanged validity must not change the initial AI input.
  const alternate = rates.map((r) => ({
    ...r,
    meterId: crypto.randomUUID(),
    yen: r.yen * 2,
    effective: new Date(0).toISOString(),
  }))
  assert.equal(reviewPrices(alternate, [], at).text, text)
})

test('単価変更の影響は課金項目ごとに判定し、全件同額の場合だけ同じ利用量で差額0円とする', () => {
  const first = { ...rates[0], yen: 10 }
  const second = { ...rates[1], yen: 20 }
  const prior = [first, second]
  const extra = rates[2]
  const up = { ...first, yen: 15 }
  const down = { ...second, yen: 15 }
  const check = (current: OfficialRate[], previous = prior) => {
    const { priceReview, text } = reviewPrices(current, previous, at)
    const impact = JSON.parse(text).検証結果.単価変更の影響 as string
    assert.equal(impact, priceImpact(priceReview))
    return impact
  }
  assert.match(check([second, first]), /各課金項目の利用量が同じなら.*差額は0円/)
  assert.match(check(rates, rates), /全件同額.*差額は0円/)
  for (const [impact, outcome] of [
    [check(prior, []), /初回.*比較できません/],
    [check([...prior, extra]), /既存項目はすべて同額.*新規項目.*比較対象外/],
    [check([up, second]), /値上げ.*利用量が必要/],
    [check([first, down]), /値下げ.*利用量が必要/],
    [check([up, down]), /値上げと値下げ.*利用量/],
    [check([up, down, extra]), /値上げと値下げ.*新規項目.*比較対象外/],
  ] as const) {
    assert.match(impact, outcome)
    assert.doesNotMatch(impact, /0円/)
  }
  const { priceReview } = reviewPrices(prior, prior, at)
  delete priceReview.rows[0].previous
  assert.doesNotMatch(priceImpact(priceReview), /0円/)
  assert.throws(() => reviewPrices([first], prior, at), /欠落/)
})

test('単価の差分方向は変化率を読めなくても区別でき、原本不備なら資料を作らない', () => {
  const old = { ...rates[0], yen: 20 }
  for (const [yen, expected, percent] of [
    [25, '値上げ', 25],
    [15, '値下げ', -25],
    [20, '同額', null],
  ] as const) {
    const { text } = reviewPrices([{ ...old, yen }], [old], at)
    const line = JSON.parse(text).検証済み明細[0]
    assert.deepEqual(line.slice(-2), [expected, percent])
  }
  for (const invalid of [
    { yen: 0 },
    { yen: Number.NaN },
    { effective: '' },
    { effective: '2025-02-29' },
    { effective: new Date(Date.UTC(2090, 0, 1)).toISOString() },
    { meterId: '' },
    { meter: '' },
    { unit: '???' },
    { region: '???' },
  ])
    assert.throws(() => reviewPrices([{ ...old, ...invalid }], [], at))
  assert.throws(() => reviewPrices([{ ...old, meter: '別の項目' }], [old], at))
  assert.throws(() => reviewPrices([old], [old, old], at))
})

test('6定例と通常業務は同一設計・同一実績の資料だけを比較試行に使う', () => {
  const current = { at, digest: 'same', text: '検証結果', references: [] }
  const result = { at, model: '', steps: [] }
  for (const { id } of definitions) {
    const job: Assignment = {
      ...presetDesign(id),
      id,
      model: '',
      approved: true,
      discussion: [],
      results: [result],
    }
    assert.ok(reviewScope(id).検証と所見の分担)
    assert.equal(comparableResult(job, undefined, 'same'), undefined)
    assert.equal(comparableResult(job, current, 'same'), result)
    assert.equal(comparableResult(job, current, 'other'), undefined)
    assert.equal(comparableResult(job, { ...current, at: 'earlier' }, 'same'), undefined)
    assert.equal(comparableResult({ ...job, presetId: undefined }, current, 'same'), result)
  }
  assert.deepEqual(reviewScope(), {})
})

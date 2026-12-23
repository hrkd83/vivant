import test from 'node:test'
import assert from 'node:assert/strict'
import { advisoryFixture } from './advisoryFixture.ts'
import {
  advisoryReferences,
  checkAdvisoryEvidence,
  checkedReport,
  parseSections,
  RepeatedRole,
  reportFrom,
  reportInstruction,
  reportReviewRule,
  reportText,
} from './advisoryReport.ts'
import type { Result } from './schema.ts'

test('接続提案の調査・判断・実施は役割欄に固定し、別名や2文目で主語を重ねない', () => {
  const fields = advisoryFixture()
  for (const text of [
    '運賃を調べる担当（提案）は料金表を入手する。',
    '申請方法を調べる。次に調査担当者が条件を整理する。',
    '権限管理側（仮称）は利用範囲を決める。',
    '条件を確かめる。判断する人が最終的に決める。',
  ]) {
    fields.準備手順.R2 = text
    assert.throws(() => reportText(fields), RepeatedRole)
  }
  fields.準備手順.R2 = '業務側に必要項目を確認し、利用条件を調べる。'
  fields.権限と管理.R3 = '条件を審査し、利用するか決める。'
  fields.権限と管理.R4 = '許可を得るまでは設定を変更しない。'
  assert.deepEqual(checkedReport(reportText(fields)), fields)
})

test('台帳と会議資料から、原本の確認や記載の有無を断定させない', () => {
  const fields = advisoryFixture()
  for (const text of [
    '原資料に納期の記載はない。',
    '原本では料金が明記されていません。',
    '元の資料に説明がありません。',
    '原資料を直接確認した結果、条件は明らかだ。',
    '原本で確認済み。',
  ]) {
    assert.throws(() => checkAdvisoryEvidence(text), /追加確認/)
    assert.throws(() => reportText({ ...fields, 現状と根拠: text }), /追加確認/)
    assert.throws(() => reportText({ ...fields, 準備手順: { ...fields.準備手順, R1: text } }), /追加確認/)
  }
  for (const text of [
    '料金の計算条件は今回提示された資料の範囲では確認できない。',
    '原本に記載がない場合は提供元に確認する。',
    '試験の許可後、原資料を確認して件数を照合する。',
    '台帳の業務番号から使用する方式を確認した。',
  ]) {
    assert.equal(checkAdvisoryEvidence(text), text)
    assert.equal(checkedReport(reportText({ ...fields, 現状と根拠: text })).現状と根拠, text)
  }
  for (const prompt of [advisoryReferences, reportInstruction, reportReviewRule]) {
    assert.match(prompt, /今回提示された資料の範囲/)
    assert.match(prompt, /R1.*R2.*R3.*R4/)
  }
})

test('新規の提案は差し戻し、両検査済みの既存資料は書き換えず表示できる', () => {
  const fields = advisoryFixture()
  const saved = '見積担当者が仕様を調べる。'
  const plain = reportText(fields).replace(fields.準備手順.R2, saved)
  assert.equal(parseSections(plain), undefined)
  assert.throws(() => checkedReport(plain))
  const result = {
    at: new Date(0).toISOString(),
    advisory: { votes: [], candidate: false },
    factCheck: { required: true },
    steps: [{ output: plain }],
    quality: [{ status: 'pass' }, { status: 'pass' }],
  } as unknown as Result
  assert.equal(reportFrom(result)?.tasks.準備手順?.[1].text, saved)
  result.quality![1].status = 'revise'
  assert.equal(reportFrom(result), undefined)
})

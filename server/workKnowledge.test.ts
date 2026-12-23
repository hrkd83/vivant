import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  actor,
  delivery,
  time,
  reviewedAssignment as assignment,
} from '../scripts/fixtures/workKnowledge.ts'
import { knowledgeHash } from './knowledgeIndex.ts'
import type { Assignment, Result } from './schema.ts'
import { workKnowledgeDocuments, workKnowledgeId, workKnowledgeSource } from './workKnowledge.ts'

const org = 'iq-example'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

test('委託業務と納品物は組織・業務・時刻で分け、同時刻に複数版があればどちらも採用しない', () => {
  assert.equal(
    workKnowledgeId(org, 'monthly', 'procedure'),
    knowledgeHash(['vivant.work.v1', org, 'monthly', 'procedure']),
  )
  for (const id of [
    '11',
    '',
    'result-',
    'result-0123456789012',
    'result-12345678901234',
    'result-1234567890123x',
  ])
    assert.equal(workKnowledgeId(org, 'monthly', id), undefined)
  assert.equal(workKnowledgeId('foreign org', 'monthly', 'procedure'), undefined)
  assert.equal(workKnowledgeId(org, 'monthly/old', 'procedure'), undefined)
  const job = assignment([delivery(time - 1), delivery(time), delivery(time - 3), delivery(time - 2)])
  const docs = workKnowledgeDocuments(org, job)
  assert.deepEqual(
    docs.map((d) => d.seq),
    ['procedure', 'result-' + time, 'result-' + (time - 1), 'result-' + (time - 2)],
  )
  assert.equal(workKnowledgeSource(docs[0]), 'Foundry IQ・業務手順')
  assert.equal(workKnowledgeSource(docs[1]), 'Foundry IQ・成果物 2026/12/23 16:44:15.123 JST')
  assert.equal(new Set(docs.map(workKnowledgeSource)).size, 4)
  assert.notEqual(workKnowledgeDocuments('other', job)[1].id, docs[1].id)
  assert.notEqual(workKnowledgeId(org, 'other', docs[1].seq), docs[1].id)
  job.results.reverse()
  assert.deepEqual(workKnowledgeDocuments(org, job), docs)
  job.results.push(delivery(time, '別版です。別の内容です。'))
  assert.ok(!workKnowledgeDocuments(org, job).some((doc) => doc.seq === 'result-' + time))
})

test('承認中の手順と最終成果の抜粋だけを取り出し、非公開部分の変更も版に反映する', () => {
  const job = assignment()
  const original = structuredClone(job)
  const docs = workKnowledgeDocuments(org, job)
  assert.deepEqual(job, original)
  assert.equal(docs.length, 2)
  assert.equal(docs[0].content, '1．請求書の集計（集計） → 2．報告')
  assert.equal(docs[1].content, '再請求は翌日に確認します。')
  assert.doesNotMatch(JSON.stringify(docs), /private|非公開情報/)
  job.steps[0].instruction += ' private-change'
  assert.deepEqual(workKnowledgeDocuments(org, job), [])
  job.board!.proposal!.steps = structuredClone(job.steps)
  const updated = workKnowledgeDocuments(org, job)
  assert.equal(updated[0].id, docs[0].id)
  assert.notEqual(updated[0].version, docs[0].version)
  job.results[0] = delivery(time, '再請求は翌日に確認します。別の内容')
  const revised = workKnowledgeDocuments(org, job)
  assert.equal(revised[1].id, docs[1].id)
  assert.equal(revised[1].content, docs[1].content)
  assert.notEqual(revised[1].version, updated[1].version)
  delete job.title
  assert.doesNotMatch(JSON.stringify(workKnowledgeDocuments(org, job)), /private/)
})

test('未承認・定例・旧業務・再編・試行前許可・例外決裁を除く', () => {
  for (const edit of [
    (job: Assignment) => {
      job.approved = false
    },
    (job: Assignment) => {
      job.presetId = 'blog'
    },
    (job: Assignment) => {
      job.supersededBy = ['new']
    },
    (job: Assignment) => {
      job.predecessors = ['old']
    },
    (job: Assignment) => {
      job.portfolioMeeting = 'reorganized'
    },
    (job: Assignment) => {
      delete job.board
    },
    (job: Assignment) => {
      delete job.board!.proposal
    },
    (job: Assignment) => {
      job.factCheck = { required: false, reason: '創作のため' }
    },
    (job: Assignment) => {
      job.board!.stage = 'pre'
    },
    (job: Assignment) => {
      job.board!.stage = 'post'
    },
    (job: Assignment) => {
      job.board!.votes[0].approve = false
    },
    (job: Assignment) => {
      job.board!.human = { at: job.board!.at, accept: true, reason: '例外' }
    },
  ]) {
    const job = assignment()
    edit(job)
    assert.deepEqual(workKnowledgeDocuments(org, job), [])
  }
})

test('試行合格後に承認された手順だけを採用し、改訂前の決議を流用しない', () => {
  const job = assignment()
  const board = job.board!
  board.stage = 'post'
  board.proposal = { steps: structuredClone(job.steps), sources: [] }
  board.trial = { passed: true } as NonNullable<typeof board.trial>
  const docs = workKnowledgeDocuments(org, job)
  assert.equal(docs.length, 2)
  board.votes[0].revision++
  assert.notEqual(workKnowledgeDocuments(org, job)[0].version, docs[0].version)
  job.steps[0].instruction = '未決議の新しい工程'
  assert.deepEqual(workKnowledgeDocuments(org, job), [])
  board.proposal.steps = structuredClone(job.steps)
  board.trial.passed = false
  assert.deepEqual(workKnowledgeDocuments(org, job), [])
  board.stage = 'monitor'
  delete board.trial
  assert.equal(workKnowledgeDocuments(org, job).length, 2)
})

test('納品時の最終版、必要な全員の検査と独立性を確認し、修正後の成果物は採用する', () => {
  for (const edit of [
    (item: Result) => {
      delete item.reference
    },
    (item: Result) => {
      item.at = 'invalid'
    },
    (item: Result) => {
      item.steps.at(-1)!.output = '検査後の改変'
    },
    (item: Result) => {
      item.steps.at(-1)!.transcript = 'private-transcript'
    },
    (item: Result) => {
      item.steps.at(-1)!.assets = [{} as never]
    },
    (item: Result) => {
      item.qualityHistory!.stop = 'repeated'
    },
    (item: Result) => {
      item.qualityHistory!.rounds[0].checks[0].status = 'revise'
    },
    (item: Result) => {
      item.quality![0].status = 'insufficient'
    },
    (item: Result) => {
      item.quality!.shift()
      item.qualityHistory!.rounds[0].checks = item.quality!
    },
    (item: Result) => {
      item.agents![1].employeeId = item.quality![0].agent.employeeId
    },
    (item: Result) => {
      item.agents![1].trialPosting = { scope: 'trial', role: '報告' }
    },
  ]) {
    const item = delivery()
    edit(item)
    assert.equal(workKnowledgeDocuments(org, assignment([item])).length, 1)
  }
  const item = delivery()
  item.steps.at(-1)!.id = 'correction'
  item.qualityHistory!.revisions.push(actor('correction', '報告'))
  item.qualityHistory!.rounds.unshift({ checks: [], digest: digest('private-first-draft') })
  assert.equal(workKnowledgeDocuments(org, assignment([item])).length, 2)
  item.factCheck = { required: false, reason: '創作のみ' }
  item.quality!.shift()
  item.qualityHistory!.rounds.at(-1)!.checks = structuredClone(item.quality!)
  assert.equal(workKnowledgeDocuments(org, assignment([item])).length, 2)
})

test('抜粋の文字数を抑え、短い原文全体、連絡先、認証情報を登録しない', () => {
  const text = '次回の返品期限は翌日です。'
  const job = assignment([
    delivery(
      time,
      'https://example.invalid\nmail' + '@' + 'example.invalid\nパスワード\n請求件数を確認済み。',
    ),
    delivery(time - 1, '返品'.repeat(500)),
    delivery(time - 2, text),
  ])
  const docs = workKnowledgeDocuments(org, job)
  assert.equal(docs[1].content, '請求件数を確認済み。')
  assert.equal(Array.from(docs[2].content).length, 240)
  assert.match(docs[3].content, /返品/)
  assert.ok(!JSON.stringify(docs).includes(text))
})

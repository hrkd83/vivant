import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { labScenario } from '../scripts/fixtures/shipping/labScenario.ts'
import { formatMinutes } from '../scripts/fixtures/shipping/labMinutes.ts'
import { createLab } from '../scripts/fixtures/shipping/lab.ts'
import type { LabMode, LabRun } from '../scripts/fixtures/shipping/labTypes.ts'

type Lab = ReturnType<typeof createLab>
function form(lab: Lab, mode: LabMode = 'live') {
  return { mode, requestId: crypto.randomUUID(), version: lab.state().version }
}
async function result(lab: Lab) {
  const deadline = AbortSignal.timeout(90000)
  while (lab.state().runs[0].status === 'running') await sleep(30, undefined, { signal: deadline })
  return lab.state().runs[0]
}

test('実験は固定のシナリオと審議方式だけを受け付け、未確認・未接続の有料実行は開始しない', async () => {
  const lab = createLab(undefined, { live: () => false })
  const body = form(lab)
  assert.equal((await lab.submit('run', body, false)).code, 403)
  assert.equal((await lab.submit('run', body, true)).code, 422)
  for (const bad of [
    null,
    form(lab, 'approve'),
    form(lab, 'hold'),
    [],
    { ...body, mode: 'unknown' },
    { ...body, requestId: '../normal' },
    { ...form(lab, 'approve'), url: 'https://example.invalid' },
    { ...body, model: 'another-model' },
    { ...body, orders: [] },
  ]) {
    assert.equal((await lab.submit('run', bad, true)).code, 400)
  }
  assert.deepEqual(lab.state().runs, [])
  await lab.close()
})

test('二重送信は一つの実験として扱い、中止はその実験の推論にだけ伝える', async () => {
  let sent = 0
  let stopped = false
  const lab = createLab(undefined, {
    live: () => true,
    run: async (_, signal, infer) => {
      await infer('指示', '架空', { type: 'object' })
      signal.throwIfAborted()
      throw Error()
    },
    infer: async (signal) => {
      sent++
      return new Promise<string>((_, reject) =>
        signal.addEventListener('abort', () => {
          stopped = true
          reject(signal.reason)
        }),
      )
    },
  })
  const body = form(lab)
  assert.equal((await lab.submit('run', body, true)).code, 202)
  assert.equal((await lab.submit('run', body, true)).code, 200)
  assert.equal((await lab.submit('run', form(lab), true)).code, 409)
  assert.equal((await lab.submit('cancel', { id: crypto.randomUUID() }, false)).code, 409)
  assert.equal(sent, 1)
  assert.equal(stopped, false)
  assert.equal((await lab.submit('cancel', { id: body.requestId }, false)).code, 200)
  assert.equal(stopped, true)
  assert.equal(lab.state().runs[0].status, 'cancelled')
  assert.equal((await lab.submit('run', { ...body, requestId: crypto.randomUUID() }, true)).code, 409)
  await lab.close()
})

test('実験別の課金上限を子プロセスからの要求にも適用する', async () => {
  let sent = 0
  const lab = createLab(undefined, {
    live: () => true,
    run: async (_, signal, infer) => {
      for (let i = 0; i <= lab.state().limit; i++) {
        signal.throwIfAborted()
        await infer('固定', '入力', { type: 'object' })
      }
      throw Error('上限を超過')
    },
    infer: async () => {
      sent++
      return '{}'
    },
  })
  assert.equal((await lab.submit('run', form(lab), true)).code, 202)
  const receipt = await result(lab)
  assert.equal(sent, 64)
  assert.equal(receipt.calls, sent)
  assert.equal(receipt.status, 'failed')
  assert.match(receipt.error!, /上限/)
  await lab.close()
})

function reply(input: string, hold = false) {
  const t = JSON.parse(input)
  if (t.turn) {
    const notices = labScenario.orders
      .filter((o) => o.expected > o.promised)
      .map((o) => ({ ...o, message: [o.customer, o.id, o.promised, o.expected].join(' ') }))
    return JSON.stringify(
      t.draft !== undefined
        ? { action: 'accept', value: null }
        : { action: 'propose', value: JSON.stringify({ status: '要承認・未送信', notices }) },
    )
  }
  switch (t.担当) {
    case '分析担当':
      return JSON.stringify({ analysis: '重複あり' })
    case '業務デザイナー':
      return JSON.stringify({
        strategy: 'merge',
        design: '重複を削除',
        jobs: [{ title: '案内', instructions: ['作成', '注文番号を照合'] }],
      })
    case '組織デザイナー':
      return JSON.stringify({
        staffing: '2名',
        staff: {
          step_1: { role: '作成係', name: 'AIヒカリ' },
          step_2: { role: '照合係', name: 'AIスバル' },
        },
      })
    case '接続設計担当':
      return JSON.stringify({ connection: '手渡し' })
    default:
      return JSON.stringify({
        approve: !hold,
        reason: '確認',
        risk: hold ? '誤案内' : '',
        directive: hold ? '注文番号を確認' : '',
      })
  }
}

test('再起動で中断した有料実験を再送しない', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-lab-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const id = crypto.randomUUID()
  const item: LabRun = {
    id,
    status: 'running',
    startedAt: '2026-12-17T00:00:00.123Z',
    mode: 'live',
    calls: 7,
    progress: '審議中',
    rounds: [],
  }
  await writeFile(join(dir, '20261217000000123-' + id + '.json'), JSON.stringify(item))
  const lab = createLab(dir, { live: () => true })
  assert.equal(lab.state().runs[0].status, 'failed')
  assert.equal((await lab.submit('run', { ...form(lab), requestId: id }, true)).code, 200)
  assert.equal(lab.state().runs[0].calls, 7)
  assert.equal(lab.state().runs.length, 1)
  await lab.close()
})

test('実際の子プロセス・独立台帳からの審議要求にテスト応答を返し、議事録だけを分離保存できる', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vivant-lab-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const roles: string[] = []
  const lab = createLab(dir, {
    live: () => true,
    infer: async (_, system, input, schema, channel) => {
      const task = JSON.parse(input)
      assert.equal(channel, task.turn ? 'work' : 'board')
      if (!task.turn) {
        assert.equal(task.判断資料.架空の会社, '東雲ロジスティクス')
        assert.ok(!input.includes('employeeId') && system.includes('Vivant'))
        roles.push(task.担当)
      }
      assert.equal(schema.additionalProperties, false)
      return reply(input)
    },
  })
  t.after(() => lab.close())
  await lab.submit('run', form(lab), true)
  const item = await result(lab)
  assert.equal(item.status, 'completed', item.error)
  assert.equal(item.engine, 'autonomous')
  assert.equal(item.boardModel, 'GPT-6.1 Sol')
  assert.equal(item.boardCalls, 9)
  assert.ok(item.rounds[0].agents!.every((a) => a.model === item.boardModel))
  assert.equal(item.origin, 'cli')
  const minutes = formatMinutes(item, labScenario.company)
  assert.match(minutes, /承認 5 \/ 5　全員承認/)
  assert.match(minutes, /CLI検証で採用済みの配置　AIヒカリ、AIスバル/)
  assert.match(minutes, /実モデル呼び出し 23 回/)
  assert.match(minutes, /Sol　推論強度 high　9 回/)
  assert.match(minutes, /Luna　推論強度 low　14 回/)
  for (const agent of item.rounds[0].agents!) {
    assert.ok(minutes.includes(agent.employeeId!))
    assert.ok(minutes.includes(agent.runtime!.sessionId))
  }
  assert.match(minutes, /自律実行・CLI検証/)
  assert.equal(item.calls, 23)
  assert.equal(new Set(roles).size, 9)
  assert.equal(item.result?.outcome, 'merged')
  assert.match(item.source!.digest, /^[a-f0-9]{64}$/)
  assert.ok(item.result?.after.jobs[0].steps.every((step) => step.output))
  assert.deepEqual(item.rounds, item.result?.rounds)
  await lab.close()
  const reopened = createLab(dir)
  assert.deepEqual(reopened.state().runs, [item])
  assert.equal(createLab().state().runs.length, 0)
  await reopened.close()
})

test('長い議事録でも3回の審議と最終結果を親プロセスに届け、人の判断待ちで完了する', async (t) => {
  const lab = createLab(undefined, {
    live: () => true,
    infer: async (_, __, input) => {
      const response = JSON.parse(reply(input, true))
      if (response.approve === false) {
        response.reason = '根'.repeat(1700) + '見送り理由'
        response.directive = '指'.repeat(1100) + '改善条件'
        response.risk = '懸'.repeat(1100) + '残る懸念'
      }
      return JSON.stringify(response)
    },
  })
  t.after(() => lab.close())
  await lab.submit('run', form(lab), true)
  const record = await result(lab)
  assert.equal(record.rounds.length, 3, record.error)
  for (const vote of record.rounds.flatMap((r) => r.votes)) {
    assert.match(vote.reason, /見送り理由$/)
    assert.match(vote.directive, /改善条件$/)
    assert.match(vote.risk, /残る懸念$/)
  }
  assert.ok(Buffer.byteLength(JSON.stringify(record.rounds)) > 150000)
  assert.equal(record.status, 'completed', record.error)
  assert.equal(record.result?.outcome, 'held')
  assert.deepEqual(record.result?.rounds, record.rounds)
  assert.equal(record.calls, 37)
})

test('再審議の返答で必須項目が欠落した場合は初回の投票を残す。生の応答を公開せず処理エラーとして記録する', async (t) => {
  const lab = createLab(undefined, {
    live: () => true,
    infer: async (_, __, input) => {
      const task = JSON.parse(input)
      if (task.審議資料?.審議回 === 2) return JSON.stringify({ unexpected: '未公開の応答' })
      return reply(input, true)
    },
  })
  t.after(() => lab.close())
  await lab.submit('run', form(lab), true)
  const record = await result(lab)
  assert.equal(record.status, 'failed')
  assert.equal(record.calls, 21, record.error)
  assert.equal(record.rounds.length, 1)
  assert.equal(record.rounds[0].votes.length, 5)
  assert.match(record.rounds[0].proposal.steps.at(-1)!.instruction, /注文番号/)
  assert.equal(record.result, undefined)
  assert.match(
    formatMinutes(record, labScenario.company),
    /未採用の候補名（社員登録なし）　AIヒカリ、AIスバル/,
  )
  assert.match(formatMinutes(record, labScenario.company), /実験に失敗[\s\S]+承認 0 \/ 5　保留あり/)
  assert.match(record.error!, /不足または指定外.*第2回.*分析担当/)
  assert.doesNotMatch(JSON.stringify(record), /未公開の応答/)
})

test('並列の投票中に通信に失敗した役員を記録し、ほかの票や代替モデルで補わない', async (t) => {
  const lab = createLab(undefined, {
    live: () => true,
    infer: async (_, __, input, ___, channel) => {
      const task = JSON.parse(input)
      if (task.担当 === 'CTO') {
        assert.equal(channel, 'board')
        throw Error('非公開のエラー')
      }
      return reply(input)
    },
  })
  t.after(() => lab.close())
  await lab.submit('run', form(lab), true)
  const item = await result(lab)
  assert.equal(item.status, 'failed')
  assert.equal(item.rounds.length, 0)
  assert.equal(item.result, undefined)
  assert.match(item.error!, /Sol.*第1回.*CTO/)
  assert.doesNotMatch(item.error!, /非公開/)
})

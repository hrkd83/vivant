import assert from 'node:assert/strict'
import test from 'node:test'
import { agentNameFor, type ResolveEmployee } from './agentTypes.ts'
import { boardNames, hostedPosts, isBoardRole, vivantPurpose, type HostedPost } from './headquarters.ts'
import { createLabReview } from '../scripts/fixtures/shipping/labReview.ts'
import { contract, labScenario, orderDigest } from '../scripts/fixtures/shipping/labScenario.ts'
import type { LabInfer, LabRound, LabSnapshot } from '../scripts/fixtures/shipping/labTypes.ts'
import { makeNarrative } from './narrative.ts'

// Exercise the same local MAF sessions, prompts and parsers as a live review.
// Only the inference boundary is replaced. No network or model credentials.
const before: LabSnapshot = {
  jobs: structuredClone(labScenario.jobs),
  output: '【要承認・未送信】',
  metrics: { jobs: 2, employees: 5, steps: 5, handoffs: 4, crossJobHandoffs: 1, turns: 5 },
}
Object.assign(before.jobs[0].steps[0], {
  output: '現行の抽出記録',
  turns: 1,
  employeeId: '非公開の社員ID',
  sessionId: '非公開のセッションID',
})

const hold = {
  approve: false,
  reason: '照合時の手戻りが見込まれる',
  risk: '対象の抽出漏れ',
  directive: '検証時に原票全件から再抽出する',
}
const approve = { approve: true, reason: '先行票の根拠', risk: '', directive: '' }
const participants = [
  '分析担当',
  '業務デザイナー',
  '組織デザイナー',
  '接続設計担当',
  ...Object.keys(boardNames),
]
const charter = makeNarrative(labScenario.principles, 1)
type Task = {
  担当: HostedPost
  審議資料: {
    審議回: number
    改善指示: unknown[]
    前回案?: { 方針: string }
    接続設計?: string
  }
  出力形式の補正?: string
}

function response({ 担当, 審議資料: { 審議回 } }: Task) {
  switch (担当) {
    case '分析担当':
      return { analysis: '原票が共通で転記が重複している。' }
    case '業務デザイナー':
      return {
        strategy: 'merge',
        design: '案内作成と確認を別の担当にする。',
        jobs: [
          {
            title: '出荷予定変更の案内',
            instructions: ['遅延分の案内案を作成', 審議回 === 1 ? '原票と照合する' : hold.directive],
          },
        ],
      }
    case '組織デザイナー':
      return {
        staffing: '作成・照合を独立させる。',
        staff: {
          step_1: { role: '案内編集', name: 'AIヒナ' },
          step_2: { role: '案内検証', name: 'AIユウ' },
        },
      }
    case '接続設計担当':
      return { connection: '原票と直前の出力を手渡しする。' }
    default:
      return 担当 === 'CFO' && 審議回 === 1 ? hold : approve
  }
}

function fixture(
  reply: (task: Task) => string | Promise<string>,
  model?: string,
  observe?: (label: string) => void,
) {
  const controller = new AbortController()
  const registry = new Map<string, string>()
  const resolve: ResolveEmployee = async (role) => {
    const employeeId = registry.get(role) ?? crypto.randomUUID()
    registry.set(role, employeeId)
    return { employeeId, agent: { name: agentNameFor(employeeId), revision: 1 } }
  }
  const rounds: LabRound[] = []
  const progress: string[] = []
  const calls: Task[] = []
  const infer: LabInfer = async (system, input, schema) => {
    const task = JSON.parse(input)
    calls.push(task)
    assert.ok(system.includes(vivantPurpose))
    assert.equal(schema.additionalProperties, false)
    assert.doesNotMatch(input, /非公開の|先行票の根拠|不正な回答の内容/)
    const evidence = task.判断資料
    assert.equal(evidence.原票版SHA256, orderDigest(labScenario))
    assert.deepEqual(evidence.原票, labScenario.orders)
    assert.deepEqual(evidence.既存の委託業務, labScenario.jobs)
    assert.deepEqual(evidence.今回の実測, before.metrics)
    assert.equal(evidence.現行の実行記録[0][0].出力, '現行の抽出記録')
    assert.equal(evidence.完了条件, contract)
    assert.match(evidence.仕組み上の制約.工程, /差し戻し・再実行機能はない/)
    assert.match(evidence.仕組み上の制約.停止, /提出停止.*両工程/)
    assert.match(evidence.仕組み上の制約.原票版, /業務の実行担当には渡さない/)
    assert.match(
      evidence.仕組み上の制約.配置,
      /複製した試行用台帳.*元の社員IDを引き継ぎ.*新規採用にだけ社員IDを発行.*検査合格後/,
    )
    assert.doesNotMatch(input, /現行IDを流用せず|旧社員は参加せず/)
    const role = task.担当
    if (isBoardRole(role)) {
      assert.equal(task.行動指針, charter.principles[role])
      assert.equal(task.審議資料.接続設計, '原票と直前の出力を手渡しする。')
    }
    return reply(task)
  }
  const review = createLabReview(
    labScenario,
    infer,
    controller.signal,
    (label) => {
      progress.push(label)
      observe?.(label)
    },
    (round) => rounds.push(round),
    model,
  )
  return { controller, rounds, progress, calls, registry, run: () => review(resolve, before) }
}

test(
  '役員5人を順に起動して並行審議し、応答が逆順でも担当者・社員ID・モデルを投票順と対応させる',
  { timeout: 15000 },
  async (t) => {
    const waiting: (() => void)[] = []
    const finished: string[] = []
    const f = fixture(async (task) => {
      if (!isBoardRole(task.担当)) return JSON.stringify(response(task))
      await new Promise<void>((done) => {
        waiting.push(done)
        if (waiting.length === 5)
          queueMicrotask(() => {
            for (const release of [...waiting].reverse()) release()
          })
      })
      finished.push(task.担当)
      return JSON.stringify(approve)
    }, '検証用の指定モデル')
    t.after(() => f.controller.abort())
    const [round] = await f.run()
    assert.deepEqual(
      f.calls.map((c) => c.担当),
      participants,
    )
    assert.deepEqual(finished, Object.keys(boardNames).reverse())
    assert.deepEqual(
      round.agents?.map((a) => a.role),
      participants,
    )
    assert.ok(round.agents?.every((a) => a.model === '検証用の指定モデル'))
    assert.deepEqual(
      round.votes.map((v) => [v.role, v.employeeId]),
      round.agents?.slice(-5).map((a) => [a.role, a.employeeId]),
    )
  },
)

test('再審議の形式異常を当該担当が同一セッション内で1回ずつ補正し、当初の保留と改善後の票を別々に保存する', async () => {
  const f = fixture((task) => {
    if (task.審議資料.審議回 === 2 && !task.出力形式の補正) {
      if (task.担当 === '分析担当') return 'JSON欠落・不正な回答の内容'
      if (task.担当 === '業務デザイナー')
        return JSON.stringify({ ...response(task), design: '不正な回答の内容\u0000' })
      if (task.担当 === '組織デザイナー')
        return JSON.stringify({ ...response(task), employeeId: '不正な回答の内容' })
      if (task.担当 === 'CFO') return JSON.stringify({ ...approve, risk: '不正な回答の内容' })
    }
    return JSON.stringify(response(task))
  })
  const rounds = await f.run()
  assert.equal(rounds.length, 2)
  assert.deepEqual(f.rounds, rounds)
  assert.equal(f.registry.size, participants.length)
  const repairs = f.calls.filter((c) => c.出力形式の補正)
  assert.deepEqual(
    repairs.map((c) => c.担当),
    ['分析担当', '業務デザイナー', '組織デザイナー', 'CFO'],
  )
  assert.match(repairs[0].出力形式の補正!, /JSON/)
  assert.match(repairs[1].出力形式の補正!, /design.*有効な文字列/)
  assert.match(repairs[2].出力形式の補正!, /指定外/)
  assert.match(repairs[3].出力形式の補正!, /risk.*directive/)
  assert.equal(f.progress.filter((label) => label.includes('応答形式を修正中')).length, repairs.length)
  assert.equal(f.calls.length, 2 * participants.length + repairs.length)
  for (const { 審議資料: agenda } of f.calls) {
    if (agenda.審議回 === 1) assert.deepEqual(agenda.改善指示, [])
    else {
      assert.equal(agenda.前回案?.方針, 'merge')
      assert.deepEqual(agenda.改善指示, [
        { 審議回: 1, role: 'CFO', reason: hold.reason, risk: hold.risk, directive: hold.directive },
      ])
    }
  }
  const sessions = new Set<string>()
  for (const round of rounds) {
    assert.ok(round.agents)
    assert.deepEqual(
      round.agents.map((a) => a.role),
      participants,
    )
    assert.deepEqual(
      round.votes.map((v) => v.role),
      Object.keys(boardNames),
    )
    for (const a of round.agents) {
      assert.equal(a.employeeId, f.registry.get(a.role))
      assert.equal(a.name, hostedPosts[a.role as HostedPost])
      assert.equal(a.model, 'GPT-6.1 Sol')
      assert.equal(a.runtime?.name, 'Microsoft Agent Framework')
      assert.ok(a.runtime.sessionId)
      sessions.add(a.runtime.sessionId)
      assert.equal(a.state, 'released')
      assert.equal(a.outcome, 'completed')
      const repaired = round.number === 2 && repairs.some((r) => r.担当 === a.role)
      assert.equal(a.turns, repaired ? 2 : 1)
    }
    for (const vote of round.votes) {
      assert.equal(vote.name, boardNames[vote.role])
      assert.equal(vote.employeeId, f.registry.get(vote.role))
      assert.equal(vote.revision, 1)
      assert.equal(vote.approve, round.number === 2 || vote.role !== 'CFO')
    }
  }
  assert.equal(sessions.size, 2 * participants.length)
  assert.equal(rounds[0].votes.find((v) => !v.approve)?.directive, hold.directive)
  assert.equal(rounds[1].proposal.steps.at(-1)?.instruction, hold.directive)
  assert.equal(rounds[1].proposal.steps.at(-1)?.name, 'AIユウ')
  f.rounds[0].votes.length = 0
  f.rounds[0].agents!.length = 0
  assert.equal(rounds[0].votes.length, 5)
  assert.equal(rounds[0].agents?.length, participants.length)
})

test(
  '再審議の失敗席を明示し、進行中の応答を回収しても追加の補正や第2回の採決は行わない',
  // Two rounds start twice as many real MAF processes as the single-round test.
  { timeout: 2 * 15000 },
  async (t) => {
    let finalSeat!: () => void
    const allStarted = new Promise<void>((done) => {
      finalSeat = done
    })
    let halted!: () => void
    const stop = new Promise<void>((done) => {
      halted = done
    })
    let consumed = false
    const f = fixture(
      async (task) => {
        if (task.審議資料.審議回 === 2 && task.担当 === 'CTO') {
          await allStarted
          return JSON.stringify({ ...hold, directive: '' })
        }
        if (task.審議資料.審議回 === 2 && task.担当 === 'CRO') {
          finalSeat()
          await stop
          consumed = true
          return 'not json'
        }
        return JSON.stringify(response(task))
      },
      undefined,
      (label) => {
        if (label.includes('審議中断')) halted()
      },
    )
    t.after(() => f.controller.abort())
    await assert.rejects(f.run(), { code: 'ballot' })
    assert.equal(consumed, true)
    assert.match(f.progress.at(-1)!, /第2回.*AIレン（CTO）.*審議中断/)
    assert.equal(f.rounds.length, 1)
    assert.equal(f.rounds[0].votes.find((v) => !v.approve)?.role, 'CFO')
    const second = f.calls.filter((c) => c.審議資料.審議回 === 2)
    assert.deepEqual(
      second.map((c) => c.担当),
      [...participants, 'CTO'],
    )
    assert.match(second.at(-1)?.出力形式の補正 ?? '', /改善要求/)
  },
)

test('JSONの破損と項目不備は1回補正しても直らなければ区別して終了する', async () => {
  const invalid = fixture(() => 'not json')
  await assert.rejects(invalid.run(), SyntaxError)
  const forged = fixture(() => JSON.stringify({ analysis: '分析', employeeId: '偽の社員' }))
  await assert.rejects(forged.run(), { code: 'shape' })
  for (const f of [invalid, forged]) {
    assert.deepEqual(
      f.calls.map((c) => c.担当),
      ['分析担当', '分析担当'],
    )
    assert.deepEqual(f.rounds, [])
  }
})

test('モデル通信の失敗時には出力の補正も投票も行わない', async () => {
  const f = fixture(() => {
    throw new Error('通信失敗')
  })
  await assert.rejects(f.run())
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.rounds, [])
})

test('中止後は形式が不正でも補正や次の担当を起動しない', async () => {
  const f = fixture(() => {
    f.controller.abort()
    return 'not json'
  })
  await assert.rejects(f.run(), { name: 'AbortError' })
  assert.equal(f.progress.length, 1)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.rounds, [])
})

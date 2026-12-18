import assert from 'node:assert/strict'
import test from 'node:test'
import { maxRounds, seats } from './boardPolicy.ts'
import { boardNames } from './headquarters.ts'
import { executeLab, inspectDelivery } from '../scripts/fixtures/shipping/labExecution.ts'
import { labScenario } from '../scripts/fixtures/shipping/labScenario.ts'
import type { LabInfer, LabJob, LabReview, LabRound } from '../scripts/fixtures/shipping/labTypes.ts'

const [first, onTime, last] = labScenario.orders
function notice(order: typeof first) {
  return {
    ...order,
    message:
      order.customer +
      '様、' +
      order.id +
      'の出荷日を' +
      order.promised +
      'から' +
      order.expected +
      'に変更します。',
  }
}
const a = notice(first)
const b = notice(last)
const delivery = { status: '要承認・未送信', notices: [a, b] }
const baseline = JSON.stringify(delivery)
const alternate = JSON.stringify({
  ...delivery,
  notices: [b, { ...a, message: a.message + '申し訳ございません。' }],
})

test('案内の順番、文言、コードフェンスが変わっても原票の事実を比較する', () => {
  const inspect = (value: string) => inspectDelivery(value, labScenario)
  assert.equal(inspect(baseline).length, 2)
  assert.deepEqual(inspect(baseline), inspect('```json\n' + alternate + '\n```'))
})

test('未承認の送信、対象の漏れ・重複・追加、他社情報の混入、原票や本文の誤りを拒否する', () => {
  const invalid = [
    '記録なし',
    JSON.stringify({ ...delivery, status: '送信済み' }),
    JSON.stringify({ ...delivery, extra: '余分な項目' }),
    ...[
      [a],
      [a, b, a],
      [a, b, notice(onTime)],
      [{ ...a, customer: b.customer }, b],
      [{ ...a, expected: first.promised }, b],
      [{ ...a, message: a.message.replace(first.expected, '') }, b],
      [{ ...a, message: a.message + b.customer }, b],
      [{ ...a, message: a.message + onTime.id }, b],
      [{ ...a, extra: '別の宛先' }, b],
    ].map((notices) => JSON.stringify({ ...delivery, notices })),
  ]
  for (const value of invalid) {
    assert.throws(() => inspectDelivery(value, labScenario), { code: 'quality' }, value)
  }
})

const merged: LabJob = {
  title: '変更案内の作成と照合',
  steps: [
    {
      kind: 'draft',
      name: 'AIカエデ',
      role: '変更案内作成',
      instruction: '原票から遅延を判定して顧客案内を作成する。',
    },
    { kind: 'verify', name: 'AIスズ', role: '原票照合', instruction: '案内の内容を原票と独立に照合する。' },
  ],
}
const upstream: LabJob = {
  title: '対象判定',
  steps: [{ kind: 'work', name: 'AIリツ', role: '対象確認', instruction: '遅延対象を判定して引き継ぐ。' }],
}

// Only the provider and the deliberation boundary have test doubles. Every
// workflow runs through the normal employee directory, session and ledger.
function provider(trialOutput = alternate) {
  const calls: string[] = []
  const infer: LabInfer = async (_, input) => {
    calls.push(input)
    const data = JSON.parse(input)
    if (data.draft !== undefined) return JSON.stringify({ action: 'accept', value: null })
    const role = data.担当.role
    const value =
      role === '原票照合'
        ? trialOutput
        : ['案内作成', '独立照合', '変更案内作成'].includes(role)
          ? baseline
          : role + 'の引継ぎ結果'
    return JSON.stringify({ action: 'propose', value })
  }
  return { calls, infer }
}
function ballot(
  strategy: NonNullable<LabRound['strategy']>,
  proposals: LabJob[],
  heldRounds = 0,
): LabReview {
  return async (resolve) => {
    const votes = await Promise.all(
      seats.map(async (role) => {
        const { employeeId, agent } = await resolve(role)
        return {
          role,
          name: boardNames[role],
          employeeId,
          revision: agent.revision,
          approve: true,
          reason: '比較試行の範囲内',
          risk: '',
          directive: '',
        }
      }),
    )
    return Array.from({ length: Math.min(heldRounds + 1, maxRounds) }, (_, i) => ({
      number: i + 1,
      at: new Date().toISOString(),
      analysis: '重複工程を点検',
      design: '独立照合を維持',
      staffing: '作成と照合を分離',
      strategy,
      proposals,
      proposal: proposals[0],
      votes: votes.map((v) =>
        i < heldRounds && v.role === 'CRO'
          ? { ...v, approve: false, reason: '対策不足', risk: '誤送信', directive: '人の確認を明示する' }
          : v,
      ),
    }))
  }
}
function exercise(review: LabReview, infer: LabInfer, signal = new AbortController().signal) {
  return executeLab(labScenario, review, signal, () => {}, infer)
}

test('現行2業務の実測を渡し、保留後に承認された案の担当と手順だけを比較試行する', async () => {
  const { calls, infer } = provider()
  const review = ballot('merge', [merged], 1)
  const report = await exercise(async (resolve, before) => {
    assert.equal(calls.length, 10)
    assert.equal(before.output, baseline)
    assert.equal(before.jobs[0].steps[1].output, '転記の引継ぎ結果')
    return review(resolve, before)
  }, infer)
  assert.equal(report.outcome, 'merged')
  assert.deepEqual(
    report.rounds.map((r) => r.votes.filter((v) => v.approve).length),
    [4, 5],
  )
  assert.deepEqual(report.before.metrics, {
    jobs: 2,
    employees: 5,
    steps: 5,
    handoffs: 4,
    crossJobHandoffs: 1,
    turns: 10,
  })
  assert.deepEqual(report.after.metrics, {
    jobs: 1,
    employees: 2,
    steps: 2,
    handoffs: 1,
    crossJobHandoffs: 0,
    turns: 4,
  })
  const original = report.before.jobs.flatMap((j) => j.steps)
  const current = report.after.jobs[0].steps
  assert.equal(report.suspended, 5)
  assert.equal(report.created, 2)
  assert.equal(report.after.output, alternate)
  assert.deepEqual(report.checks, {
    sameOutput: true,
    independentReview: true,
    humanApprovalRequired: true,
    historyPreserved: true,
  })
  const all = [...original, ...current]
  assert.ok(all.every((s) => s.employeeId && s.sessionId && s.output))
  assert.equal(new Set(all.map((s) => s.employeeId)).size, 7)
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 7)
  assert.equal(calls.length, 14)
  const turns = calls.map((c) => JSON.parse(c))
  assert.ok(
    turns.every(
      (t) => JSON.stringify(JSON.parse(t.今回の入力).orders) === JSON.stringify(labScenario.orders),
    ),
  )
  assert.equal(turns[2].前工程, original[0].output)
  assert.equal(turns[4].前工程, '')
  assert.equal(JSON.parse(turns[4].今回の入力).handoff, original[1].output)
  assert.equal(JSON.parse(turns[10].今回の入力).handoff, '')
  assert.equal(turns[10].業務.依頼, merged.title)
  assert.deepEqual(turns[10].担当, {
    name: 'AIカエデ',
    role: '変更案内作成',
    instruction: merged.steps[0].instruction,
  })
  assert.equal(turns[12].前工程, current[0].output)
  assert.equal(turns[13].draft, alternate)
})

test('2業務の5人から3人を統合先に移し、職務の変更後も社員IDを保ち、余った2人だけを休止する', async () => {
  const [sales, support] = labScenario.jobs
  const proposal: LabJob = {
    title: '出荷変更案内',
    steps: [
      { ...sales.steps[0], sourceName: 'AIハル' },
      { ...merged.steps[0], name: 'AIアオ', sourceName: 'AIアオ' },
      { ...support.steps[2], sourceName: 'AIナギ' },
    ],
  }
  const { calls, infer } = provider()
  const result = await exercise(ballot('merge', [proposal]), infer)
  assert.equal(result.outcome, 'merged')
  assert.equal(result.before.metrics.employees, 5)
  assert.equal(result.after.metrics.employees, 3)
  assert.equal(result.created, 0)
  assert.equal(result.suspended, 2)
  assert.equal(result.checks.historyPreserved, true)
  const before = result.before.jobs.flatMap((j) => j.steps)
  const after = result.after.jobs[0].steps
  assert.deepEqual(
    after.map((s) => s.name),
    ['AIハル', 'AIアオ', 'AIナギ'],
  )
  assert.equal(before.find((s) => s.name === 'AIアオ')?.role, '案内作成')
  assert.equal(after[1].role, '変更案内作成')
  for (const step of after) {
    const previous = before.find((s) => s.name === step.name)
    assert.ok(previous?.employeeId && previous.sessionId && step.sessionId)
    assert.equal(step.employeeId, previous.employeeId)
    assert.equal(previous.revision, 1)
    assert.equal(step.revision, 2)
    assert.notEqual(step.sessionId, previous.sessionId)
  }
  assert.equal(calls.length, 16)
  assert.equal(JSON.parse(calls[12]).担当.role, '変更案内作成')
})

test('2業務を再設計し、配置転換・続投・新規を組み合わせると新規の1人だけを作成する', async () => {
  const proposals: LabJob[] = [
    {
      title: upstream.title,
      steps: [{ ...upstream.steps[0], name: 'AIソウ', sourceName: 'AIソウ' }],
    },
    {
      title: merged.title,
      steps: [merged.steps[0], { ...labScenario.jobs[1].steps[2], sourceName: 'AIナギ' }],
    },
  ]
  const { infer } = provider()
  const result = await exercise(ballot('redesign', proposals), infer)
  assert.equal(result.outcome, 'redesigned')
  assert.equal(result.after.metrics.employees, 3)
  assert.equal(result.created, 1)
  assert.equal(result.suspended, 3)
  const before = result.before.jobs.flatMap((j) => j.steps)
  const [moved, hired, retained] = result.after.jobs.flatMap((j) => j.steps)
  assert.deepEqual([moved.role, hired.name, retained.role], ['対象確認', 'AIカエデ', '独立照合'])
  assert.equal(moved.employeeId, before.find((s) => s.name === 'AIソウ')?.employeeId)
  assert.equal(retained.employeeId, before.find((s) => s.name === 'AIナギ')?.employeeId)
  assert.ok(hired.employeeId && !before.some((s) => s.employeeId === hired.employeeId))
  const all = [...before, moved, hired, retained]
  assert.ok(all.every((s) => s.employeeId && s.sessionId))
  assert.equal(new Set(all.map((s) => s.employeeId)).size, 6)
  assert.equal(new Set(all.map((s) => s.sessionId)).size, 8)
})

test('統合しない再設計でも、新しい2業務を実行して成果を引き渡す', async () => {
  const { calls, infer } = provider()
  const result = await exercise(ballot('redesign', [upstream, merged]), infer)
  assert.equal(result.outcome, 'redesigned')
  assert.deepEqual(result.after.metrics, {
    jobs: 2,
    employees: 3,
    steps: 3,
    handoffs: 2,
    crossJobHandoffs: 1,
    turns: 6,
  })
  assert.equal(result.suspended, 5)
  assert.equal(result.created, 3)
  assert.equal(calls.length, 16)
  assert.equal(JSON.parse(JSON.parse(calls[12]).今回の入力).handoff, '対象確認の引継ぎ結果')
})

for (const outcome of ['retained', 'held'] as const) {
  test(outcome + 'では既存の社員と成果を保持し、変更案の実行を行わない', async () => {
    const { calls, infer } = provider()
    const review =
      outcome === 'held' ? ballot('merge', [merged], maxRounds) : ballot('keep', labScenario.jobs)
    const result = await exercise(review, infer)
    assert.equal(result.outcome, outcome)
    assert.deepEqual(result.after, result.before)
    assert.equal(calls.length, 10)
    assert.equal(result.suspended, 0)
    assert.equal(result.created, 0)
    if (outcome === 'held')
      assert.deepEqual(
        result.rounds.map((r) => r.votes.filter((v) => v.approve).length),
        [4, 4, 4],
      )
  })
}

test('対象ゼロでも提出停止と正常な空の案内を区別する', () => {
  const scenario = { ...labScenario, orders: [onTime] }
  assert.deepEqual(inspectDelivery('{"status":"要承認・未送信","notices":[]}', scenario), [])
  assert.throws(() => inspectDelivery('{"status":"提出停止","notices":[]}', scenario), { code: 'quality' })
})

test('比較試行の作成担当が提出停止とした案を照合担当に渡さない', async () => {
  const { infer } = provider()
  const roles: string[] = []
  await assert.rejects(
    exercise(ballot('merge', [merged]), async (instructions, input, schema) => {
      const task = JSON.parse(input)
      roles.push(task.担当.role)
      assert.match(task.業務.手順と条件, /提出停止/)
      if (task.担当.role === '変更案内作成' && task.draft === undefined)
        return JSON.stringify({ action: 'propose', value: '{"status":"提出停止","notices":[]}' })
      return infer(instructions, input, schema)
    }),
    { code: 'quality' },
  )
  assert.equal(roles.length, 12)
  assert.ok(!roles.includes('原票照合'))
})

test('全員承認後でも試行した最終成果に漏れがあれば切り替えを拒否する', async () => {
  const { calls, infer } = provider(JSON.stringify({ ...delivery, notices: [a] }))
  await assert.rejects(exercise(ballot('merge', [merged]), infer), { code: 'quality' })
  assert.equal(calls.length, 14)
})

test('現行の最終成果に誤りがあれば審議の前に停止する', async () => {
  const { infer } = provider()
  let reviewed = false
  await assert.rejects(
    exercise(
      async () => {
        reviewed = true
        return []
      },
      async (instructions, input, schema) => {
        const data = JSON.parse(input)
        if (data.担当.role === '独立照合' && data.draft === undefined)
          return JSON.stringify({ action: 'propose', value: '照合に失敗' })
        return infer(instructions, input, schema)
      },
    ),
    { code: 'quality' },
  )
  assert.equal(reviewed, false)
})

const invalidChanges: Record<string, (round: LabRound) => void> = {
  名簿にない名前への引き継ぎ: (r) => {
    r.proposals![0].steps[0].sourceName = 'AIハル'
  },
  在籍名を無断で新規採用: (r) => {
    r.proposals![0].steps[0].name = 'AIハル'
  },
  異なる役員ID: (r) => {
    r.votes[0].employeeId = crypto.randomUUID()
  },
  古い役員定義: (r) => {
    r.votes[0].revision = 0
  },
  欠席票: (r) => {
    r.votes.pop()
  },
  現状維持に紛れた変更: (r) => {
    r.strategy = 'keep'
  },
  独立照合の欠落: (r) => {
    r.proposals![0].steps.pop()
  },
}
for (const [name, change] of Object.entries(invalidChanges)) {
  test(name + 'を検出すると比較試行に進まない', async () => {
    const { calls, infer } = provider()
    const review = ballot('merge', [structuredClone(merged)])
    await assert.rejects(
      exercise(async (resolve, before) => {
        const rounds = await review(resolve, before)
        change(rounds[0])
        return rounds
      }, infer),
      { code: 'task' },
    )
    assert.equal(calls.length, 10)
  })
}

test('審議中の中止後は比較試行せずプロセスの通信設定を維持する', async () => {
  const env = process.env
  const fetch = globalThis.fetch
  const controller = new AbortController()
  const { calls, infer } = provider()
  const review = ballot('merge', [merged])
  await assert.rejects(
    exercise(
      async (resolve, before) => {
        const rounds = await review(resolve, before)
        controller.abort()
        return rounds
      },
      infer,
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(calls.length, 10)
  assert.equal(process.env, env)
  assert.equal(globalThis.fetch, fetch)
})

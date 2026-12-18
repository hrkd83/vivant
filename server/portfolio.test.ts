import assert from 'node:assert/strict'
import test from 'node:test'
import { agentNameFor } from './agentTypes.ts'
import { runBoardAgent, type BoardAsk } from './boardAgent.ts'
import { seats } from './boardPolicy.ts'
import { type HostedPost } from './headquarters.ts'
import { LabError, type LabJob, type LabRound } from './labTypes.ts'
import { reviewPortfolio } from './portfolio.ts'

const initial: LabJob[] = [
  { title: '窓口', steps: [{ role: '受付', name: 'AIノア', instruction: '受付の記録をまとめる' }] },
  {
    title: '相談記録',
    steps: [
      { role: '記録作成', name: 'AIユミ', instruction: '相談の要点を整理する', kind: 'draft' },
      { role: '検証', name: 'AIユウ', instruction: '元の記録と照合する', kind: 'verify' },
    ],
  },
]
const hold = {
  approve: false,
  reason: '処理の負担が大きい',
  risk: '転記時に漏れが生じる',
  directive: '入力の渡し方を変える',
}
const yes = { approve: true, reason: '独立した照合を維持', risk: '', directive: '' }
const owner = { role: '相談分類', name: 'AIスズ' }
const others = { role: '相談報告', name: 'AIハク' }
const audit = { role: '相談記録審査', name: 'AIアイ' }
const unified = {
  strategy: 'merge',
  design: '業務をまとめる',
  jobs: [
    {
      title: '相談対応',
      instructions: ['問合せ種別ごとに相談を分類', '相談者ごとに要点を作成', '原資料との一致を検証'],
    },
  ],
}
const split = {
  strategy: 'redesign',
  design: '旧手順を廃止して別の2業務へ',
  jobs: [
    { title: '受付管理', instructions: ['件数を分類'] },
    { title: '記録管理', instructions: ['根拠付きの案を作成', '原資料と独立して照合'] },
  ],
}
type Agenda = {
  審議回: number
  前回案?: { 方針: string }
  改善指示: unknown[]
  方針?: string
  決議案?: LabJob[]
  在籍者?: { 氏名: string; 業務: string; 職務: string }[]
  配置内訳?: {
    氏名: string
    区分: string
    現行?: { 業務: string; 職務: string }
    提案?: { 業務: string; 職務: string }
  }[]
  組織設計?: string
}
function answer(role: HostedPost, data: Agenda) {
  if (role === '分析担当') return { analysis: '転記のミスが増えた' }
  if (role === '業務デザイナー') return unified
  if (role === '組織デザイナー') {
    if (data.方針 === 'keep') return { staffing: '今の担当を維持する' }
    return {
      staffing: '最終照合を別の担当に任せる',
      staff: { step_1: owner, step_2: data.方針 === 'merge' ? owner : others, step_3: audit },
    }
  }
  if (role === '接続設計担当') return { connection: '手渡し、出力を順番に受け渡す' }
  return yes
}
function fixture(respond: (role: HostedPost, data: Agenda) => unknown = answer) {
  const calls: { role: HostedPost; data: Agenda }[] = []
  const recorded: LabRound[] = []
  const controller = new AbortController()
  const ask: BoardAsk = async (role, _mission, data, schema, parse) => {
    assert.equal(schema.additionalProperties, false)
    calls.push({ role, data: data as Agenda })
    return { employeeId: 'employee-' + role, revision: 1, value: parse(respond(role, data as Agenda)) }
  }
  const run = (runner = ask) => reviewPortfolio(runner, initial, controller.signal, (r) => recorded.push(r))
  return { controller, ask, run, calls, recorded }
}

test('業務横断の議案を実際の担当に分ける。組織担当が兼務と専任の新職務を決め、5席の投票を互いに切り離す', async () => {
  const { run, recorded, calls } = fixture()
  const [round] = await run()
  assert.equal(round.strategy, 'merge')
  assert.equal(round.proposals?.length, 1)
  assert.deepEqual(
    round.proposal.steps.map((s) => s.kind),
    ['work', 'draft', 'verify'],
  )
  assert.deepEqual(
    round.proposal.steps.map((s) => s.name),
    [owner.name, owner.name, audit.name],
  )
  assert.deepEqual(
    round.proposal.steps.map((s) => s.instruction),
    unified.jobs[0].instructions,
  )
  assert.deepEqual(
    calls.map((c) => c.role),
    ['分析担当', '業務デザイナー', '組織デザイナー', '接続設計担当', ...seats],
  )
  for (const { data } of calls.slice(-5)) {
    assert.deepEqual(data.決議案, round.proposals)
    assert.doesNotMatch(JSON.stringify(data), /独立した照合を維持|employee-/)
  }
  recorded[0].proposal.steps.length = 0
  assert.equal(round.proposal.steps.length, 3)
})

test('初回の保留を受け、統合せず別の2業務に変更する案を再審議できる', async () => {
  const { run, calls } = fixture((role, data) => {
    if (role === 'CFO' && data.審議回 === 1) return hold
    if (role === '業務デザイナー' && data.審議回 === 2) return split
    return answer(role, data)
  })
  const rounds = await run()
  assert.deepEqual(
    rounds.map((r) => r.strategy),
    ['merge', 'redesign'],
  )
  assert.equal(calls.length, 18)
  for (const { data } of calls.slice(9)) {
    assert.equal(data.前回案?.方針, 'merge')
    assert.deepEqual(data.改善指示, [
      { 審議回: 1, role: 'CFO', reason: hold.reason, risk: hold.risk, directive: hold.directive },
    ])
  }
  assert.deepEqual(
    rounds[1].proposals?.map((j) => j.steps.length),
    [1, 2],
  )
  assert.deepEqual(
    rounds[1].votes.map((v) => v.employeeId),
    rounds[0].votes.map((v) => v.employeeId),
  )
  assert.ok(rounds[1].votes.every((v) => v.approve))
})

test('現状維持の案も全席が判断し、架空の新任者を追加しない', async () => {
  const { run, calls } = fixture((role, data) =>
    role === '業務デザイナー'
      ? { strategy: 'keep', design: '変更効果が小さい', jobs: [] }
      : answer(role, data),
  )
  const [round] = await run()
  assert.equal(round.strategy, 'keep')
  assert.deepEqual(round.proposals, initial)
  assert.deepEqual(
    calls.at(-1)?.data.配置内訳?.map((p) => p.区分),
    ['続投', '続投', '続投'],
  )
  assert.equal(round.votes.filter((v) => v.approve).length, 5)
})

test('在籍者の業務間異動、続投、休止と新規採用を組織担当が選び、5席に配置理由と変更前後の職務を伝える', async () => {
  const staffing =
    'AIユミは相談記録の経験を活かして分類へ異動。AIユウは独立確認を継続。複雑な集計を担うAIハクを新設し、受付統合で余るAIノアは休止。'
  const { run, calls } = fixture((role, data) => {
    if (role === '業務デザイナー') return split
    if (role === '組織デザイナー')
      return {
        staffing,
        staff: {
          step_1: { name: 'AIユミ', role: '相談分類' },
          step_2: others,
          step_3: { name: 'AIユウ', role: '検 証担当' },
        },
      }
    return answer(role, data)
  })
  const [round] = await run()
  const people = calls.find((c) => c.role === '組織デザイナー')?.data.在籍者
  assert.deepEqual(
    people?.map((p) => p.氏名),
    ['AIノア', 'AIユミ', 'AIユウ'],
  )
  const steps = round.proposals!.flatMap((job) => job.steps)
  assert.deepEqual(
    steps.map((s) => [s.name, s.role, s.sourceName]),
    [
      ['AIユミ', '相談分類', 'AIユミ'],
      ['AIハク', '相談報告', undefined],
      ['AIユウ', '検証', 'AIユウ'],
    ],
  )
  assert.ok(!Object.hasOwn(steps[1], 'sourceName'))
  for (const { data } of calls.slice(-5)) {
    assert.equal(data.組織設計, staffing)
    assert.deepEqual(
      data.配置内訳?.map((p) => [p.氏名, p.区分]),
      [
        ['AIノア', '休止'],
        ['AIユミ', '異動'],
        ['AIユウ', '続投'],
        ['AIハク', '新規'],
      ],
    )
    const moved = data.配置内訳?.find((p) => p.氏名 === 'AIユミ')
    assert.deepEqual(moved?.現行, { 業務: '相談記録', 職務: '記録作成' })
    assert.deepEqual(moved?.提案, { 業務: '受付管理', 職務: '相談分類' })
  }
})

test('新規採用なしの統合と再審議が可能。同じ職務を兼務する在籍者、別の在籍者による最終照合を維持する', async () => {
  const { run, calls } = fixture((role, data) => {
    if (role === '組織デザイナー')
      return {
        staffing: 'AIユミが分類と記録作成を兼務しAIユウの独立確認を保つ。AIノアは受付統合のため休止。',
        staff: {
          step_1: { name: 'AIユミ', role: '記録作成担当者' },
          step_2: { name: 'AIユミ', role: '記録作成' },
          step_3: { name: 'AIユウ', role: '検証' },
        },
      }
    if (role === 'CTO' && data.審議回 === 1) return hold
    return answer(role, data)
  })
  const rounds = await run()
  assert.equal(rounds.length, 2)
  assert.deepEqual(rounds[1].proposals, rounds[0].proposals)
  assert.deepEqual(
    rounds[0].proposal.steps.map((s) => [s.role, s.sourceName]),
    [
      ['記録作成', 'AIユミ'],
      ['記録作成', 'AIユミ'],
      ['検証', 'AIユウ'],
    ],
  )
  assert.deepEqual(
    calls.at(-1)?.data.配置内訳?.map((p) => p.区分),
    ['休止', '続投', '続投'],
  )
})

test('在籍者も作成と最終照合は兼務できない。別名での同一職務兼務とモデル指定の移管元も拒否する', async () => {
  const incumbent = { name: 'AIノア', role: '受付' }
  for (const staff of [
    { step_1: incumbent, step_2: others, step_3: { name: 'AIノア', role: '照合' } },
    { step_1: incumbent, step_2: { name: 'AIユミ', role: '受付担当者' }, step_3: audit },
    { step_1: incumbent, step_2: { ...others, sourceName: 'AIユミ' }, step_3: audit },
  ]) {
    const { run, recorded } = fixture((role, data) =>
      role === '組織デザイナー' ? { staffing: '配置案', staff } : answer(role, data),
    )
    await assert.rejects(run(), { code: 'shape' })
    assert.equal(recorded.length, 0)
  }
})

test('合意できないときは3回で終了。保留票を勝手に承認に変えない', async () => {
  const { run, calls } = fixture((role, data) => (role === 'CTO' ? hold : answer(role, data)))
  const rounds = await run()
  assert.equal(rounds.length, 3)
  assert.equal(calls.length, 27)
  assert.ok(rounds.every((r) => r.votes.filter((v) => !v.approve).length === 1))
})

test('形式補正では項目不足や不正な文字を含む票でも初回の賛否の反転を拒否する', async () => {
  for (const [first, replacement] of [
    [{ ...hold, directive: '' }, yes],
    [{ approve: false }, yes],
    [{ ...yes, reason: '不可\u0000' }, hold],
  ] as const) {
    const { run, ask, recorded } = fixture((role, data) =>
      role === 'CFO' ? replacement : answer(role, data),
    )
    const review = run(async (role, mission, data, schema, parse) => {
      if (role === 'CFO') assert.throws(() => parse(first), new RegExp('approve=' + first.approve))
      return ask(role, mission, data, schema, parse)
    })
    await assert.rejects(review, { code: 'ballot', message: /初回の賛否/ })
    assert.equal(recorded.length, 0)
  }
})

test('票の補正は同じ回の同じ役員だけに適用し、文字列の賛否を真偽値とはみなさない', async () => {
  const { run, ask } = fixture((role, data) =>
    role === 'CFO' && data.審議回 === 1 ? hold : answer(role, data),
  )
  const rounds = await run(async (role, mission, data, schema, parse) => {
    if (role === 'CFO' && (data as Agenda).審議回 === 1)
      assert.throws(() => parse({ ...hold, directive: '' }), /approve=false/)
    if (role === 'CRO')
      assert.throws(
        () => parse({ ...yes, approve: 'false' }),
        (e) => e instanceof LabError && e.code === 'ballot' && !e.message.includes('approve='),
      )
    return ask(role, mission, data, schema, parse)
  })
  assert.deepEqual(
    rounds.map((r) => r.votes.filter((v) => !v.approve).map((v) => v.role)),
    [['CFO'], []],
  )
})

test('架空の承認者、自己照合、担当の重複、不正な提案、根拠のない保留は有効な投票にならない', async () => {
  const bad: (readonly [HostedPost, unknown])[] = [
    ['CEO', { ...yes, employeeId: 'forged' }],
    ['CRO', { ...hold, directive: '' }],
    ['業務デザイナー', { ...split, strategy: 'merge' }],
    ['業務デザイナー', { ...unified, jobs: [{ title: '案', instructions: ['作業のみ'] }] }],
    ...[
      owner,
      { ...audit, name: 'AIハヤト' },
      { ...audit, name: 'AIアキラ' },
      { ...audit, name: 'AIスズ' },
      { ...audit, role: 'CEO' },
    ].map(
      (a) =>
        [
          '組織デザイナー',
          { staffing: '役割', staff: { step_1: owner, step_2: owner, step_3: a } },
        ] as const,
    ),
  ]
  for (const [broken, reply] of bad) {
    const { run, recorded } = fixture((role, data) => (role === broken ? reply : answer(role, data)))
    await assert.rejects(run(), LabError)
    assert.equal(recorded.length, 0)
  }
})

test('社員の割当が失われたら失敗した席を報告し、他の席が終了してから未確定の票を破棄する', async () => {
  const { ask, controller, calls } = fixture()
  const events: string[] = []
  let finish!: () => void
  const pending = new Promise<void>((done) => {
    finish = done
  })
  const review = reviewPortfolio(
    async (...args) => {
      const reply = await ask(...args)
      if (args[0] === 'CRO') {
        await pending
        events.push('CRO終了')
      }
      return args[0] === 'CFO' ? { ...reply, employeeId: 'employee-CEO' } : reply
    },
    initial,
    controller.signal,
    () => assert.fail('不成立の決議'),
    (role, round) => {
      events.push(round + '回目 ' + role + '失敗')
      finish()
    },
  )
  await assert.rejects(review, { code: 'session' })
  assert.deepEqual(events, ['1回目 CFO失敗', 'CRO終了'])
  assert.deepEqual(
    calls.slice(-5).map((c) => c.role),
    seats,
  )
})

test('実際のMAFに形式エラーを渡し、再審議で同じ分析担当だけが1度補正できる', async () => {
  const { ask, run, controller } = fixture((role, data) =>
    role === 'CFO' && data.審議回 === 1 ? hold : answer(role, data),
  )
  const id = crypto.randomUUID()
  const turns: number[] = []
  const result = await run(async (role, mission, data, schema, parse) => {
    if (role !== '分析担当') return ask(role, mission, data, schema, parse)
    const round = (data as Agenda).審議回
    const reply = await runBoardAgent({
      role,
      mission,
      instructions: [],
      task: { 審議資料: data },
      model: 'local-test',
      signal: controller.signal,
      resolve: async () => ({ employeeId: id, agent: { name: agentNameFor(id), revision: 1 } }),
      update: async (_, turn) => {
        turns.push(turn)
      },
      infer: async (_, input) => {
        if (round === 2 && !JSON.parse(input).出力形式の補正)
          return JSON.stringify({ analysis: ['非公開情報'] })
        if (round === 2) {
          assert.match(input, /analysisは有効な文字列/)
          assert.doesNotMatch(input, /非公開情報/)
        }
        return JSON.stringify({ analysis: '検証済みの分析' })
      },
      parse,
      repair: (error) => (error instanceof LabError ? error.message : undefined),
    })
    return reply
  })
  assert.deepEqual(turns, [1, 1, 2])
  assert.equal(result[1].analysis, '検証済みの分析')
  assert.equal(result.length, 2)
})

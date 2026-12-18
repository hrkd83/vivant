import assert from 'node:assert/strict'
import test from 'node:test'
import type { BoardAsk } from './boardAgent.ts'
import { seats } from './boardPolicy.ts'
import { companyRoster, reviewCompany } from './generalReview.ts'
import { type HostedPost, isBoardRole } from './headquarters.ts'
import type { Assignment } from './schema.ts'

function job(index: number, brief: string, role: string, name: string): Assignment {
  return {
    id: '非公開業務ID' + index,
    brief,
    outcome: '報告',
    rules: '独立照合',
    steps: [{ role, name, instruction: '入力を整理' }],
    approved: true,
    sources: [
      { name: '会議資料', endpoint: '非公開接続先', scope: '要約', operation: '', route: 'manual' },
    ],
    model: '非公開モデル',
    results: [],
    discussion: [{ model: '非公開モデル', question: '非公開の相談', answer: '非公開の回答' }],
  }
}

const jobs = [
  job(1, '審査資料の要点抽出', '抽出', 'AIミナ'),
  job(2, '報告の照合', '確認', 'AIユキ'),
  job(3, '翻訳', '翻訳', 'AIミナ'),
]
jobs[0].steps.push({ ...jobs[0].steps[0], instruction: '報告を作成' })
const summary = {
  title: '審査報告',
  originals: [1, 2],
  instructions: ['要点を抽出', '報告を作成', '報告を独立して確認'],
  independent: [3],
}
const translation = { title: '翻訳', originals: [3], instructions: ['英訳する'], independent: [] }
const merge = { strategy: 'merge', design: '資料・報告と翻訳を分ける', jobs: [summary, translation] }
const yes = { approve: true, reason: '各成果が揃う', risk: '', directive: '' }
const hold = { approve: false, reason: '重複あり', risk: '手戻り', directive: '転記を見直す' }
const person = (n: number, role: string) => ({ person: 'P' + n, role, name: '', reason: '' })
const hire = { person: 'new', role: '翻訳', name: 'AIツバキ', reason: '専門用語の翻訳に対応' }
const staff = {
  step_1: person(1, '作成'),
  step_2: person(1, '作成'),
  step_3: person(2, '確認'),
  step_4: person(3, '翻訳'),
}
const team = { staffing: '作成と照合は別の人', staff }
type Agenda = {
  審議回: number
  前回案?: { 業務: unknown[] }
  改善指示: object[]
  方針?: string
  在籍者?: { person: string }[]
  配置内訳?: { 区分: string }[]
  決議案?: unknown[]
}
function meeting(answer: (role: HostedPost, data: Agenda) => unknown = () => undefined) {
  const calls: { role: HostedPost; data: Agenda }[] = []
  const ask: BoardAsk = async (role, mission, data, schema, parse) => {
    const agenda = data as Agenda
    assert.equal(schema.additionalProperties, false)
    assert.doesNotMatch(mission + JSON.stringify(data), /非公開|注文|出荷|案内文|手渡し資料|先行票/)
    calls.push({ role, data: agenda })
    const defaults = {
      分析担当: { analysis: '重複がある' },
      業務デザイナー: merge,
      組織デザイナー: team,
      接続設計担当: { connection: '新しい接続は不要' },
    }
    const response =
      answer(role, agenda) ??
      (isBoardRole(role)
        ? yes
        : Object.hasOwn(defaults, role)
          ? defaults[role as keyof typeof defaults]
          : undefined)
    return { employeeId: '非公開本部ID' + role, revision: 1, value: parse(response) }
  }
  const run = (fn = ask) => reviewCompany(fn, jobs, new AbortController().signal, ['AIトワ'])
  return { run, calls, ask }
}

test('同名の在籍者を元業務と職務で特定し、3業務の一部だけを統合。兼務する社員の識別子を保つ', async () => {
  assert.deepEqual(
    companyRoster(jobs).map((p) => [p.person, p.original, p.name]),
    [
      ['P1', 1, 'AIミナ'],
      ['P2', 2, 'AIユキ'],
      ['P3', 3, 'AIミナ'],
    ],
  )
  const { run, calls } = meeting()
  const [round] = await run()
  assert.equal(round.strategy, 'merge')
  assert.deepEqual(
    round.plans.map((p) => p.originals),
    [[1, 2], [3]],
  )
  assert.deepEqual(
    round.plans.flatMap((p) => p.steps.map((s) => [s.name, s.role, s.person])),
    [
      ['AIミナ', '作成', 'P1'],
      ['AIミナ', '作成', 'P1'],
      ['AIユキ', '確認', 'P2'],
      ['AIミナ', '翻訳', 'P3'],
    ],
  )
  assert.deepEqual(
    round.plans[0].steps.map((s) => s.instruction),
    summary.instructions,
  )
  assert.deepEqual(
    round.votes.map((v) => v.role),
    seats,
  )
  assert.deepEqual(calls.at(-1)!.data.決議案, round.plans)
  assert.deepEqual(
    calls.at(-1)!.data.配置内訳?.map((p) => p.区分),
    ['異動', '続投', '続投'],
  )
})

test('対象外の業務は台帳の原文と配置を保持し、その社員を他の業務へ再配置できない', async () => {
  const unchanged = { originals: [3], title: '', instructions: [], independent: [] }
  const propose = (owner: string) =>
    meeting((role) => {
      if (role === '業務デザイナー') return { ...merge, jobs: [unchanged, summary] }
      if (role === '組織デザイナー') {
        const { step_1, step_2, step_3 } = staff
        return {
          staffing: '翻訳をそのまま残す',
          staff: { step_1: { ...step_1, person: owner }, step_2, step_3 },
        }
      }
    })
  const { run, calls } = propose('P1')
  const [round] = await run()
  assert.deepEqual(round.plans[0], {
    title: jobs[2].brief,
    originals: [3],
    steps: [{ ...jobs[2].steps[0], person: 'P3' }],
  })
  assert.deepEqual(
    calls[2].data.在籍者?.map((p) => p.person),
    ['P1', 'P2'],
  )
  assert.equal(calls.at(-1)!.data.配置内訳?.[2].区分, '続投')
  await assert.rejects(propose('P3').run(), { code: 'shape' })
})

test('保留時は前回の議案と改善指示を9席に渡し、再編を見送る案にも全員投票する', async () => {
  const { run, calls } = meeting((role, data) => {
    if (data.審議回 === 1) {
      if (role === 'CFO') return hold
      if (role === 'CEO') return { ...yes, reason: '先行票' }
    } else {
      if (role === '業務デザイナー') return { strategy: 'keep', design: '現行維持', jobs: [] }
      if (role === '組織デザイナー') return { staffing: '続投' }
    }
  })
  const [first, next] = await run()
  assert.equal(first.votes.filter((v) => v.approve).length, 4)
  assert.deepEqual(next.plans, [])
  assert.equal(next.votes.filter((v) => v.approve).length, 5)
  assert.equal(calls.length, 18)
  for (const { data } of calls.slice(9)) {
    assert.deepEqual(data.前回案?.業務, first.plans)
    assert.deepEqual(data.改善指示, [
      { 審議回: 1, role: 'CFO', reason: hold.reason, risk: hold.risk, directive: hold.directive },
    ])
  }
})

test('長い分析・設計・採用理由・投票内容を末尾の条件まで次の審議に渡す', async () => {
  const evidence = '各資料の根拠と照合結果。'.repeat(180) + '末尾の検収条件'
  const { run, calls } = meeting((role, data) => {
    if (data.審議回 !== 1) return
    if (role === '分析担当') return { analysis: evidence }
    if (role === '業務デザイナー')
      return {
        ...merge,
        design: evidence,
        jobs: [
          { ...summary, title: evidence, instructions: [evidence, ...summary.instructions.slice(1)] },
          translation,
        ],
      }
    if (role === '組織デザイナー')
      return { staffing: evidence, staff: { ...staff, step_4: { ...hire, reason: evidence } } }
    if (role === '接続設計担当') return { connection: evidence }
    if (role === 'CFO') return { approve: false, reason: evidence, risk: evidence, directive: evidence }
  })
  const [first, next] = await run()
  assert.equal(first.analysis, evidence)
  assert.equal(first.design, evidence)
  assert.equal(first.plans[0].title, evidence)
  assert.equal(first.plans[0].steps[0].instruction, evidence)
  assert.equal(first.connection, evidence)
  assert.equal(first.staffing, evidence + '\n新規採用　AIツバキ（翻訳）　' + evidence)
  assert.ok(next.votes.every((v) => v.approve))
  assert.equal(calls.length, 18)
  for (const { data } of calls.slice(9))
    assert.deepEqual(data.改善指示, [
      { 審議回: 1, role: 'CFO', reason: evidence, risk: evidence, directive: evidence },
    ])
})

test('別々のまま担当を交換する案と根拠のある新規採用を提示できる', async () => {
  const { run, calls } = meeting((role) => {
    if (role === '業務デザイナー')
      return {
        strategy: 'redesign',
        design: '組織間の人員を再配置する',
        jobs: jobs.map((j, i) => ({
          title: j.brief,
          originals: [i + 1],
          instructions: ['整理'],
          independent: [],
        })),
      }
    if (role === '組織デザイナー')
      return {
        staffing: '担当交代、翻訳の専門性を補う',
        staff: { step_1: person(2, '整理'), step_2: person(1, '整理'), step_3: hire },
      }
  })
  const [result] = await run()
  assert.deepEqual(
    result.plans.map((p) => p.steps[0].person),
    ['P2', 'P1', undefined],
  )
  assert.equal(Object.hasOwn(result.plans[2].steps[0], 'person'), false)
  assert.match(result.staffing, /AIツバキ.*専門用語/)
  assert.deepEqual(
    calls.at(-1)!.data.配置内訳?.map((p) => p.区分),
    ['異動', '異動', '休止', '新規'],
  )
})

test('元業務の消失・複製・範囲外指定・工程上限超過・モデルによる接続先追加を投票の前に拒否する', async () => {
  for (const proposal of [
    { ...merge, jobs: [summary] },
    { ...merge, jobs: [summary, { ...translation, originals: [2, 3] }] },
    { ...merge, jobs: [summary, { ...translation, originals: [4] }] },
    { ...merge, jobs: [{ ...summary, independent: [4] }, translation] },
    { ...merge, jobs: [{ ...summary, instructions: Array(9).fill('多すぎる') }, translation] },
    { ...merge, jobs: [{ ...summary, sources: [] }, translation] },
    { ...merge, strategy: 'keep' },
    { ...merge, strategy: 'redesign' },
  ]) {
    const { run, calls } = meeting((role) => (role === '業務デザイナー' ? proposal : undefined))
    await assert.rejects(run(), { code: 'shape' })
    assert.equal(calls.length, 2)
  }
})

test('独立照合の兼務・異なる業務や職務の兼務・同一業務内の同名者・名簿の偽造・無根拠な採用を拒否する', async () => {
  for (const replacement of [
    { step_3: person(1, '作成') },
    { step_1: person(2, '確認'), step_2: person(2, '確認') },
    { step_4: person(1, '作成') },
    { step_2: person(1, '別の職務') },
    { step_3: person(3, '確認'), step_4: person(2, '翻訳') },
    { step_3: person(2, '作成担当者') },
    { step_3: person(9, '確認') },
    { step_3: person(2, 'ＣＥＯ担当') },
    { step_3: { ...staff.step_3, employeeId: '偽装' } },
    { step_4: { ...hire, reason: '' } },
    { step_4: { ...hire, role: 'ファクトチェッカー' } },
    { step_4: { ...hire, role: '独立レビュー担当' } },
    ...['AIトワ', 'AIハヤト', 'AIアヤ', 'AIアキラ', 'AIミナ', 'AIシオリ', 'AIリツ'].map((name) => ({
      step_4: { ...hire, name },
    })),
  ]) {
    const { run, calls } = meeting((role) =>
      role === '組織デザイナー' ? { ...team, staff: { ...staff, ...replacement } } : undefined,
    )
    await assert.rejects(run(), { code: 'shape' })
    assert.equal(calls.length, 3)
  }
})

test('再投票でも本人と版を検証し、意見が一致しなければ3回で打ち切る', async () => {
  const { run, ask, calls } = meeting((role) => (role === 'CTO' ? hold : undefined))
  const results = await run()
  assert.equal(results.length, 3)
  assert.equal(calls.length, 27)
  assert.equal(results[2].votes.find((v) => v.role === 'CTO')!.approve, false)
  assert.equal(calls.at(-1)!.data.改善指示.length, 2)
  await assert.rejects(
    run(async (...args) => {
      const result = await ask(...args)
      if (args[0] === 'CAIO' && (args[2] as Agenda).審議回 === 2) result.revision++
      return result
    }),
    { code: 'session' },
  )
})

test('週次は各候補の照合要否を全役員に伝え、統合で既存の事実照合を外さない', async () => {
  const originals = structuredClone(jobs)
  const fiction = { required: false, reason: '作り物の国と人物だけの短編で実在の事実を示さない' }
  const facts = { required: true, reason: '原文どおりに訳せているか確認する' }
  for (const j of originals.slice(0, 2)) {
    j.brief = '空想の国の短編'
    j.factCheck = fiction
    j.rules = '創作'
    j.outcome = '物語'
    j.sources = []
  }
  const { ask, calls } = meeting((role) =>
    role === '業務デザイナー'
      ? {
          ...merge,
          jobs: [
            {
              ...summary,
              title: '短編の執筆',
              instructions: ['設定を考える', '短編を書く', '物語の整合性を確認'],
              factCheck: fiction,
            },
            { ...translation, factCheck: facts },
          ],
        }
      : undefined,
  )
  const run = () => reviewCompany(ask, originals, new AbortController().signal)
  const [round] = await run()
  assert.deepEqual(
    round.plans.map((p) => p.factCheck),
    [fiction, facts],
  )
  const ballots = calls.filter(({ role }) => isBoardRole(role))
  assert.equal(ballots.length, 5)
  for (const { data } of ballots) {
    const motion = data as Agenda & { 一業務一件ごとの固定品質検査: { 担当: { 担当: string }[] }[] }
    assert.deepEqual(
      motion.一業務一件ごとの固定品質検査.map((p) => p.担当.map((q) => q.担当)),
      [['AIリツ'], ['AIシオリ', 'AIリツ']],
    )
  }
  originals[1].factCheck = facts
  await assert.rejects(run(), /元業務の事実照合/)
})

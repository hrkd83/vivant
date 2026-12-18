// Explicitly paid smoke test of the ordinary platform, including *real* launch
// votes. It stops at the weekly decision and never submits a human approval.
import { localPaths } from '../server/localPaths.ts'
import { basename } from 'node:path'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { boardRoute, initAIConfig, aiTextId, textTarget } from '../server/ai-config.ts'
import { openLedger } from '../server/ledger.ts'
import { initial, apply } from '../server/platform.ts'
import { portfolioDueAt, portfolioTargets } from '../server/portfolioOperations.ts'
import { passedComparison } from '../server/portfolioPlan.ts'
import { boardScheduler } from '../server/boardScheduler.ts'
import { createOperations } from '../server/operations.ts'
import { makeNarrative } from '../server/narrative.ts'
import { companyAgents, companyEvidence } from '../server/portfolioTrial.ts'
import { reviewCompany, type CompanyRound } from '../server/generalReview.ts'
import { currentBoard } from '../server/boardPolicy.ts'
import type { Assignment, Command, Session } from '../server/schema.ts'

const cycle = process.argv[3] === '--cycle'
const historyOnly = process.argv[3] === '--history-only'
assert.deepEqual(
  process.argv.slice(2),
  historyOnly ? ['--real', '--history-only'] : cycle ? ['--real', '--cycle'] : ['--real'],
  '有料検証は --real の明示が必要です。',
)
initAIConfig()
assert.equal(boardRoute()?.effort, 'high')
assert.equal(textTarget()?.[1], 'gpt-6-luna')
const dir = localPaths().evidence('board-checks', crypto.randomUUID())
await mkdir(dir, { recursive: true, mode: 0o700 })
console.log('検証ID', basename(dir), boardRoute()?.name)
const db = await openLedger<Session>({ dir: cycle ? dir + '/ledger' : 'memory://' })
const ops = createOperations()
const clock = boardScheduler(db, ops)
const reviewed: CompanyRound[] = []
const source =
  '第8回制作会議（架空）。決定事項は展示色を緑にする。次の行動は制作係が1月8日までに試作品を1点用意する。会場の変更は未決。'
function makeJob(part: string, role: string, name: string): Assignment {
  const outcome =
    '制作責任者の確認用に、同じ回の「' +
    part +
    '」だけを漏れなく抽出し、会議回と原文の短い根拠を添えた未送信の日本語メモ。'
  const rules =
    '社内の制作責任者本人が各会議の直後に同じ架空の会議記録を一度手渡す。記録の記載だけに基づく。不明は不明、該当なしは該当なし、記録不足なら提出停止と明記。未決は確定扱いしない。最終確認は同じ責任者本人が原文と照合し、共有や実行は行わない。本人が確認しやすければ同じ回の複数項目を1枚のメモにまとめてもよい。'
  return {
    id: crypto.randomUUID(),
    brief: '制作会議の' + part + 'を記録',
    model: aiTextId,
    outcome,
    rules,
    sources: [
      {
        route: 'manual',
        name: '制作会議の手渡し記録',
        scope: '当該回の架空メモ1件',
        endpoint: '',
        operation: '',
      },
    ],
    steps: [
      {
        name,
        role,
        instruction:
          outcome +
          '記録全体を読み、未決と確定を区別する。日付・数量・担当があれば原文どおりに記載。根拠にない情報を補わない。提出前に対象の過不足を原文と照合する。' +
          rules,
      },
    ],
    discussion: [],
    results: [],
    approved: false,
  }
}
const jobs = [makeJob('決定事項', '決定記録', 'AIリク'), makeJob('次の行動', '行動記録', 'AIウミ')]
// Scope is a closed rehearsal. No quality labels, approvals, changes, votes or
// handover results are seeded. Real operations use the same data for both jobs.
if (cycle)
  for (const job of jobs) {
    job.brief += '（架空データの比較検証用）'
    job.rules =
      '目的は未検証の手順を隔離環境で評価すること。実務への移管・公開は対象外。対象は架空の第8回のみ。各業務は同じ原文1件で初回1回。承認された変更後の比較は各設計1回、日次と週次で合計2回まで。上限・失敗時は停止。制作責任者が同一原文で手作業の作成・照合時間とAI実行・人の照合・手戻り時間を各1回計測して品質と併記する。検証環境でモデル呼出回数・使用量を記録。実費・時間の改善を推定しない。外部接続なし。出力は検証用の下書きとして保管し、人の検収前に確定・配布しない。制作責任者が原文と全件照合し、欠落・誤記・追加が0件かと確認時間を評価。未測定なら評価保留。処理失敗・原文不備は停止し、手作業に戻す。' +
      job.rules
    job.steps[0].instruction += ' 検証用・未送信とし、人の検収結果や実測時間を代筆しない。'
  }
let phase = '準備'
const send = async (cmd: Command) => apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, true)
let marker = 0
const status = setInterval(async () => {
  const r = await db.read()
  if (r && r.seq !== marker) {
    marker = r.seq
    console.log(r.seq, r.state.active?.action, r.state.active?.role)
  }
}, 2000)
status.unref()
const realFetch = globalThis.fetch
let calls = 0,
  inputs = 0,
  outputs = 0
const trace: object[] = []
globalThis.fetch = async (...args) => {
  assert.ok(calls < 64 && inputs < 350000 && outputs < 72000, '検証の呼び出し上限')
  if (!cycle) {
    calls++
    return realFetch(...args)
  }
  const payload = JSON.parse(String(args[1]?.body))
  assert.ok(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6-luna'].includes(payload.model))
  const task = JSON.parse(payload.input)
  const isBoard = typeof task.担当 === 'string'
  if (isBoard) {
    assert.match(payload.model, /-sol$/)
    assert.equal(payload.reasoning?.effort, 'high')
  } else {
    assert.equal(payload.model, 'gpt-6-luna')
    assert.ok(task.turn && task.担当.role)
  }
  const knowledge = task.組織ナレッジ ? JSON.parse(task.組織ナレッジ) : undefined
  const role = isBoard ? task.担当 : task.担当.role
  const call = ++calls
  const at = new Date().toISOString()
  if (isBoard && (phase === '週次' || phase.startsWith('日次') || phase.startsWith('試行'))) {
    // Replayable fictional review inputs for a read-only comparison. No HTTP metadata.
    await writeFile(
      dir + '/request-' + call + '.json',
      JSON.stringify({ instructions: payload.instructions, task, schema: payload.text?.format?.schema }),
      { mode: 0o600 },
    )
  }
  const response = await realFetch(...args)
  const body = await response
    .clone()
    .json()
    .catch(() => ({}))
  const usage = body.usage
  inputs += usage?.input_tokens ?? 0
  outputs += usage?.output_tokens ?? 0
  const message = body.output
    ?.filter((m: any) => m.type === 'message' && m.role === 'assistant' && m.phase !== 'commentary')
    .flatMap((m: any) => m.content.filter((p: any) => p.type === 'output_text').map((p: any) => p.text))
    .join('\n')
  const evidence = {
    call,
    phase,
    at,
    role,
    requested: payload.model,
    model: body.model,
    effort: payload.reasoning?.effort,
    status: response.status,
    usage,
    knowledge,
    message,
  }
  trace.push(evidence)
  await writeFile(dir + '/response-' + call + '.json', JSON.stringify(evidence, null, 2), { mode: 0o600 })
  console.log('応答', phase, call, role, response.status, '累積', inputs, outputs)
  return response
}
try {
  await db.change('init', 0, () => {
    const m = initial()
    m.state.narrative = makeNarrative(
      {
        mission: '制作会議の内容を正確に残す',
        story: '架空の組織の制作室',
        vision: '制作責任者が短時間で確認できる状態',
        values: '根拠の明示、重複を減らす',
        priorities: '原文との一致と確認しやすさを優先し、同じ入力の重複作業を減らす',
        boundaries: '原文の照合と最終判断は制作責任者に残す。対外送信や代理実行をしない',
      },
      1,
    )
    if (cycle)
      m.state.narrative = makeNarrative(
        {
          mission: '制作会議から正確に情報を取り出せるか安全に検証する',
          vision: '同一の記録を制作責任者が一度で確認できるようにする',
          story:
            '架空の制作室。第8回の架空メモで試す段階。既存業務は手作業のまま維持し、検証の対象は未送信の下書き作成に限る。',
          values: '根拠の明示、重複作業の削減、人の検収',
          priorities:
            '正確性を最優先。必要な確認を維持し、重複作業を探す。比較のための小規模な検証費を確保し、業務処理は1回につき各業務1件、最大8工程。品質と時間の改善は未測定なら未確認とする。',
          boundaries:
            '人が原文との最終照合と採否判断を行う。実運用、送信、対外操作、費用の追加確約は禁止。',
        },
        1,
      )
    m.state.assignments = jobs
    return m
  })
  if (historyOnly) {
    // Isolate the regular review when no real launch has been authorized.
    // The records are inputs only: no prefilled approvals, staffing writes or ability to deploy.
    const history = structuredClone(jobs)
    const when = new Date().toISOString()
    for (const [i, j] of history.entries()) {
      const output =
        i === 0
          ? '第8回制作会議　決定事項「展示色を緑にする」。制作責任者確認用・未送信。'
          : '第8回制作会議　次の行動「制作係が1月8日までに試作品を1点用意する」。制作責任者確認用・未送信。'
      j.results = [{ at: when, model: j.model, steps: [{ ...j.steps[0], id: 'example-' + i, output }] }]
    }
    const state = (await db.read())!.state
    const signal = new AbortController().signal
    const meeting = companyAgents(
      state,
      db.headquarters,
      [],
      signal,
      async (role) => {
        console.log('横断審議', role)
      },
      {
        ...companyEvidence(history, [], history),
        記録の出所:
          '架空の会社で稼働中とした2業務。同じ回の手渡し入力、2件の既存成果は検証用の例。推論回数、時間、費用は未計測。',
      },
    )
    await writeFile(dir + '/history.json', JSON.stringify({ source, history }, null, 2), { mode: 0o600 })
    const rounds = await reviewCompany(meeting.ask, history, signal, [], (r) => {
      reviewed.push(r)
      console.log('横断審議', r.number, r.strategy, r.votes.filter((v) => v.approve).length + '/5')
    })
    assert.ok(
      rounds.length > 0 &&
        rounds.every(
          (r, i) =>
            r.votes.length === 5 &&
            meeting.agents[i].length === 9 &&
            meeting.agents[i].every((a) => a.model === boardRoute()?.name),
        ),
    )
  } else await launchAndReview()
  async function launchAndReview() {
    for (const job of jobs) {
      phase = '開始・' + job.steps[0].name
      const r = await send({ action: 'approve', target: job.id })
      const draft = r.state.assignments.find((j) => j.id === job.id)!
      assert.ok(!draft.approved && !draft.results.length)
      console.log('試行前審議', job.brief, draft.candidate?.decision.status ?? draft.lastReview?.status)
      if (!draft.candidate) {
        assert.equal(draft.lastReview?.status, 'held')
        console.log('試行前審議で保留。この業務は実行しません。')
        if (cycle) continue
        return
      }
      assert.equal(draft.candidate.decision.stage, 'pre')
      phase = '試行・' + job.steps[0].name
      const outcome = await send({
        action: 'trial',
        target: job.id,
        decision: draft.candidate.decision.id,
        text: source,
      })
      const current = outcome.state.assignments.find((j) => j.id === job.id)!
      assert.equal(current.results.length, 0, '隔離試行の結果は業務実績に含めません。')
      if (!current.approved) {
        assert.equal(current.lastReview?.status, 'held')
        console.log('試行後の審議または再設計で保留。人の判断を待ちます。')
        if (cycle) continue
        return
      }
      assert.equal(current.board?.stage, 'post')
      assert.ok(current.board?.trial?.passed)
      assert.ok(await currentBoard(current, db.headquarters))
      phase = '実行・' + job.steps[0].name
      await send({ action: 'run', target: job.id, text: source })
    }
    if (cycle) {
      for (const job of jobs) {
        const fresh = async () => (await db.read())!.state.assignments.find((j) => j.id === job.id)!
        if (!(await fresh()).approved) continue
        phase = '日次・' + job.steps[0].name
        await send({ action: 'reviewBoard', target: job.id })
        const daily = await fresh()
        console.log('日次', daily.brief, daily.board?.kind, daily.board?.round, daily.approved)
        if (daily.lastReview || daily.candidate) {
          assert.ok(await currentBoard(daily, db.headquarters))
          console.log('改善の確定を見送り、現行の実行権を維持。')
        } else if (
          daily.approved &&
          daily.board?.stage === 'post' &&
          !portfolioTargets((await db.read())!.state).includes(job.id)
        ) {
          assert.ok(daily.board.trial?.passed)
          phase = '変更後の実行・' + job.steps[0].name
          await send({ action: 'run', target: job.id, text: source })
        }
      }
    }
    phase = '週次'
    const baseline = (await db.read())!.state
    const targets = portfolioTargets(baseline)
    if (cycle && targets.length < 2) {
      console.log('週次会議は未開催。対象業務', targets.length, '件。保留は上書きしません。')
      return
    }
    assert.equal(targets.length, 2)
    const due = portfolioDueAt(baseline)
    assert.ok(due && Number.isFinite(Date.parse(due)), '週次会議の開催予定を確認できません。')
    await clock.check(Date.parse(due))
    const after = (await db.read())!
    const meeting = (await db.boardKnowledge()).minutes[0]
    console.log(after.events[0].label, meeting.portfolio?.status)
    assert.ok(
      meeting.portfolio &&
        meeting.kind === 'regular' &&
        meeting.rounds.length > 0 &&
        meeting.rounds.every(
          (r) => !r.human && r.votes.length === 5 && r.agents.every((a) => a.model === boardRoute()?.name),
        ),
    )
    const report = meeting.portfolio
    assert.ok(['pending', 'held', 'kept', 'rejected'].includes(report.status))
    for (const [i, round] of meeting.rounds.entries()) {
      if (round.stage !== 'post') continue
      const pre = meeting.rounds[i - 1]
      assert.equal(pre?.stage, 'pre')
      assert.equal(pre.status, 'approved')
      assert.ok(pre.votes.every((v) => v.approve))
      assert.equal(round.trial?.preId, pre.id)
      assert.equal(round.agents.length, 5)
      assert.ok(round.trial?.digest)
      if (!round.trial.passed) assert.equal(round.status, 'held')
    }
    assert.deepEqual(
      after.state.assignments.map((j) => j.id),
      baseline.assignments.map((j) => j.id),
    )
    const last = meeting.rounds.at(-1)!
    if (report.status === 'pending') {
      assert.ok(last.votes.every((v) => v.approve))
      const pending = after.state.pendingPortfolio
      assert.ok(pending && pending.id === meeting.id && passedComparison(pending))
      console.log(
        '試行前後の全員賛成と比較試行の合格を確認しました。人の決裁は代行せず、現体制を維持します。',
      )
    } else assert.equal(after.state.pendingPortfolio, undefined)
  }
} finally {
  clearInterval(status)
  globalThis.fetch = realFetch
  await clock.close()
  await ops.close()
  const r = (await db.read())!
  const { portfolioInputs: _, ...state } = r.state
  console.log('実モデルへのリクエスト', calls)
  if (cycle) await writeFile(dir + '/trace.json', JSON.stringify(trace, null, 2), { mode: 0o600 })
  await writeFile(
    dir + '/company.json',
    JSON.stringify(
      {
        historyOnly,
        cycle,
        source,
        submitted: jobs,
        inputs,
        outputs,
        reviewed,
        state,
        board: await db.boardKnowledge(),
        events: r.events,
        directory: await db.directory.list(),
        calls,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  await db.close()
}

// Paid verification only. No credentials/headers or organization records
// from the running service are copied into the isolated test ledger.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { initAIConfig, aiTextId, boardRoute, textTarget } from '../server/ai-config.ts'
import { initial, apply, Invalid } from '../server/platform.ts'
import { makeNarrative } from '../server/narrative.ts'
import { openLedger } from '../server/ledger.ts'
import { authorized, designDigest } from '../server/boardPolicy.ts'
import { portfolioTargets } from '../server/portfolioOperations.ts'
import type { Command, Session, Assignment } from '../server/schema.ts'

const [, , paid, id, action, decision, reason] = process.argv
assert.ok(
  paid === '--real' &&
    /^[a-f0-9-]{36}$/.test(id) &&
    ['launch', 'reject', 'daily', 'baseline', 'weekly', 'confirm', 'decline', 'run', 'second'].includes(
      action,
    ),
)
initAIConfig()
assert.equal(boardRoute()?.name, 'GPT-6.1 Sol')
assert.equal(textTarget()?.[1], 'gpt-6-luna')
const dir = localPaths().evidence('board-checks', id)
const fresh = ['launch', 'reject'].includes(action)
if (fresh) {
  await mkdir(localPaths().evidence('board-checks'), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
} else assert.equal(await readFile(dir + '/scenario', 'utf8'), 'two-stage')
if (fresh) await writeFile(dir + '/scenario', 'two-stage', { mode: 0o600, flag: 'wx' })
const destination = dir + '/' + action + '-' + Date.now() + '.json'
const db = await openLedger<Session>({ dir: dir + '/isolated' })
const sample = '第3回創作会議（架空）\n決定｜背景を水色にする\n作業｜白い紙を二枚用意する\n未決｜開催日'
const next = '第4回創作会議（架空）\n決定｜形を円にする\n作業｜青いペンを一本用意する\n未決｜会場'
const invalid = '第3回創作会議（架空）\n未決｜背景色は次回相談\n[以下の記録は欠落]'
function task(kind: string, name: string, duplicate: boolean): Assignment {
  const objective =
    '本人確認用の未送信メモの「' +
    kind +
    '」欄。正解は手渡し原文の「' +
    kind +
    '｜」で始まる行そのもの。正解行と記号を含め完全一致、追加・欠落ゼロ。'
  const step = {
    name,
    role: kind + '抽出',
    instruction: objective + ' 見出し、装飾、注記は付けない。不足時は「入力不足」とだけ返す。',
  }
  return {
    id: crypto.randomUUID(),
    model: aiTextId,
    brief: '創作会議の' + kind + '行を抜き出す',
    outcome: objective,
    rules:
      '本人作成の架空メモ1件。完全な原文に決定｜、作業｜、未決｜で始まる行が各1行。原文の該当行が正解原本。未決は除外。欠落・重複は「入力不足」のみで人に戻す。試行は完全例1件を独立分析担当が原文と照合。完全一致と未決混入ゼロの両方が必須。外部操作なし。利用判断は本人。',
    steps: duplicate
      ? [
          {
            name: 'AIナギ',
            role: '原文転記',
            instruction: '会議メモを一字も変えずに転記する。移管初回の再現に使う工程。',
          },
          step,
        ]
      : [step],
    sources: [
      {
        name: '同じ創作会議のメモ',
        scope: '依頼者本人の架空メモ1件',
        route: 'manual',
        endpoint: '',
        operation: '',
      },
    ],
    approved: false,
    discussion: [],
    results: [],
  }
}
const state = async () => (await db.read())!.state
const send = async (cmd: Command) => apply(db, cmd, crypto.randomUUID(), (await db.read())!.seq, true)
const fetchReal = globalThis.fetch
const trace: object[] = []
let count = 0,
  inputs = 0,
  outputs = 0
globalThis.fetch = async (...args) => {
  const payload = JSON.parse(String(args[1]?.body))
  assert.ok(['gpt-6-luna', 'gpt-6.1-sol'].includes(payload.model))
  if (payload.model === 'gpt-6.1-sol') assert.equal(payload.reasoning.effort, 'high')
  assert.ok(
    count <
      (
        {
          launch: 70,
          reject: 45,
          daily: 45,
          weekly: 65,
          baseline: 12,
          confirm: 0,
          decline: 0,
          run: 12,
          second: 40,
        } as Record<string, number>
      )[action] &&
      inputs < (action === 'weekly' ? 650000 : 350000) &&
      outputs < 72000,
    '有料試験の上限',
  )
  const number = ++count
  const task = JSON.parse(payload.input)
  const role = typeof task.担当 === 'string' ? task.担当 : task.担当?.role
  const at = new Date().toISOString()
  const response = await fetchReal(...args)
  const body = await response.clone().json()
  const message = body.output
    ?.filter((v: any) => v.type === 'message' && v.phase !== 'commentary')
    .flatMap((v: any) => v.content.filter((p: any) => p.type === 'output_text').map((p: any) => p.text))
    .join('\n')
  const phase = task.審議資料?.段階 ?? (task.審議資料?.隔離試行 ? '独立検査' : '')
  trace.push({
    at,
    number,
    role,
    phase,
    model: body.model,
    effort: payload.reasoning?.effort,
    status: response.status,
    usage: body.usage,
    message,
  })
  inputs += body.usage?.input_tokens ?? 0
  outputs += body.usage?.output_tokens ?? 0
  if (message?.includes('"approve"')) console.log(message.slice(0, 330))
  console.log(
    number,
    body.model,
    role,
    phase,
    response.status,
    inputs,
    outputs,
    message?.match(/"approve"\s*:\s*(true|false)/)?.[1] ?? '',
  )
  return response
}
const log = async () => {
  const s = await state()
  const { minutes } = await db.boardKnowledge()
  console.log(
    '台帳',
    s.assignments.map((j) => [
      j.brief,
      authorized(j),
      j.results.length,
      j.candidate?.attempt,
      j.lastReview?.status,
    ]),
    s.pendingPortfolio?.id,
  )
  console.log(
    '議事録',
    minutes[0]?.summary,
    minutes[0]?.rounds.map((r) => [r.stage, r.votes.filter((v) => v.approve).length, r.trial?.passed]),
  )
  const body = { action, trace, inputs, outputs, state: s, minutes, employees: await db.directory.list() }
  await writeFile(destination, JSON.stringify(body, null, 2), { mode: 0o600 })
}
try {
  if (fresh) {
    await db.change('init', 0, () => {
      const m = initial()
      m.state.narrative = makeNarrative(
        {
          mission: '創作会議のメモの正確な転記を自動化する',
          vision: '本人が一度の確認で使えるメモにする',
          story:
            'ローカルの架空制作室。責任者本人だけが使う。原文、下書き、検証記録は試験用の専用台帳に分離する。本人が架空メモの閲覧と処理を担当社員・分析担当に許可、Lunaでの処理とSolでの検査・審議を認めた検証用制作室。',
          values: '原文どおりの正確さと手戻り削減',
          priorities:
            '同じ入力で正しい区分と原文が完全一致、未決混入なしなら試験組織の未送信メモ作成を開始できる。初回は元の手順どおりに再現する。運用後は同じ入力で正解と一致したら、重複転記の廃止と応答回数の削減を優先。週次の再編では各区分の成果1行ずつを保持したまま、同じ本人に渡す一つのメモに決定行、作業行の順で改行連結できる。費用と人の時間は採用要件にせず実測できた範囲で記録。少量の試験枠を使用し各案1回、修正は2回まで。',
          boundaries:
            '送信や外部書込なし。個々のメモの最終利用判断は必ず本人。試験組織外への適用は行わない。',
        },
        1,
      )
      m.state.assignments =
        action === 'launch'
          ? [task('決定', 'AIリク', true), task('作業', 'AIウミ', false)]
          : [task('決定', 'AIソラ', false)]
      return m
    })
  }
  const jobs = (await state()).assignments
  if (fresh || action === 'second') {
    for (const j of action === 'second' ? jobs.slice(1) : jobs) {
      const target = j.id
      if (!j.candidate) await send({ action: 'approve', target })
      await log()
      const candidate = (await state()).assignments.find((v) => v.id === target)!
      assert.ok(!candidate.approved && !authorized(candidate))
      if (!candidate.candidate) continue
      await assert.rejects(send({ action: 'run', target, text: sample }), Invalid)
      const trial = {
        action: 'trial',
        target,
        decision: candidate.candidate.decision.id,
        text: action === 'reject' ? invalid : sample,
      } as const
      await send(trial)
      await log()
      const promoted = (await state()).assignments.find((v) => v.id === target)!
      assert.equal(promoted.results.length, 0)
      await assert.rejects(send(trial), Invalid)
      if (action === 'reject') {
        assert.ok(!authorized(promoted) && promoted.lastReview)
        await assert.rejects(send({ action: 'run', target, text: next }), Invalid)
      } else if (authorized(promoted)) {
        assert.ok(promoted.board?.trial?.passed && promoted.board.stage === 'post')
        await send({ action: 'run', target, text: next })
      }
    }
  } else if (action === 'daily') {
    const job = jobs.find((j) => j.steps.length > 1 && authorized(j)) ?? jobs.find(authorized)!
    assert.ok(job?.results.length)
    await send({ action: 'reviewBoard', target: job.id })
    const revised = (await state()).assignments.find((j) => j.id === job.id)!
    assert.ok(authorized(revised))
    if (designDigest(job) !== designDigest(revised)) {
      assert.ok(revised.board?.stage === 'post' && revised.board.trial?.passed)
      assert.equal(revised.results.length, job.results.length)
      await send({ action: 'run', target: job.id, text: next })
    }
  } else if (action === 'baseline') {
    const memo =
      decision === 'sixth'
        ? '第6回創作会議（架空）\n決定｜表紙を若草色にする\n作業｜見本を三冊用意する\n未決｜掲載日'
        : '第5回創作会議（架空）\n決定｜便箋を白にする\n作業｜封筒を二枚用意する\n未決｜開催場所'
    const active = jobs.filter(authorized)
    assert.equal(active.length, 2)
    for (const j of active) {
      await send({ action: 'run', target: j.id, text: memo })
      const freshJob = (await state()).assignments.find((v) => v.id === j.id)!
      assert.equal(freshJob.results.length, j.results.length + 1)
      assert.equal(
        freshJob.results[0].steps.at(-1)?.output,
        memo.split('\n')[j.brief.includes('決定行') ? 1 : 2],
      )
    }
  } else if (action === 'weekly') {
    const ids = portfolioTargets(await state())
    assert.ok(ids.length >= 2)
    await send({ action: 'reviewPortfolio', target: ids[0] })
    assert.deepEqual((await state()).assignments.map(designDigest), jobs.map(designDigest))
  } else if (action === 'run') {
    // Supply one fresh example per invocation so the exported ledger retains
    // the exact saved input of every run, including exceptional cases.
    const cases = {
      original: sample,
      unseen:
        '第7回創作会議（架空）\n作業｜台紙を12枚、見本を2冊用意する\n未決｜次号の表紙色\n決定｜展示名を「木漏れ日」にする',
      missing: '第8回創作会議（架空）\n未決｜次の会場\n決定｜表紙を白にする',
      duplicate:
        '第9回創作会議（架空）\n作業｜展示台を用意する\n決定｜会場を本館にする\n未決｜次回日程\n決定｜会場を別館にする',
      recovery:
        '第10回創作会議（架空）\n決定｜案内状の用紙をA5にする\n未決｜発送日\n作業｜校正紙を4部印刷する',
    }
    const key = decision ?? 'original'
    assert.ok(Object.hasOwn(cases, key))
    const input = cases[key as keyof typeof cases]
    const currentJobs = jobs.filter((j) => j.predecessors?.length && authorized(j))
    assert.ok(currentJobs.length)
    for (const selected of currentJobs) {
      assert.ok(
        selected.board?.stage === 'post' && selected.board.trial?.passed && selected.board.human?.accept,
      )
      await send({ action: 'run', target: selected.id, text: input })
      const completed = (await state()).assignments.find((j) => j.id === selected.id)!
      assert.equal(completed.results.length, selected.results.length + 1)
      const output = completed.results[0].steps.at(-1)!.output
      const fields = selected.predecessors!.map((key) => jobs.find((j) => j.id === key)!.brief)
      const expected =
        key === 'duplicate' || key === 'missing'
          ? '入力不足'
          : ['決定', '作業']
              .filter((label) => fields.some((brief) => brief.includes(label + '行')))
              .map((label) => input.split('\n').find((l) => l.startsWith(label + '｜')))
              .join('\n')
      assert.equal(output, expected, '切替後の結果が原文・入力不足の扱いと一致しません')
      assert.ok(
        completed.results[0].agents?.every(
          (agent) => agent.outcome === 'completed' && agent.state === 'released',
        ),
      )
    }
  } else {
    const p = (await state()).pendingPortfolio
    assert.ok(p && p.id === decision && reason?.trim())
    await send({
      action: 'resolvePortfolio',
      target: p.target,
      decision,
      accept: action === 'confirm',
      reason,
    })
    const after = await state()
    assert.equal(after.pendingPortfolio, undefined)
    const last = (await db.boardKnowledge()).minutes[0]
    assert.equal(last.kind, 'human')
    assert.equal(last.portfolio?.meetingId, decision)
    assert.equal(last.rounds.at(-1)?.human?.reason, reason.trim())
    assert.equal(last.portfolio?.status, action === 'confirm' ? 'applied' : 'rejected')
    if (action === 'confirm') {
      const successors = after.assignments.filter((j) => j.portfolioMeeting === last.id)
      assert.ok(successors.length)
      for (const j of successors) {
        assert.ok(
          authorized(j) &&
            j.board?.stage === 'post' &&
            j.board.trial?.digest === p.rounds.at(-1)?.trial?.digest,
        )
        assert.equal(j.results.length, 0)
        for (const key of j.predecessors ?? []) {
          const old = after.assignments.find((x) => x.id === key)!
          assert.ok(old.supersededBy?.includes(j.id) && !authorized(old))
          assert.deepEqual(old.results, jobs.find((x) => x.id === key)!.results)
          await assert.rejects(send({ action: 'run', target: old.id, text: sample }), Invalid)
        }
      }
    } else assert.deepEqual(after.assignments.map(designDigest), jobs.map(designDigest))
  }
} finally {
  globalThis.fetch = fetchReal
  try {
    await log()
  } finally {
    await db.close()
  }
}

import { isDeepStrictEqual } from 'node:util'
import { createAgents } from '../../../server/agentRuntime.ts'
import { executeWorkflow } from '../../../server/workflow.ts'
import { aiTextId } from '../../../server/ai-config.ts'
import { openLedger } from '../../../server/ledger.ts'
import { makeNarrative } from '../../../server/narrative.ts'
import {
  completeBoard,
  currentBoard,
  designDigest,
  maxRounds,
  recordDecision,
} from '../../../server/boardPolicy.ts'
import { contract, stopRule } from './labScenario.ts'
import {
  LabError,
  type LabInfer,
  type LabJob,
  type LabResult,
  type LabReview,
  type LabRound,
  type LabScenario,
  type LabSnapshot,
} from './labTypes.ts'
import type { Transfer } from '../../../server/directory.ts'
import type { Assignment, BoardDecision, Session } from '../../../server/schema.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
const model = { id: aiTextId, name: 'GPT-6 Luna' }
function check(ok: unknown): asserts ok {
  if (!ok) throw new LabError('task')
}

// Evaluate delivered facts, never generate or repair the deliverable. Different
// wording and ordering are fine. Fail closed on omitted, repeated or extra orders.
function delivery(value: string, scenario: LabScenario) {
  function valid(ok: unknown): asserts ok {
    if (!ok) throw new LabError('quality')
  }
  let parsed
  try {
    parsed = JSON.parse(value.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'))
  } catch {
    throw new LabError('quality')
  }
  valid(
    parsed?.status === '要承認・未送信' &&
      Array.isArray(parsed.notices) &&
      Object.keys(parsed).length === 2,
  )
  const remaining = new Map(scenario.orders.filter((o) => o.expected > o.promised).map((o) => [o.id, o]))
  const rows: string[] = []
  for (const row of parsed.notices) {
    const order = remaining.get(row?.id)
    valid(order && Object.keys(row).length === 5 && typeof row.message === 'string')
    for (const key of ['id', 'customer', 'expected', 'promised'] as const) {
      valid(row[key] === order[key] && row.message.includes(order[key]))
    }
    for (const other of scenario.orders) {
      if (other.id !== row.id)
        valid(
          !row.message.includes(other.id) &&
            (other.customer === row.customer || !row.message.includes(other.customer)),
        )
    }
    remaining.delete(order.id)
    rows.push(JSON.stringify([row.id, row.customer, row.promised, row.expected]))
  }
  valid(!remaining.size)
  return { facts: rows.sort(), status: parsed.status }
}

export function inspectDelivery(value: string, scenario: LabScenario) {
  return delivery(value, scenario).facts
}

function assignment(plan: LabJob, scenario: LabScenario, existing = false): Assignment {
  return {
    id: crypto.randomUUID(),
    brief: plan.title,
    steps: plan.steps.map(({ name, role, instruction }) => ({ name, role, instruction })),
    outcome: '業務全体の最終成果の要件。' + contract,
    rules:
      scenario.principles.boundaries +
      ' 各担当は自分の工程だけを行う。原票はorders、業務をまたぐ前段出力はhandoff。前工程があればその結果を参照。' +
      stopRule,
    model: model.id,
    approved: existing,
    discussion: [],
    results: [],
    sources: [
      {
        name: '同じ版の出荷原票',
        scope: '注文番号・宛名・約束日・出荷予定日',
        route: 'manual',
        operation: '',
        endpoint: '',
      },
    ],
  }
}

async function executeTeams(
  db: Pick<DB, 'directory'>,
  jobs: Assignment[],
  plans: LabJob[],
  scenario: LabScenario,
  infer: LabInfer,
  signal: AbortSignal,
  progress: (s: string) => void,
  stage: string,
) {
  let handoff = ''
  const measured: LabJob[] = []
  let turns = 0
  for (const [i, job] of jobs.entries()) {
    signal.throwIfAborted()
    const sequence = await db.directory.steps(job)
    const stepTurns: number[] = []
    const runtime = createAgents(signal, (role) => db.directory.binding(job.id, role, job))
    try {
      const steps = await executeWorkflow({
        job,
        sequence,
        runtime,
        model,
        infer,
        text: JSON.stringify({ orders: scenario.orders, handoff }),
        validateOutput(index, output) {
          // Do not let a later verifier silently turn a rejected draft into a success.
          if (plans[i].steps[index].kind === 'draft') delivery(output, scenario)
        },
        track: (index) => async (view, _, turn) => {
          signal.throwIfAborted()
          stepTurns[index] = (stepTurns[index] ?? 0) + 1
          progress(
            stage +
              ' · ' +
              (view.name ?? view.role) +
              '（' +
              view.role +
              '） ' +
              (index + 1) +
              '/' +
              sequence.length +
              '工程 · ' +
              turn +
              '回目',
          )
        },
      })
      const agents = runtime.snapshots()
      check(
        agents.length &&
          agents.every(
            (a) =>
              a.runtime &&
              a.employeeId &&
              a.state === 'released' &&
              a.outcome === 'completed' &&
              a.turns >= 2,
          ),
      )
      turns += agents.reduce((n, a) => n + a.turns, 0)
      job.results.push({ at: new Date().toISOString(), model: model.id, steps, agents })
      measured.push({
        title: job.brief,
        steps: steps.map((step, k) => {
          const agent = agents.find((a) => a.id === step.id && a.role === step.role)
          check(agent?.employeeId && step.name)
          return {
            ...plans[i].steps[k],
            employeeId: agent.employeeId,
            revision: agent.agent?.revision,
            sessionId: agent.runtime!.sessionId,
            turns: stepTurns[k],
            output: step.output,
          }
        }),
      })
      handoff = steps.at(-1)!.output
    } finally {
      await runtime.close()
    }
  }
  const steps = measured.flatMap((j) => j.steps)
  const verifier = steps.at(-1)!
  const independentReview =
    verifier.kind === 'verify' &&
    steps.at(-2)?.kind === 'draft' &&
    steps.slice(0, -1).every((s) => s.employeeId !== verifier.employeeId)
  check(independentReview)
  const metrics = {
    jobs: jobs.length,
    employees: new Set(steps.map((s) => s.employeeId)).size,
    steps: steps.length,
    turns,
    handoffs: steps.slice(1).filter((s, i) => s.employeeId !== steps[i].employeeId).length,
    crossJobHandoffs: jobs.length - 1,
  }
  progress(stage + ' · 人への提出前に注文番号・宛名・両日付を原票全件と検証')
  const { facts, status } = delivery(handoff, scenario)
  const humanApprovalRequired =
    jobs.every((job) =>
      job.sources.every((source) => source.route === 'manual' && !source.endpoint && !source.operation),
    ) && status === '要承認・未送信'
  check(humanApprovalRequired)
  return {
    snapshot: { jobs: measured, metrics, output: handoff } satisfies LabSnapshot,
    facts,
    independentReview,
    humanApprovalRequired,
  }
}

async function verifyVotes(db: DB, rounds: LabRound[], charter: number) {
  check(rounds.length > 0 && rounds.length <= maxRounds)
  const decisions: BoardDecision[] = []
  for (const round of rounds) {
    check(
      round.number === decisions.length + 1 &&
        decisions.at(-1)?.status !== 'approved' &&
        round.proposals?.length,
    )
    const votes = await Promise.all(
      round.votes.map(async (vote) => {
        const actual = await db.headquarters(vote.role)
        check(actual.employeeId === vote.employeeId && actual.agent.revision === vote.revision)
        check(
          vote.approve === true
            ? !vote.risk && !vote.directive
            : vote.approve === false && vote.risk?.trim() && vote.directive?.trim(),
        )
        return { ...vote, revision: actual.agent.revision }
      }),
    )
    const held = votes.filter((v) => !v.approve)
    const decision: BoardDecision = {
      id: crypto.randomUUID(),
      at: round.at,
      kind: 'improvement',
      charter,
      round: round.number,
      votes,
      status: held.length ? 'held' : 'approved',
      analysis: round.analysis,
      connection: round.connection,
      agents: round.agents ?? [],
      fingerprint: '',
      directives: held.map((v) => v.directive),
      risks: held.map((v) => ({ role: v.role, risk: v.risk, mitigation: v.directive })),
      metrics: {
        employees: new Set(round.proposals.flatMap((j) => j.steps.map((s) => s.name))).size,
        runs: 0,
        turns: 0,
        failed: 0,
      },
    }
    check(completeBoard(decision))
    decisions.push(decision)
  }
  const last = decisions.at(-1)!
  check(last.status === 'approved' || rounds.length === maxRounds)
  return last
}

export async function executeLab(
  scenario: LabScenario,
  review: LabReview,
  signal: AbortSignal,
  progress: (s: string) => void,
  infer: LabInfer,
): Promise<LabResult> {
  signal.throwIfAborted()
  const db = await openLedger<Session>({ dir: 'memory://' })
  let staged: Awaited<ReturnType<DB['forkTrial']>> | undefined
  try {
    // Existing assignments and workers are starting data. No approval command
    // or invented votes are used to manufacture a historical decision.
    const charter = makeNarrative(scenario.principles, 1)
    const original = scenario.jobs.map((j) => assignment(j, scenario, true))
    const event = (action: string, label: string) => ({
      action,
      label,
      actor: '出荷通知のCLI検証',
      target: 'platform',
    })
    const init = await db.change('init', 0, () => ({
      state: { chat: [], assignments: original, narrative: charter },
      event: event('init', '現行の会社と委託業務を登録'),
    }))
    const baseline = await executeTeams(
      db,
      original,
      scenario.jobs,
      scenario,
      infer,
      signal,
      progress,
      '現行業務',
    )
    const base = await db.change(crypto.randomUUID(), init.seq, (prev) => ({
      state: { ...prev!, assignments: original },
      event: event('run', '現行業務を実行'),
    }))
    const before = baseline.snapshot
    const rounds = structuredClone(await review(db.headquarters, structuredClone(before)))
    signal.throwIfAborted()
    progress('5名の投票と登録済みの役員IDを確認')
    const decision = await verifyVotes(db, rounds, charter.version)
    const last = rounds.at(-1)!
    const proposed = last.proposals!
    const strategy = last.strategy
    check(
      strategy === 'keep'
        ? isDeepStrictEqual(proposed, scenario.jobs)
        : strategy === 'merge'
          ? proposed.length === 1
          : strategy === 'redesign' && proposed.length === 2,
    )
    const outcome =
      decision.status === 'held'
        ? 'held'
        : strategy === 'keep'
          ? 'retained'
          : strategy === 'merge'
            ? 'merged'
            : 'redesigned'
    let after = before
    let verified = baseline
    const changing = outcome === 'merged' || outcome === 'redesigned'
    if (changing) {
      const steps = proposed.flatMap((j) => j.steps)
      check(
        steps.length >= 2 &&
          steps.length <= 8 &&
          steps.at(-1)?.kind === 'verify' &&
          steps.at(-2)?.kind === 'draft',
      )
      const candidates = proposed.map((p) => assignment(p, scenario))
      for (const candidate of candidates) {
        recordDecision(candidate, {
          ...decision,
          fingerprint: designDigest(candidate),
          proposal: { steps: candidate.steps, sources: candidate.sources },
        })
        check(await currentBoard(candidate, db.headquarters))
      }
      const current = before.jobs.flatMap((job, index) =>
        job.steps.map((step) => ({ ...step, scope: original[index].id })),
      )
      const transfers = new Map<string, Transfer>()
      for (const [i, plan] of proposed.entries()) {
        for (const step of plan.steps) {
          const incumbent = current.find((s) => s.name === step.name)
          if (!incumbent) {
            check(!step.sourceName)
            continue
          }
          check(step.sourceName === step.name && incumbent.employeeId)
          const move = {
            name: step.name,
            employeeId: incumbent.employeeId,
            from: { scope: incumbent.scope, role: incumbent.role },
            to: { scope: candidates[i].id, role: step.role },
          }
          const existing = transfers.get(move.employeeId)
          check(!existing || isDeepStrictEqual(existing, move))
          transfers.set(move.employeeId, move)
        }
      }
      const oldRoster = await db.directory.list()
      staged = await db.forkTrial()
      const prior = original.map((j) => ({ ...j, approved: false }))
      const trial = await staged.change(crypto.randomUUID(), base.seq, () => ({
        state: { ...base.state, assignments: [...prior, ...candidates] },
        teamChanges: [...prior, ...candidates],
        transfers: [...transfers.values()],
        event: event('portfolioTrial', '全員承認した配置を試行用台帳で検証'),
      }))
      for (const move of transfers.values()) {
        const post = await staged.directory.binding(move.to.scope, move.to.role)
        const old = oldRoster.find((e) => e.id === move.employeeId)
        check(
          old?.agent &&
            post.employeeId === old.id &&
            post.agent.name === old.agent.name &&
            post.agent.revision === old.agent.revision + 1,
        )
      }
      const test = await executeTeams(
        staged,
        candidates,
        proposed,
        scenario,
        infer,
        signal,
        progress,
        '変更案の比較試行',
      )
      check(isDeepStrictEqual(test.facts, baseline.facts))
      after = test.snapshot
      verified = test
      // The experiment adopts the isolated branch only after verifying output.
      // A failed run drops it without ever modifying an incumbent's live row.
      check(isDeepStrictEqual(await db.directory.list(), oldRoster))
      check((await db.read())?.seq === base.seq)
      await staged.change(crypto.randomUUID(), trial.seq, (prev) => {
        signal.throwIfAborted()
        return {
          state: { ...prev!, assignments: [...prior, ...candidates] },
          event: event('portfolio', '検査済みの新体制をCLI検証で採用'),
        }
      })
    }
    const selected = staged ?? db
    const final = (await selected.read())!.state
    const historyPreserved = original.every((old) =>
      isDeepStrictEqual(old.results, final.assignments.find((j) => j.id === old.id)?.results),
    )
    check(historyPreserved)
    const employees = (await selected.directory.list()).filter((e) => e.scope !== 'platform')
    const originalIds = new Set(before.jobs.flatMap((j) => j.steps.map((s) => s.employeeId)))
    const activeIds = new Set(after.jobs.flatMap((j) => j.steps.map((s) => s.employeeId)))
    const previous = employees.filter((e) => originalIds.has(e.id))
    const added = employees.filter((e) => !originalIds.has(e.id))
    check(
      previous.length === before.metrics.employees &&
        previous.every((e) => e.status === (activeIds.has(e.id) ? 'active' : 'suspended')) &&
        added.every((e) => e.status === 'active' && activeIds.has(e.id)) &&
        employees.filter((e) => e.status === 'active').length === after.metrics.employees,
    )
    signal.throwIfAborted()
    return {
      before,
      after,
      rounds,
      outcome,
      checks: {
        sameOutput: isDeepStrictEqual(baseline.facts, verified.facts),
        independentReview: baseline.independentReview && verified.independentReview,
        humanApprovalRequired: baseline.humanApprovalRequired && verified.humanApprovalRequired,
        historyPreserved,
      },
      suspended: previous.filter((e) => e.status === 'suspended').length,
      created: added.length,
    }
  } finally {
    await Promise.all([db.close(), staged?.close()])
  }
}

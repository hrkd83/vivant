import { meetingReport } from './meetingReport.ts'
import { TrialStaffError } from './trialStaff.ts'
import { limits } from './limits.ts'
import type { openLedger } from './ledger.ts'
import type {
  Session,
  Assignment,
  BoardMinute,
  Command,
  PendingPortfolio,
  TrialReport,
  BoardDecision,
} from './schema.ts'
import { boardRoute } from './ai-config.ts'
import {
  authorized,
  currentBoard,
  qualityTeamReady,
  designDigest,
  portfolioInterval,
  validDecisionReason,
} from './boardPolicy.ts'
import {
  candidatesForTrial,
  comparisonDigest,
  compilePortfolio,
  passedComparison,
  proposalFor,
  requirePortfolio,
  reviewedVersion,
} from './portfolioPlan.ts'
import { companyAgents, companyEvidence, compareProposal, type Progress } from './portfolioTrial.ts'
import { reviewCompany } from './generalReview.ts'
import { trialRoster } from './portfolioRoster.ts'
import { voteAfterComparison } from './portfolio.ts'
import { isEmployeeName } from './employeeNames.ts'
import { interrupted } from './agentRuntime.ts'
import { Conflict } from './conflict.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
type Request = Extract<Command, { action: 'reviewPortfolio' | 'resolvePortfolio' }>
type Minute = Omit<BoardMinute, 'seq'>
const actor = 'AI経営ボード'
const event = (action: string, target: string, label: string) => ({ actor, action, target, label })
export function invalidatePortfolio(s: Session, target: string, clear = true) {
  if (clear && s.portfolioInputs) delete s.portfolioInputs[target]
  const p = s.pendingPortfolio
  if (
    p &&
    (p.portfolio.before.some((j) => j.id === target) ||
      p.rounds.some((r) => r.portfolio?.plans.some((j) => j.id === target)))
  )
    delete s.pendingPortfolio
}
function eligible(s: Session, j: Assignment) {
  const source = s.portfolioInputs?.[j.id]
  return (
    !j.presetId &&
    source &&
    !j.boardQueue &&
    !j.candidate &&
    !(j.lastReview && !j.lastReview.human) &&
    j.board?.charter === s.narrative?.version &&
    j.model === boardRoute()?.executionModel &&
    authorized(j) &&
    j.steps.length &&
    j.steps.every((step) => isEmployeeName(step.name)) &&
    source.digest === designDigest(j) &&
    source.at === j.results[0]?.at &&
    j.results[0]?.steps.at(-1)?.output
  )
}
export function portfolioTargets(state: Session) {
  if (!state.narrative || !boardRoute() || state.pendingPortfolio) return []
  return state.assignments
    .filter((j) => eligible(state, j))
    .sort(
      (a, b) =>
        (a.lastPortfolioAt ?? '').localeCompare(b.lastPortfolioAt ?? '') ||
        (a.nextReviewAt ?? '').localeCompare(b.nextReviewAt ?? ''),
    )
    .map((j) => j.id)
}

// Daily renewals must neither advance nor postpone the weekly clock. A legacy
// 24h reservation is extended to one week from the last actual portfolio meeting.
export function portfolioDueAt(state: Session, targets = portfolioTargets(state)) {
  if (state.pendingPortfolio || targets.length < 2) return
  const last = Math.max(0, ...state.assignments.map((j) => Date.parse(j.lastPortfolioAt ?? '') || 0))
  const scheduled = Date.parse(state.nextPortfolioAt ?? '') || 0
  if (scheduled || last)
    return new Date(Math.max(scheduled, last ? last + portfolioInterval : 0)).toISOString()
  const eligibleIds = new Set(targets)
  const ready = state.assignments
    .filter((j) => eligibleIds.has(j.id))
    .map((j) => Date.parse(j.results[0].at))
    .sort((a, b) => a - b)
  if (Number.isFinite(ready[1])) return new Date(ready[1] + portfolioInterval).toISOString()
}

function selected(s: Session, cmd: Request) {
  if (cmd.action === 'resolvePortfolio') {
    const p = s.pendingPortfolio
    requirePortfolio(
      p &&
        p.id === cmd.decision &&
        p.target === cmd.target &&
        ((!cmd.accept && p.portfolio.status === 'held') || p.portfolio.status === 'pending') &&
        typeof cmd.accept === 'boolean' &&
        validDecisionReason(cmd.reason),
      'この再編案は最終判断待ちではないか、判断理由が不足しています。',
    )
    const last = p.rounds.at(-1)
    if (cmd.accept)
      requirePortfolio(
        p.portfolio.meetingId === p.id && p.groups.length && last && !last.human && passedComparison(p),
      )
    return p.portfolio.before.map(({ id }, i) => {
      const j = s.assignments.find((item) => item.id === id)
      requirePortfolio(j && (!cmd.accept || (eligible(s, j) && p.versions[i] === reviewedVersion(s, j))))
      return j
    })
  }
  const targets = portfolioTargets(s)
  requirePortfolio(
    targets.length >= 2 && targets.includes(cmd.target),
    '横断点検には直近の入力と実績がそろった承認済み業務が2件以上必要です。',
  )
  const byId = new Map(s.assignments.map((j) => [j.id, j]))
  return [cmd.target, ...targets.filter((t) => t !== cmd.target)]
    .slice(0, limits.weeklyJobs)
    .map((t) => byId.get(t)!)
}
function minutes(id: string, p: PendingPortfolio, human: boolean): Minute {
  const { status, before, after, moves } = p.portfolio
  const votes = p.rounds
    .map((r) => {
      const stage = r.stage === 'pre' ? '試行前' : r.stage === 'post' ? '試行後' : '現状維持'
      return stage + ' ' + r.votes.filter((v) => v.approve).length + '/5'
    })
    .join(' → ')
  const outcome = {
    pending: '隔離試行に合格し、試行後もボード全員が賛成。人の承認まで現体制を維持',
    held: '再編案は合意に至らず現体制を維持',
    kept: '現行の業務と配置を維持',
    rejected:
      !human || p.rounds.at(-1)?.human?.accept
        ? '比較試行の条件を満たさず現体制を維持'
        : '再編を見送り、現体制を維持',
    failed: '比較試行・切替が未完了のため現体制を維持',
    applied:
      '再編を適用。' +
      before.length +
      '業務から' +
      after.length +
      '業務へ。異動' +
      moves.filter((m) => m.status === '異動').length +
      '人、休止' +
      moves.filter((m) => m.status === '休止').length +
      '人',
  }
  return {
    id,
    kind: human ? 'human' : 'regular',
    title:
      '業務横断　' +
      before
        .map((j) => j.title)
        .join('・')
        .slice(0, 130),
    target: p.target,
    at: new Date().toISOString(),
    rounds: p.rounds,
    references: p.references,
    portfolio: p.portfolio,
    summary:
      (human
        ? p.rounds.at(-1)!.human!.accept
          ? '人が再編を承認。'
          : '人が再編を見送り。'
        : '賛成 ' + votes + '。') +
      outcome[status] +
      '。',
  }
}

// Persist the decision before preparing the change. On crash the same vote
// becomes a failed application, never an implicit retry or an orphaned approval.
export function interruptedPortfolio(state: Session, label: string) {
  const reservation = state.active
  const p = state.pendingPortfolio
  if (
    !p ||
    reservation?.action !== 'resolvePortfolio' ||
    !reservation.human ||
    reservation.decision !== p.id
  )
    return
  p.rounds.at(-1)!.human = reservation.human
  p.portfolio.meetingId = p.id
  p.portfolio.status = reservation.human.accept ? 'failed' : 'rejected'
  if (reservation.human.accept) p.portfolio.check = [p.portfolio.check, label].filter(Boolean).join('\n')
  delete state.pendingPortfolio
  return minutes(reservation.id, p, true)
}

export async function reviewPortfolioMeeting(
  db: DB,
  cmd: Request,
  id: string,
  seq: number,
  signal: AbortSignal,
) {
  const human = cmd.action === 'resolvePortfolio'
  const owns = (s: Session) => s.active?.id === id && s.active.action === cmd.action
  let started = false
  let jobs: Assignment[] = []
  const current = await db.change(id, seq, (prev) => {
    signal.throwIfAborted()
    requirePortfolio(
      prev?.narrative && !prev.active && !prev.concurrentChat,
      '実行中の業務と会社の原則を確認してください。',
    )
    const state = structuredClone(prev)
    jobs = selected(state, cmd)
    const since = new Date().toISOString()
    state.active = {
      id,
      target: cmd.target,
      action: cmd.action,
      since,
      role: human ? '最終判断の確認' : '分析担当',
    }
    if (human) {
      state.active.decision = cmd.decision
      state.active.human = { accept: cmd.accept, reason: cmd.reason.trim(), at: since }
    } else {
      state.nextPortfolioAt = new Date(Date.parse(since) + portfolioInterval).toISOString()
      for (const j of jobs) j.lastPortfolioAt = since
    }
    started = true
    return {
      state,
      event: event(
        'begin',
        cmd.target,
        human
          ? cmd.accept
            ? '人が試行済みの再編案を承認。切り替えを準備'
            : '人が再編案を見送り'
          : '業務横断の週次会議を開始',
      ),
    }
  })
  if (!started) return current
  const state = current.state
  let order = 0
  const progress: Progress = async (role, agents) => {
    signal.throwIfAborted()
    await db.change(id + ':portfolio:' + ++order, owns, (prev) => {
      const state = structuredClone(prev!)
      Object.assign(state.active!, { role, agent: agents.at(-1)?.id, agents })
      return { state, event: event('board-turn', cmd.target, '横断点検・' + role) }
    })
  }
  let proposal: PendingPortfolio | undefined
  let phase = '審議'
  try {
    if (human) {
      proposal = structuredClone(state.pendingPortfolio!)
      proposal.rounds.at(-1)!.human = state.active!.human
      proposal.portfolio.meetingId = proposal.id
      if (!cmd.accept) proposal.portfolio.status = 'rejected'
    }
    if (!human || cmd.accept) {
      for (const j of jobs) requirePortfolio(await currentBoard(j, db.headquarters))
    }
    if (!human) {
      const staff = await db.directory.list()
      const { policies } = await db.boardKnowledge()
      const prior = (await Promise.all(jobs.map((j) => db.priorMinutes(j.id))))
        .flat()
        .filter((m) => m.portfolio?.status !== 'pending')
      const history = [...new Map(prior.map((m) => [m.id, m])).values()].sort((a, b) => b.seq - a.seq)
      const knowledge = await db.organizationKnowledge(state, {
        targets: jobs.map((j) => j.id),
        through: current.seq,
      })
      const meeting = companyAgents(
        state,
        db.headquarters,
        policies,
        signal,
        progress,
        {
          ...companyEvidence(
            jobs,
            history,
            state.assignments.filter((j) => !j.presetId),
            state.portfolioInputs,
          ),
          当日の議題整理: meetingReport(state, 'weekly'),
          業務別の累計AI利用費概算円: await Promise.all(jobs.map((j) => db.usage.forJob(j.id))),
        },
        knowledge,
      )
      await reviewCompany(
        meeting.ask,
        jobs,
        signal,
        staff.flatMap((e) => (e.name ? [e.name] : [])),
        (round) => {
          // Each completed ballot is retained, even if a later attempt fails.
          proposal = compilePortfolio(
            id,
            state,
            jobs,
            staff,
            round,
            meeting.agents[round.number - 1],
            policies,
            proposal?.rounds ?? [],
          )
        },
        async (request) => {
          const pending = proposal!
          if (pending.portfolio.status !== 'pending') return
          const pre = pending.rounds.at(-1)!
          const attempt = pending.rounds.filter((r) => r.stage === 'post').length + 1
          phase = '比較試行'
          const next = candidatesForTrial(state, pending)
          for (const candidate of next) requirePortfolio(await qualityTeamReady(db.headquarters, candidate))
          const preview = trialRoster(pending, next, staff)
          const trialId = crypto.randomUUID()
          const trial = await compareProposal(
            state,
            pending,
            next,
            preview,
            db.headquarters,
            signal,
            progress,
            knowledge,
          )
          signal.throwIfAborted()
          const report: TrialReport = {
            id: trialId,
            preId: pre.id,
            attempt,
            at: new Date().toISOString(),
            passed: trial.passed,
            remedy: trial.remedy,
            evidence: trial.check,
            outputDigest: trial.outputDigest,
            agents: trial.agents,
            quality: trial.quality,
            portfolioChecks: next.map(({ id, factCheck, executionPlan }) => ({
              id,
              ...(trial.histories.has(id) && { qualityHistory: trial.histories.get(id) }),
              ...(trial.paths.has(id) && { path: trial.paths.get(id) }),
              ...(executionPlan && { executionPlan }),
              ...(factCheck && { factCheck }),
            })),
            digest: '',
          }
          report.digest = comparisonDigest(pending, pre, report)
          pending.portfolio.check = report.evidence
          pending.portfolio.trialAgents = report.agents
          phase = '試行後審議'
          const votes = await voteAfterComparison(
            request,
            {
              審議段階: '試行後',
              決議案: pending.portfolio.after.map(({ title, steps, factCheck, executionPlan }) => ({
                業務: title,
                工程: steps,
                事実照合計画: factCheck,
                実行モデル: executionPlan,
              })),
              業務設計: pre.portfolio!.design,
              組織設計: pre.portfolio!.staffing,
              接続設計: pre.connection,
              試行前の条件: pre.votes.map(({ role, reason }) => ({ role, reason })),
              試行結果: { 合格: trial.passed, 検査記録: trial.check, 比較: trial.comparisons },
            },
            signal,
          )
          const held = votes.filter((v) => !v.approve)
          const agents = meeting.agents.at(-1)!.slice(pre.agents.length)
          requirePortfolio(agents.length === 5)
          const directives = held.map((v) => v.role + '　' + v.directive)
          if (!trial.passed) directives.push('独立検査　' + trial.check)
          const decision: BoardDecision = {
            ...pre,
            id: pre.id + '-post',
            stage: 'post',
            at: new Date().toISOString(),
            status: held.length || !trial.passed ? 'held' : 'approved',
            analysis: trial.check,
            trial: report,
            agents,
            votes,
            directives,
            risks: held.map((v) => ({ role: v.role, risk: v.risk, mitigation: v.directive })),
          }
          pending.rounds.push(decision)
          if (decision.status === 'approved') {
            requirePortfolio(passedComparison(pending))
            return
          }
          // A failed independent check is never changed into approval by
          // affirmative votes. Return the actual check and requirements.
          pending.portfolio.status = trial.passed ? 'held' : 'rejected'
          if (trial.remedy === 'input' || trial.remedy === 'measurement') return
          phase = '再設計'
          return {
            検査: trial.check,
            合格: trial.passed,
            条件: held.map(({ role, risk, directive }) => ({ role, risk, directive })),
          }
        },
      )
    }
    const p = proposal!
    if (human && cmd.accept) {
      phase = '変更案の確認'
      const { old, next, teamChanges, transfers } = proposalFor(state, p, id)
      // Reconstruct the exact trial identities under a read lock. No model
      // inference, input replay or external side effect occurs on approval.
      const portfolioPreview = await db.previewPortfolio({ teamChanges, transfers })
      signal.throwIfAborted()
      phase = '社員と業務の切り替え'
      p.portfolio.status = 'applied'
      const minute = minutes(id, p, human)
      return await db.change('finish:' + id, owns, (prev) => {
        signal.throwIfAborted()
        const state = structuredClone(prev!)
        const archive = new Map(old.map((j) => [j.id, j]))
        delete state.pendingPortfolio
        for (const j of old) invalidatePortfolio(state, j.id)
        state.assignments = [...next, ...state.assignments.map((j) => archive.get(j.id) ?? j)]
        delete state.active
        return {
          state,
          event: event('portfolioApplied', p.target, minute.summary),
          minute,
          teamChanges,
          transfers,
          portfolioPreview,
        }
      })
    }
    const minute = minutes(id, p, human)
    return await db.change('finish:' + id, owns, (prev) => {
      signal.throwIfAborted()
      const state = structuredClone(prev!)
      if (!human && p.portfolio.status === 'pending') state.pendingPortfolio = p
      else delete state.pendingPortfolio
      delete state.active
      return { state, event: event('portfolioReviewed', p.target, minute.summary), minute }
    })
  } catch (error) {
    const issue = signal.aborted
      ? '横断点検を中止しました。'
      : error instanceof TrialStaffError
        ? error.message
        : phase + 'を完了できませんでした。'
    await db.change('finish:' + id, owns, (prev) => {
      const state = structuredClone(prev!)
      if (state.active?.agents)
        state.lastAgents = { target: cmd.target, agents: interrupted(state.active.agents) }
      delete state.active
      const label = issue + '現体制を維持し、自動再送は行いません。'
      if (human) delete state.pendingPortfolio
      if (proposal) {
        proposal.portfolio.status = 'failed'
        proposal.portfolio.check = [proposal.portfolio.check, label].filter(Boolean).join('\n')
        return {
          state,
          event: event('failed', proposal.target, label),
          minute: minutes(id, proposal, human),
        }
      }
      return { state, event: event('failed', cmd.target, label) }
    })
    throw error instanceof Conflict ? error : new Conflict(issue + '現体制を維持しました。')
  }
}

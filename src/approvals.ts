import type {
  Assignment,
  BoardDecision,
  BoardMinute,
  Dashboard,
  PendingPortfolio,
} from '../server/schema.ts'
import { pendingDecision } from './overview.ts'

export type Approval = {
  id: string
  kind: 'weekly' | 'launch' | 'daily'
  status: 'pending' | 'approved' | 'rejected' | 'reconsider'
  title: string
  at: string
  rounds: BoardDecision[]
  job?: Assignment
  pending?: PendingPortfolio
  minute?: BoardMinute
  source?: BoardMinute
  history: BoardMinute[]
}

// Minutes are evidence, never authority to issue another decision. In particular
// an old weekly proposal retains its original "pending" status after a vote.
function openRequests(data: Dashboard, minutes: BoardMinute[]) {
  const { active, assignments, pendingPortfolio: pending } = data.state
  const excluded = new Set<string>()
  for (const m of minutes) {
    if (m.kind !== 'human' && !m.related?.some((link) => link.relation === 'decision')) continue
    excluded.add(m.portfolio?.meetingId ?? m.id)
    for (const round of m.rounds) excluded.add(round.id)
  }
  if (active?.decision) excluded.add(active.decision)
  const items: Approval[] = []
  const last = pending?.rounds.at(-1)
  if (
    pending?.id &&
    last?.id &&
    !last.human &&
    !excluded.has(pending.id) &&
    !excluded.has(last.id) &&
    (pending.portfolio.status === 'pending' || pending.portfolio.status === 'held') &&
    active?.action !== 'resolvePortfolio'
  ) {
    items.push({
      id: pending.id,
      kind: 'weekly',
      status: 'pending',
      pending,
      title: '業務横断　' + pending.portfolio.before.map((j) => j.title).join('・'),
      at: last.at,
      rounds: pending.rounds,
      history: [],
    })
    excluded.add(pending.id)
    excluded.add(last.id)
  }
  for (const job of assignments) {
    const decision = pendingDecision(job)
    if (!decision?.id || excluded.has(decision.id)) continue
    items.push({
      id: decision.id,
      kind: job.approved ? 'daily' : 'launch',
      status: 'pending',
      job,
      title: job.title ?? job.brief,
      at: decision.at,
      rounds: [decision],
      history: [],
    })
    excluded.add(decision.id)
  }
  return items
}

export function pendingApprovalCount(data: Dashboard) {
  return openRequests(data, data.boardKnowledge?.minutes ?? []).length
}

// Overlap is by actual job ID. A proposed successor only enters the lineage
// once adopted. Job titles and the weekly meeting's lead job can both change.
function subjects(report: PendingPortfolio['portfolio'] | undefined, target: string) {
  if (!report?.before.length) return [target]
  const jobs = report.status === 'applied' ? [...report.before, ...report.after] : report.before
  return jobs.map((j) => j.id)
}

export function listApprovals(data: Dashboard, minutes = data.boardKnowledge?.minutes ?? []): Approval[] {
  const records = [...new Map(minutes.map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq)
  const byMeeting = new Map<string, BoardMinute>()
  const byDecision = new Map<string, BoardMinute>()
  const bySubject = new Map<string, BoardMinute[]>()
  const jobs = new Map(data.state.assignments.map((j) => [j.id, j]))
  const items = new Map(openRequests(data, records).map((item) => [item.id, item]))
  for (const m of records) {
    for (const id of subjects(m.portfolio, m.target)) {
      const group = bySubject.get(id) ?? []
      group.push(m)
      bySubject.set(id, group)
    }
    if (m.kind !== 'human') {
      byMeeting.set(m.id, m)
      for (const r of m.rounds) byDecision.set(r.id, m)
      continue
    }
    const last = m.rounds.at(-1)
    if (!last?.id || typeof last.human?.accept !== 'boolean') continue
    const source = byDecision.get(last.id)
    const id = m.portfolio ? (m.portfolio.meetingId ?? source?.id ?? m.id) : last.id
    const daily = source ? source.kind === 'regular' : !!last.period || last.kind === 'health'
    items.set(id, {
      id,
      kind: m.portfolio ? 'weekly' : daily ? 'daily' : 'launch',
      status: !last.human.accept ? 'rejected' : m.portfolio || !last.stage ? 'approved' : 'reconsider',
      title: (!m.portfolio && jobs.get(m.target)?.title) || m.title,
      at: last.human.at || m.at,
      rounds: m.rounds,
      minute: m,
      job: m.portfolio ? undefined : jobs.get(m.target),
      history: [],
    })
  }

  for (const item of items.values()) {
    const weekly = item.kind === 'weekly'
    const target = item.minute?.target ?? item.pending?.target ?? item.job!.id
    const source = weekly ? byMeeting.get(item.id) : byDecision.get(item.id)
    if (source && source.target === target && !!source.portfolio === weekly) {
      item.source = source
      item.rounds = source.rounds
      item.title = item.job?.title ?? source.title
    }
    const related = new Set<BoardMinute>()
    for (const id of subjects(item.pending?.portfolio ?? item.minute?.portfolio, target)) {
      for (const m of bySubject.get(id) ?? []) {
        if (!!m.portfolio !== weekly || m.seq >= (item.minute?.seq ?? Infinity)) continue
        if (item.source ? m.seq > item.source.seq : m.at > item.at) continue
        related.add(m)
      }
    }
    item.history = [...related].sort((a, b) => a.seq - b.seq)
  }
  return [...items.values()].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.at.localeCompare(a.at),
  )
}

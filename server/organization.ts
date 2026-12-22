import { overview } from '../src/overview.ts'
import { employeeMatch, nameLookup } from './employeeNames.ts'
import { employeeGroup } from './headquarters.ts'
import type { Employee } from './agentTypes.ts'
import { jobTitle, type Dashboard, type Result, type Session } from './schema.ts'

type Scope = { target?: string; query?: string; now?: Date }

// Keep the original postings for restoration, outside the current workspace
// and the headcounts reported to Hayato.
export function visibleDirectory(state: Session, employees: Employee[]) {
  if (!state.trash?.length) return employees
  const hidden = new Set(state.trash.map(({ job }) => job.id))
  return employees.filter((employee) => !hidden.has(employee.scope))
}

// A brief may contain pasted data. Only a short first-line label may leave this view.
// Withhold the entire label if it looks like a credential, address or path.
export function label(value: string, limit: number) {
  const line = value
    .split(/[\r\n]/, 1)[0]
    .normalize('NFKC')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
  if (
    !line ||
    /[\\/@]|https?:|www\.|[a-z\d-]+\.[a-z]{2,}\b|(?:\d+\.){3}\d+|\d{9}|[a-z\d_-]{24}/i.test(line) ||
    /password|passwd|secret|token|api[ _-]?key|authorization|bearer|key\s*[:=]|sk-/i.test(line) ||
    /パスワード|認証情報|秘密鍵|トークン|APIキー|アクセスキー|キー\s*[:=]/i.test(line)
  )
    return '非表示'
  return shorten(line, limit)
}

function shorten(value: string, limit: number) {
  const letters = Array.from(value)
  return letters.length > limit ? letters.slice(0, limit).join('') + '…' : value
}

// Adjacent pairs let a Japanese question match part of a title without spaces.
function relevance(query: string) {
  const text = query.normalize('NFKC').toLowerCase()
  const pairs = new Set<string>()
  for (let i = 1; i < text.length; i++) pairs.add(text.slice(i - 1, i + 1))
  return (value: string) => {
    if (!text || value === '非表示') return 0
    const name = value.toLowerCase()
    if (name.length > 1 && text.includes(name)) return 100 + name.length
    let score = 0
    for (let i = 1; i < name.length; i++) if (pairs.has(name.slice(i - 1, i + 1))) score++
    return score
  }
}

function organizationView(data: Dashboard, { target, query = '', now = new Date() }: Scope) {
  const assignments = data.state.assignments.filter((job) => target === undefined || job.id === target)
  const run = data.state.active
  const former = new Map(
    assignments.filter((j) => j.supersededBy?.length).map((j) => [j.id, label(jobTitle(j), 48)]),
  )
  const pending = new Set(data.state.pendingPortfolio?.portfolio.before.map((j) => j.id))
  const active = run?.action === 'run' && assignments.some((job) => job.id === run.target) ? run : undefined
  // Filter before calculating counts. Keep the same statuses, step numbering and JST day as 作戦室.
  const { jobs, today, results, agents } = overview(
    { ...data, state: { assignments, chat: [], active, narrative: data.state.narrative } },
    now,
  )
  const running = jobs.find((item) => item.status === 'running')
  const counts: Record<string, number> = {}
  let presets = 0
  for (const { job, label } of jobs) {
    counts[label] = (counts[label] ?? 0) + 1
    if (job.presetId) presets++
  }
  // Share only AI names, role labels and aggregates with the liaison. Opaque employee,
  // Entra, and HR identifiers are for the local UI and audit trail.
  const staff =
    data.directory &&
    visibleDirectory(data.state, data.directory).filter((e) => target === undefined || e.scope === target)
  const nameOf = nameLookup(staff)
  function roleLabel(entry: { role: string; name?: string; employeeId?: string }) {
    const role = label(entry.role, 20)
    const name = nameOf(entry)
    return name ? name + '（' + role + '）' : role
  }
  const directory = staff && {
    本部在籍: staff.filter((e) => e.status === 'active' && employeeGroup(e) === 'headquarters').length,
    経営ボード在籍: staff.filter((e) => e.status === 'active' && employeeGroup(e) === 'board').length,
    業務在籍: staff.filter((e) => e.status === 'active' && employeeGroup(e) === 'employees').length,
    休止: staff.filter((e) => e.status === 'suspended' && employeeGroup(e) === 'employees').length,
    退役: staff.filter((e) => e.status === 'retired' && employeeGroup(e) === 'employees').length,
  }
  const status = {
    時点: now.toISOString(),
    台帳版: data.seq,
    対象: target === undefined ? '全体' : '指定業務',
    ...(directory && { AI社員名簿: directory }),
    集計: {
      // Keep the dashboard total. Without presets all jobs are individual, so omit the breakdown.
      委託業務: jobs.length,
      ...(presets > 0 && { 標準定例: presets, 個別委託: jobs.length - presets }),
      状態別: counts,
      承認済み: jobs.filter(({ job }) => job.approved).length,
      稼働中のAI社員: agents,
      完了回数: results.length,
      本日の成果物数_日本時間: today,
    },
    実行中:
      active && running
        ? {
            依頼: label(jobTitle(running.job), 48),
            開始: active.since,
            工程数: running.job.steps.length,
            ...(active.agent
              ? {
                  職務: roleLabel(active.agents?.find((a) => a.id === active.agent) ?? active),
                  工程番号: running.activeStep < 0 ? null : running.activeStep + 1,
                  待機中の職務: active.agents?.filter((a) => a.state === 'waiting').map(roleLabel),
                  回収済みの職務: active.agents?.filter((a) => a.state === 'released').map(roleLabel),
                }
              : { 状態: '資料の準備中・担当未生成' }),
          }
        : null,
  }

  // The sorted result history survives later edits to the team's design.
  const latest = new Map<string, Result>()
  for (const { job, result } of results) if (!latest.has(job.id)) latest.set(job.id, result)
  const score = relevance(query)
  const byName = employeeMatch(query)
  const memberScore = (entry: { role: string; name?: string; employeeId?: string }) =>
    Math.max(score(label(entry.role, 20)), byName(nameOf(entry)))
  const ranked = jobs
    .map(({ job, label: state }) => {
      const previous = latest.get(job.id)
      const released =
        previous?.agents
          ?.filter((a) => a.state === 'released')
          .sort((a, b) => (a.endedAt ?? '').localeCompare(b.endedAt ?? '')) ?? previous?.steps
      const predecessors = job.predecessors?.flatMap((id) => former.get(id) ?? [])
      const row = {
        依頼: label(jobTitle(job), 48),
        区分: job.presetId ? '標準定例' : '個別委託',
        ...(job.valueGroup && {
          表示上のチーム: label(job.valueGroup.title, 48),
          提供価値: label(job.valueGroup.outcome, 96),
        }),
        ...(predecessors?.length ? { 再編前の業務: predecessors } : {}),
        ...(pending.has(job.id) ? { 横断再編: '人間の最終判断待ち。現体制で継続中' } : {}),
        状態: state,
        承認済み: !!(
          job.approved &&
          (job.board?.status === 'approved' ||
            job.board?.human?.accept ||
            (!job.board && job.presetApproval))
        ),
        試行と審議: job.candidate
          ? '試行前審議を通過。試行用の入力待ち'
          : job.reviewError ||
            job.boardError ||
            (job.lastReview
              ? job.lastReview.human
                ? job.lastReview.human.accept
                  ? '再検討を依頼'
                  : '見送り'
                : '保留・人の判断待ち'
              : job.board?.stage === 'post'
                ? '試行後の承認済み'
                : !job.board && job.approved && job.presetApproval
                  ? '製品の標準設計として承認済み。個別の開始審議は不要'
                  : undefined),
        経営ボード: job.board && {
          審議回: job.board.round,
          賛成: job.board.votes.filter((v) => v.approve).length,
          決議: job.board.human
            ? job.board.human.accept
              ? job.board.status === 'approved'
                ? '全員合意・人が承認'
                : '人間による例外許可'
              : '見送り'
            : job.board.status === 'approved'
              ? '全員承認'
              : '人間判断待ち',
          次回定例会議: job.nextReviewAt,
        },
        設計職務順: job.steps.map(roleLabel),
        完了回数: job.results.length,
        最終完了: previous?.at,
        前回の回収済み職務順: released?.map(roleLabel),
      }
      const planned = Math.max(
        score(row.依頼),
        score(label(job.brief, 48)),
        ...(predecessors ?? []).map(score),
        ...job.steps.map(memberScore),
      )
      const past = Math.max(0, ...(released ?? []).map(memberScore))
      const match = Math.max(planned, past)
      const priority = active?.target === job.id ? Infinity : match
      const completed = data.events[0]?.action === 'run' && data.events[0].target === job.id && !!previous
      return {
        row,
        priority,
        recent: Number(job === results[0]?.job),
        match,
        pastMatch: past > planned,
        completed,
      }
    })
    .sort((a, b) => b.priority - a.priority || b.recent - a.recent)
  return { status, ranked }
}

export function organizationContext(
  data: Dashboard,
  { budget = 4200, ...scope }: Scope & { budget?: number } = {},
): string {
  if (!Number.isSafeInteger(budget) || budget < 2)
    throw new RangeError('組織情報の文字数を確認してください。')
  const { status, ranked } = organizationView(data, scope)
  const view = { ...status, 業務: [] as (typeof ranked)[number]['row'][], 省略件数: ranked.length }
  let remaining = budget - JSON.stringify(view).length
  if (remaining < 0) {
    const omitted = JSON.stringify({ 省略件数: ranked.length })
    return omitted.length <= budget ? omitted : '{}'
  }
  for (const { row } of ranked) {
    const size = JSON.stringify(row).length + (view.業務.length ? 1 : 0)
    if (size > remaining) continue
    view.業務.push(row)
    view.省略件数--
    remaining -= size
  }
  return JSON.stringify(view)
}

const encoder = new TextEncoder()
// Count the nested JSON escaping used when the data channel wraps this string.
// Shorten labels only, never the envelope, a count or a timestamp.
function voiceLine(seq: number, fields: (limit: number) => object) {
  for (const limit of [48, 24, 16, 12, 8, 6, 4, 3, 2]) {
    const text = '台帳' + JSON.stringify({ 台帳版: seq, ...fields(limit) })
    if (encoder.encode(JSON.stringify(text)).length <= 350) return text
  }
}

export function voiceStatus(data: Dashboard, scope: Scope = {}): string[] {
  const { status, ranked } = organizationView(data, scope)
  const { 集計: totals, 実行中: running } = status
  const summary = voiceLine(status.台帳版, (limit) => ({
    対象: status.対象,
    委託業務: totals.委託業務,
    承認待ち: totals.状態別.承認待ち ?? 0,
    稼働中のAI社員: totals.稼働中のAI社員,
    ...(status.AI社員名簿 && { AI社員名簿: status.AI社員名簿 }),
    本日の成果物数_日本時間: totals.本日の成果物数_日本時間,
    実行中: running ? shorten(running.依頼, limit) : null,
    ...(running &&
      ('職務' in running
        ? {
            職務: shorten(running.職務, limit),
            工程: running.工程番号 ? running.工程番号 + '/' + running.工程数 : undefined,
          }
        : { 状態: running.状態 })),
  }))
  const messages = summary ? [summary] : []
  // Work in progress is always first, but a different job may be the best match.
  const [first, second] = ranked
  const best = second && second.match > first.match ? second : first
  const selected = best?.match ? best : ranked.find((item) => item.completed)
  if (!selected) return messages
  const { row } = selected
  const past = selected.pastMatch || (selected.completed && !selected.match)
  const detail = voiceLine(status.台帳版, (limit) => ({
    依頼: shorten(row.依頼, Math.max(limit, 8)),
    状態: row.状態,
    最終完了: row.最終完了,
    ...(past
      ? { 前回の回収済み職務順: row.前回の回収済み職務順?.map((role) => shorten(role, limit)) }
      : { 設計職務順: row.設計職務順.map((role) => shorten(role, limit)) }),
  }))
  if (detail) messages.push(detail)
  return messages
}

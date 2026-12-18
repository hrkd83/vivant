import type { LabJob, LabResult, LabRound, LabRun, LabStep } from './labTypes.ts'
import { headquartersName } from '../../../server/headquarters.ts'

const label = (run: LabRun) =>
  run.engine === 'autonomous'
    ? run.origin === 'cli'
      ? '自律実行・CLI検証'
      : '自律実行'
    : run.mode === 'live'
      ? '旧方式・審議のみ実モデル'
      : '旧方式・模擬' + (run.mode === 'approve' ? '承認' : '保留')
const outcomes = {
  merged: '統合を承認',
  redesigned: '再設計を承認',
  held: '人間の判断待ち',
  retained: '現行の業務を維持',
}
const strategies = { keep: '現状維持', merge: '業務統合', redesign: '再設計' }
const metrics = {
  jobs: '委託業務',
  employees: 'AI社員',
  steps: '工程',
  handoffs: '引き継ぎ',
  crossJobHandoffs: '業務間の引き継ぎ',
  turns: '業務の推論回数',
}
const metricKeys = Object.keys(metrics) as (keyof typeof metrics)[]
const statuses = { running: '実験中', failed: '実験に失敗', cancelled: '中止済み', completed: '実験完了' }
const changed = (result: LabResult) => result.outcome === 'merged' || result.outcome === 'redesigned'
function checks(result: LabResult, autonomous: boolean) {
  return {
    sameOutput: !changed(result)
      ? '現行の成果を保持'
      : autonomous
        ? '対象・注文番号・宛名・日付が一致'
        : '案内文が一致',
    independentReview: '作成と照合を分離',
    humanApprovalRequired: '人の承認を維持',
    historyPreserved: '業務の履歴を保持',
  }
}
const date = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
const timestamp = (at: string) => date.format(new Date(at))
const verdict = (run: LabRun) =>
  run.status === 'completed' && run.result ? outcomes[run.result.outcome] : statuses[run.status]

function advisors(record: LabRound) {
  return [
    ['分析担当', record.analysis],
    ['業務デザイナー', record.design],
    ['組織デザイナー', record.staffing],
    ['接続設計担当', record.connection ?? ''],
  ].filter(([, text]) => text)
}

function scope(run: LabRun) {
  if (run.engine === 'autonomous')
    return run.staffing === 'redeploy'
      ? 'Vivantのエージェントが業務を実行し、既存社員の続投・再配置も含めて組織の見直しを審議します。'
      : '以前の自律実行の記録です。当時は業務を変更する場合、担当全員を交代させる仕様でした。'
  return run.mode === 'live'
    ? '旧方式の記録です。実モデルは分析・設計・投票に使い、業務処理は固定の手順で実行しました。'
    : '旧方式の記録です。分析・設計・投票に模擬応答を使い、業務処理は固定の手順で実行しました。'
}

function modelUsage(run: LabRun) {
  if (run.engine !== 'autonomous') return []
  const board = run.boardCalls
  const calls = (n: number | undefined) => (n === undefined ? '' : '　' + n + ' 回')
  return run.boardModel
    ? [
        '実務担当　GPT-6 Luna　推論強度 low' + calls(board === undefined ? undefined : run.calls - board),
        '分析・業務設計・組織設計・接続設計・経営ボード　' +
          run.boardModel +
          '　推論強度 high' +
          calls(board),
      ]
    : ['使用モデル　GPT-6 Luna　推論強度 low']
}

function employeeLabel(employeeId: string, revision?: number, next?: number) {
  const version = revision || next ? '　定義 第' + (revision ?? next) + '版' : ''
  const change = revision && next && next !== revision ? ' → 第' + next + '版' : ''
  return '社員ID　' + employeeId + version + change
}

function assignmentStatus(run: LabRun, record: LabRound) {
  if (run.engine !== 'autonomous' || !record.strategy) return ''
  if (record.strategy === 'keep') return '現行の担当を継続する案'
  if (run.result && changed(run.result) && run.rounds.at(-1)?.number === record.number)
    return 'CLI検証で採用済みの配置'
  if (
    run.staffing === 'redeploy' &&
    record.votes.some((v) => !v.approve) &&
    (record.proposals ?? [record.proposal]).some((job) => job.steps.some((s) => s.sourceName))
  )
    return '未採用の配置案'
  return record.votes.some((v) => !v.approve)
    ? '未採用の候補名（社員登録なし）'
    : '比較試行の配置案（切り替え未確定）'
}

type Post = Pick<LabStep, 'name' | 'role' | 'employeeId' | 'revision'> & { title: string }
function positions(jobs: LabJob[], identify: (step: LabStep) => string | undefined) {
  const people = new Map<string, Post>()
  for (const { title, steps } of jobs)
    for (const step of steps) {
      const key = identify(step)
      if (!key) return
      // A single assignee may carry out multiple steps under one role.
      people.set(key, { ...step, title })
    }
  return people
}

// A proposal references an existing person by sourceName. Once executed,
// only the employee IDs in the two snapshots can establish continuity.
function staffingChanges(run: LabRun, round?: LabRound) {
  if (run.staffing !== 'redeploy') return
  const initial = run.result?.before.jobs ?? run.source?.scenario.jobs
  const target = round ? (round.proposals ?? [round.proposal]) : run.result?.after.jobs
  if (!initial || !target) return
  const before = positions(initial, (step) => (round ? step.name : step.employeeId))
  const after = positions(target, (step) => {
    if (!round) return step.employeeId
    if (round.strategy === 'keep') return step.name
    return step.sourceName ?? 'new:' + step.name
  })
  if (!before || !after) return
  const rows = [...new Set([...before.keys(), ...after.keys()])].map((key) => {
    const from = before.get(key)
    const to = after.get(key)
    const person = from ?? to!
    const status = !from ? '新規採用' : !to ? '休止' : from.role === to.role ? '続投' : '職務変更・異動'
    return {
      key,
      status,
      name: person.name,
      employee: person.employeeId && employeeLabel(person.employeeId, person.revision, to?.revision),
      from: from && from.title + '（' + from.role + '）',
      to: to && to.title + '（' + to.role + '）',
    }
  })
  const groups = ['続投', '職務変更・異動', '新規採用', '休止'].map((status) => ({
    status,
    members: rows.filter((row) => row.status === status),
  }))
  return {
    title: round ? '配置案の内訳' : 'AI社員の配置結果',
    note: round
      ? '実験開始時の配置と比較した案です。'
      : '社員IDで照合しました。業務名が変わっても、職務名が同じなら続投です。',
    counts: groups.map(({ status, members }) => status + ' ' + members.length + ' 名').join('　'),
    rows: groups.flatMap(({ members }) => members),
  }
}

function assignmentNames(record: LabRound) {
  return [
    ...new Set(
      (record.proposals ?? [record.proposal]).flatMap((job) => job.steps.map((step) => step.name)),
    ),
  ].join('、')
}

function proposalLabel(record: LabRound) {
  return record.strategy ? strategies[record.strategy] : record.proposal.title
}

export function formatMinutes(run: LabRun, company: string) {
  const lines = [
    'Vivant 出荷通知のCLI検証　経営ボード議事録',
    company + '（架空）',
    run.id,
    ...(run.source ? ['原票の版（SHA-256）　' + run.source.digest] : []),
    timestamp(run.startedAt) + ' JST　' + label(run) + '　' + verdict(run),
    ...(run.endedAt ? ['終了　' + timestamp(run.endedAt) + ' JST'] : []),
    '実モデル呼び出し ' + run.calls + ' 回',
    ...modelUsage(run),
    scope(run),
    '通常組織への適用はありません。',
    ...(run.error ? [run.error] : []),
  ]
  function jobs(items: LabJob[]) {
    for (const job of items) {
      lines.push('', job.title)
      job.steps.forEach((step, i) => {
        lines.push(i + 1 + '. ' + step.name + '（' + step.role + '）　' + step.instruction)
        if (step.employeeId) lines.push(employeeLabel(step.employeeId, step.revision))
        if (step.sessionId)
          lines.push('Agent Framework　' + step.sessionId + '　推論 ' + step.turns + ' 回')
        if (step.output) lines.push('工程の出力', step.output)
      })
    }
  }
  function staffing(round?: LabRound) {
    const report = staffingChanges(run, round)
    if (!report) return
    lines.push('', report.title, report.note, report.counts)
    for (const row of report.rows) {
      lines.push(row.status + '　' + row.name + (row.employee ? '　' + row.employee : ''))
      lines.push('　' + (row.from ?? '―') + ' → ' + (row.to ?? '―'))
    }
  }
  const result = run.result
  if (result) {
    const revised = changed(result)
    const labels = checks(result, run.engine === 'autonomous')
    lines.push('', revised ? '変更前 → 変更後' : '継続する業務')
    for (const key of metricKeys)
      lines.push(
        metrics[key] +
          '　' +
          result.before.metrics[key] +
          (revised ? ' → ' + result.after.metrics[key] : ''),
      )
    if (run.staffing !== 'redeploy')
      lines.push('休止 ' + result.suspended + ' 名　新規登録 ' + result.created + ' 名')
    for (const key of Object.keys(labels) as (keyof typeof labels)[])
      lines.push(labels[key] + (result.checks[key] ? '（確認済み）' : '（未確認）'))
    staffing()
    lines.push('', revised ? '変更前の業務' : '現行業務')
    jobs(result.before.jobs)
    lines.push('成果', result.before.output)
    if (revised) {
      lines.push('', '変更後の業務')
      jobs(result.after.jobs)
      lines.push('成果', result.after.output)
    }
  } else if (run.source) {
    lines.push('', '実験開始時の業務')
    jobs(run.source.scenario.jobs)
  }
  for (const record of run.rounds) {
    const yes = record.votes.filter((v) => v.approve).length
    lines.push(
      '',
      '第' +
        record.number +
        '回　' +
        timestamp(record.at) +
        ' JST　承認 ' +
        yes +
        ' / ' +
        record.votes.length +
        '　' +
        (yes === record.votes.length ? '全員承認' : '保留あり'),
    )
    for (const [role, text] of advisors(record))
      lines.push(headquartersName(role) + '（' + role + '）　' + text)
    if (record.agents?.length) {
      lines.push('', '審議に参加したエージェント')
      for (const a of record.agents)
        lines.push(
          a.name +
            '（' +
            a.role +
            '）　社員ID　' +
            a.employeeId +
            '　' +
            a.runtime?.name +
            '　' +
            a.runtime?.sessionId +
            '　推論 ' +
            a.turns +
            ' 回' +
            (a.turns > 1 ? '（形式補正あり）' : ''),
        )
    }
    lines.push('', '審議案　' + proposalLabel(record))
    if (assignmentStatus(run, record))
      lines.push(assignmentStatus(run, record) + '　' + assignmentNames(record))
    staffing(record)
    jobs(record.proposals ?? [record.proposal])
    for (const vote of record.votes) {
      lines.push(
        '',
        vote.role + '　' + vote.name + (vote.approve ? '　承認' : '　保留'),
        '社員ID　' + vote.employeeId,
        vote.reason,
      )
      if (vote.risk) lines.push('リスク　' + vote.risk)
      if (vote.directive) lines.push('改善指示　' + vote.directive)
    }
  }
  return lines.join('\n')
}

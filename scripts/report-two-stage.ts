// Offline companion to check-two-stage.ts. Each JSON exports one invocation's
// responses but a cumulative ledger. No DB, runtime imports or requests here.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { AgentView, Employee } from '../server/agentTypes.ts'
import type { Assignment, BoardDecision, BoardMinute, Session, Step } from '../server/schema.ts'

type Trace = {
  number: number
  at: string
  role?: string
  phase?: string
  model?: string
  effort?: string
  status: number
  usage?: {
    input_tokens: number
    output_tokens: number
    output_tokens_details?: { reasoning_tokens?: number }
  }
  message?: string
}
type Snapshot = {
  file: string
  modified: number
  action: string
  state: Session
  employees: Employee[]
  minutes: BoardMinute[]
  trace: Trace[]
  inputs: number
  outputs: number
}
const dir = resolve(process.argv[2] ?? '')
const stdout = process.argv[3] === '--stdout'
assert.ok(
  process.argv.length === (stdout ? 4 : 3) &&
    /^[a-f\d-]{36}$/i.test(basename(dir)) &&
    dir === localPaths().evidence('board-checks', basename(dir)),
  'node scripts/report-two-stage.ts .local/<environment>/evidence/board-checks/<uuid> [--stdout]',
)
assert.equal(await readFile(join(dir, 'scenario'), 'utf8'), 'two-stage')
const exports: Snapshot[] = []
for (const entry of await readdir(dir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.json')) continue
  const path = join(dir, entry.name)
  const modified = (await stat(path)).mtimeMs
  const data = JSON.parse(await readFile(path, 'utf8'))
  if (Array.isArray(data?.minutes) && Array.isArray(data.trace) && data.state?.assignments)
    exports.push({ ...data, file: entry.name, modified })
}
assert.ok(exports.length, '審議の JSON がまだありません。')
const seq = (s: Snapshot) => Math.max(0, ...s.minutes.map((m) => m.seq))
exports.sort((a, b) => seq(a) - seq(b) || a.modified - b.modified)
const latest = exports.at(-1)!
const { state } = latest
const meetings = [
  ...new Map(exports.flatMap((s) => s.minutes.map((m) => [m.id, m] as const))).values(),
].sort((a, b) => a.seq - b.seq)
const rounds = new Map<string, BoardMinute>()
const agents = new Map<string, AgentView>()
const register = (items: AgentView[] = []) => items.forEach((a) => agents.set(a.id, a))
for (const m of meetings) {
  for (const r of m.rounds) {
    if (!rounds.has(r.id)) rounds.set(r.id, m)
    register(r.agents)
    register(r.trial?.agents)
  }
  register(m.portfolio?.trialAgents)
}
for (const s of exports) for (const j of s.state.assignments) for (const r of j.results) register(r.agents)

// check-two-stage may write an interim snapshot and then update it in place.
// Count a response only once even when that interim file was separately archived.
const traces = new Map<string, Trace & { file: string }>()
for (const s of exports)
  for (const t of s.trace) traces.set([s.action, t.at, t.number, t.role].join('/'), { ...t, file: s.file })
const calls = [...traces.values()].sort((a, b) => a.at.localeCompare(b.at) || a.number - b.number)
type Call = (typeof calls)[number]
const byAgent = new Map<string, Call[]>()
const unattached: Call[] = []
for (const call of calls) {
  // Concurrent voters complete out of order. Match only unambiguous sessions.
  const possible = [...agents.values()].filter(
    (a) => a.role === call.role && a.startedAt <= call.at && a.endedAt && a.endedAt >= call.at,
  )
  if (possible.length !== 1) {
    unattached.push(call)
    continue
  }
  const key = possible[0].id
  const items = byAgent.get(key) ?? []
  items.push(call)
  byAgent.set(key, items)
}
const replies = (a: AgentView) => byAgent.get(a.id) ?? []
const ok = (t: Trace) => t.status >= 200 && t.status < 300
const parse = (t: Trace): Record<string, unknown> => {
  if (ok(t) && t.message)
    try {
      const body = JSON.parse(t.message)
      if (body && typeof body === 'object') return body
    } catch {
      /* Interrupted and malformed replies remain in the source. */
    }
  return {}
}
const ballot = (r: BoardDecision, v: BoardDecision['votes'][number]) => {
  const matches = r.agents
    .filter((a) => a.role === v.role && a.employeeId === v.employeeId && a.outcome === 'completed')
    .flatMap(replies)
    .filter((t) => {
      const body = parse(t)
      return (
        body.approve === v.approve &&
        String(body.reason).trim() === v.reason &&
        String(body.risk ?? '').trim() === (v.risk ?? '') &&
        String(body.directive ?? '').trim() === v.directive &&
        body.supportPolicy === v.supportPolicy
      )
    })
  return matches.length === 1 ? matches[0] : undefined
}
const date = (iso: string) =>
  new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Tokyo',
  }).format(new Date(iso))
const format = (n: number) => n.toLocaleString('ja-JP')
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\[\]*_~`\\|])/g, '\\$1')
const cell = (s: string) => escape(s).replace(/\r?\n/g, ' ')
const rows: string[] = []
const add = (...s: string[]) => {
  rows.push(...s)
}
const field = (name: string, text?: string) => {
  if (text)
    add(
      '**' + name + '**',
      escape(text)
        .split(/\r?\n/)
        .map((x) => '> ' + x + '  ')
        .join('\n'),
    )
}
const table = (head: string[], body: string[][]) =>
  add([head, head.map(() => '---'), ...body].map((line) => '| ' + line.join(' | ') + ' |').join('\n'))
const cite = (t: Call) => cell(t.file) + ' 応答 ' + t.number
const ref = (m: BoardMinute) => '[記録 #' + m.seq + '](#record-' + m.seq + ')'
const title = (m: BoardMinute) =>
  m.kind === 'human' ? '決裁' : m.portfolio ? '週次再編' : m.kind === 'launch' ? '新規委託' : '日次点検'
const stage = (r: BoardDecision) =>
  r.stage === 'pre'
    ? '試行前'
    : r.stage === 'post'
      ? '試行後'
      : r.stage === 'monitor'
        ? '現行点検'
        : '段階の記載なし'
const voteCount = (r: BoardDecision) => r.votes.filter((v) => v.approve).length + '/' + r.votes.length
const trialStatus = ({ trial }: BoardDecision) => {
  if (!trial) return '—'
  const remedy =
    trial.remedy &&
    { none: '', input: '入力の補完', measurement: '測定・検収記録の補完', redesign: '再設計' }[trial.remedy]
  return (
    '第' +
    trial.attempt +
    '回 ' +
    (trial.passed ? '合格' : '合格せず') +
    (remedy ? '（' + remedy + '）' : '')
  )
}
const status = (j: Assignment) =>
  j.supersededBy?.length ? '旧体制' : j.approved ? '運用承認済み' : '未承認'
const jobName = (id: string) => cell(state.assignments.find((j) => j.id === id)?.brief ?? id)
const agenda = (m: BoardMinute) => (m.kind === 'human' ? [] : m.rounds)
const decisions = meetings.flatMap(agenda)
const votes = decisions.flatMap((r) => r.votes.map((v) => ballot(r, v)))
const charter = state.narrative
add(
  '# VIVANT　試行前・試行後の審議記録',
  '架空の業務を使う試験組織　' + basename(dir) + '　｜　日本時間　｜　最新の記録 ' + cell(latest.file),
  '試行前の承認は隔離試行の許可です。運用切替には検査合格と試行後の全員賛成が必要です。週次の再編はさらに人の決裁を待ちます。ここでの運用は試験組織内に限ります。日次・週次の点検は検証スクリプトから起動します。',
  '**議事録 ' +
    meetings.length +
    '件　｜　採決 ' +
    decisions.length +
    '回　｜　隔離試行 ' +
    decisions.filter((r) => r.trial).length +
    '回　｜　運用成果 ' +
    state.assignments.reduce((n, j) => n + j.results.length, 0) +
    '件**',
  '## 結論と経緯',
)
for (const m of meetings)
  add(
    '**' + ref(m) + '　' + title(m) + '　' + cell(m.title) + '**　' + date(m.at) + '  \n' + cell(m.summary),
  )
if (!meetings.length) add('確定した議事録はまだありません。')
if (state.pendingPortfolio) add('**週次再編は最終判断待ちです。**　議案 ' + state.pendingPortfolio.id)
if (decisions.length)
  table(
    ['記録', '業務・議題', '段階', '独立検査', '賛成', '議決', '保留した席'],
    meetings.flatMap((m) =>
      agenda(m).map((r, i) => [
        '[#' + m.seq + '・' + (i + 1) + '](#round-' + m.seq + '-' + i + ')',
        cell(m.title),
        stage(r),
        trialStatus(r),
        voteCount(r),
        r.status === 'approved' ? '承認' : '保留',
        r.votes
          .filter((v) => !v.approve)
          .map((v) => v.role)
          .join('、') || '—',
      ]),
    ),
  )
add('## 最新の業務と配置')
table(
  ['業務', '台帳上の状態', '工程順の担当', '運用成果', '候補・判断待ち'],
  state.assignments.map((j) => [
    cell(j.brief),
    status(j),
    j.steps.map((s) => cell(s.name ?? s.role)).join(' → '),
    String(j.results.length),
    j.candidate ? '試行資料待ち' : j.lastReview && !j.lastReview.human ? '人の判断待ち' : '—',
  ]),
)
const people = latest.employees.filter((e) => e.scope !== 'platform')
if (people.length)
  table(
    ['社員', '職務', '所属業務', '状態', '社員 ID'],
    people.map((e) => [
      cell(e.name ?? ''),
      cell(e.role),
      jobName(e.scope),
      { active: '在籍', suspended: '休止', retired: '退職' }[e.status],
      e.id,
    ]),
  )
else add('最新の社員台帳に業務配属の記録はありません。')
const usage = (items: Trace[]) => [
  items.length,
  items.filter(ok).length,
  items.filter((x) => !x.usage).length,
  items.reduce((n, t) => n + (t.usage?.input_tokens ?? 0), 0),
  items.reduce((n, t) => n + (t.usage?.output_tokens ?? 0), 0),
  items.reduce((n, t) => n + (t.usage?.output_tokens_details?.reasoning_tokens ?? 0), 0),
]
add(
  '## モデル使用量と出典',
  '保存された HTTP 応答を集計しています。推論は出力トークンの内数で、記録された値だけを合算します。再実行で上書きされたログ、応答のなかった要求、請求額は確認できません。',
)
const model = (t: Trace) => [t.model ?? '不明', t.effort].filter(Boolean).join(' · ')
const models = [...new Set(calls.map(model))]
table(
  ['モデル・推論', '応答', 'HTTP 成功', '使用量不明', '入力', '出力', 'うち推論'],
  [
    ...models.map((name) => [cell(name), ...usage(calls.filter((t) => model(t) === name)).map(format)]),
    ['合計', ...usage(calls).map(format)],
  ],
)
table(
  ['出典', '応答', '入力', '出力', '累積議事録', '運用承認済み', '累積成果'],
  exports.map((s) => [
    cell(s.file),
    String(s.trace.length),
    format(s.inputs),
    format(s.outputs),
    String(s.minutes.length),
    String(s.state.assignments.filter((j) => j.approved && !j.supersededBy?.length).length),
    String(s.state.assignments.reduce((n, j) => n + j.results.length, 0)),
  ]),
)
add(
  '検証の途中でも記録を保存するため、各ファイルの議事録・業務状態は保存時点の累積値です。モデル合計は同じ起動処理の応答の重複を除いています。手動決裁に再掲された投票も新しい票に数えません。',
  '役員の投票 ' +
    votes.length +
    '票のうち、担当・実行時間・賛否と記載内容で ' +
    votes.filter(Boolean).length +
    '票を応答に照合しました。議事録の引用は台帳の原文です。組織ナレッジとの関連には記録された参照関係のみを使い、モデルに送付した全文や判断への因果関係は推定しません。',
)
const issues = new Set<string>()
for (const s of exports) {
  const mark = (message: string) => issues.add(s.file + '　' + message)
  const a = s.state.active
  if (a) mark('保存時点で処理中　' + a.action + '・' + a.role)
  for (const j of s.state.assignments) {
    if (j.boardError || j.reviewError)
      mark(j.brief + '　' + [j.boardError, j.reviewError].filter(Boolean).join('／'))
    if (j.failedRuns) mark(j.brief + '　運用失敗の累計 ' + j.failedRuns + '件')
  }
  for (const agent of s.state.lastAgents?.agents ?? [])
    if (agent.outcome && agent.outcome !== 'completed')
      mark(agent.role + '　' + agent.outcome + '　' + (agent.issue ?? ''))
  const totals = usage(s.trace)
  if (totals[3] !== s.inputs || totals[4] !== s.outputs)
    mark('応答の使用量とファイルの合計が一致しません。')
  if (Math.max(0, ...s.trace.map((t) => t.number)) !== new Set(s.trace.map((t) => t.number)).size)
    mark('応答番号に欠番があります。')
}
for (const m of meetings)
  if (m.portfolio?.status === 'failed') issues.add('記録 #' + m.seq + '　' + m.summary)
for (const t of calls)
  if (!ok(t) || !t.message)
    issues.add(t.file + ' 応答 ' + t.number + '　HTTP ' + t.status + (t.message ? '' : '　本文なし'))
if (issues.size || unattached.length) {
  add('## 中断・未照合の記録')
  for (const item of issues) add('- ' + cell(item))
  if (unattached.length) {
    add(
      '次の応答は確定した審議・試行・運用の担当実行と照合できませんでした。使用量には含め、確定した票や成果には含めていません。',
    )
    for (const t of unattached)
      field(
        cite(t) + '　' + date(t.at) + '　' + cell(t.role ?? '担当不明') + '　' + cell(t.phase ?? ''),
        t.message || '本文なし',
      )
  }
}
if (charter) {
  add('## 検証した会社の原則　第' + charter.version + '版')
  field('使命', charter.mission)
  field('背景', charter.story)
  field('優先順位', charter.priorities)
  field('委任対象外', charter.boundaries)
}
function steps(items: Step[]) {
  for (const [i, s] of items.entries())
    field('工程 ' + (i + 1) + '　' + cell(s.role) + '　' + cell(s.name ?? '氏名未設定'), s.instruction)
}
function runs(items: AgentView[]) {
  if (!items.length) return
  table(
    ['担当・職務', '社員 ID', '推論回数', '実行結果', '応答の出典'],
    items.map((a) => [
      cell([a.name, a.role].filter(Boolean).join('・')),
      a.employeeId ?? '—',
      String(a.turns),
      a.outcome ?? a.state,
      replies(a).map(cite).join('、') || '未照合',
    ]),
  )
}
function showRound(m: BoardMinute, r: BoardDecision, i: number) {
  const trial = r.trial
  add(
    '<a id="round-' + m.seq + '-' + i + '"></a>',
    '### ' +
      (i + 1) +
      '　' +
      stage(r) +
      '　｜　賛成 ' +
      voteCount(r) +
      '　｜　' +
      (r.status === 'approved' ? '承認' : '保留'),
    date(r.at) + '　｜　決議 ' + r.id + '  \n設計版 ' + r.fingerprint,
  )
  if (r.period)
    add(
      '前回の判断以降　完了 ' +
        r.period.runs +
        '件、失敗 ' +
        r.period.failed +
        '件、業務推論 ' +
        r.period.turns +
        '回',
    )
  if (trial) {
    const pre = rounds.get(trial.preId)
    add(
      '#### 隔離試行　' + trialStatus(r),
      date(trial.at) +
        '　｜　試行前の決議 ' +
        (pre ? ref(pre) + '　' : '') +
        trial.preId +
        '  \n試行記録 ' +
        trial.id +
        '  \n検証ダイジェスト ' +
        trial.digest +
        (trial.outputDigest ? '  \n試行成果の SHA-256 ' + trial.outputDigest : ''),
    )
    // Older exported records have a structured access trail embedded in a
    // single line. Expand it separately without modifying the signed minute.
    const trails: string[] = []
    const evidence = trial.evidence.split('\n').filter((line) => {
      const mark = '実行記録 '
      if (!line.startsWith(mark + '{')) return true
      try {
        const log = JSON.parse(line.slice(mark.length))
        if (!log.候補生成 || !log.独立検査 || !log.生成モデルへの全提示) return true
        trails.push(JSON.stringify(log, null, 2))
        return false
      } catch {
        return true
      }
    })
    field('実測と独立検査の根拠', evidence.join('\n'))
    for (const trail of trails)
      add(
        '<details><summary>実行記録　担当、セッション、提示項目</summary>',
        '```json\n' + trail + '\n```',
        '</details>',
      )
    runs(trial.agents)
    // One actor can own multiple, non-adjacent steps.
    for (const t of trial.agents
      .flatMap(replies)
      .sort((a, b) => a.at.localeCompare(b.at) || a.number - b.number)) {
      const role = cell(t.role ?? '担当不明')
      const body = parse(t)
      if (typeof body.value === 'string' && (body.action === 'propose' || body.action === 'finish'))
        field(
          '試行中の' + (body.action === 'propose' ? '提出案' : '確定出力') + '　' + role + '　' + cite(t),
          body.value,
        )
      if (body.action === 'accept') add(role + '　直前の案を採用　' + cite(t))
    }
  }
  if (!trial || !rounds.has(trial.preId)) {
    if (r.analysis !== trial?.evidence) field('分析', r.analysis)
    field('接続設計', r.connection)
    if (r.portfolio) {
      field('業務設計', r.portfolio.design)
      field('組織設計', r.portfolio.staffing)
      for (const p of r.portfolio.plans) {
        add('**審議対象　' + cell(p.title) + '**')
        steps(p.steps)
      }
    } else steps(r.proposal?.steps ?? r.changes ?? [])
    const p = r.policyProposal
    if (p) {
      add(
        '**経営方針案　' +
          p.role +
          '　' +
          { keep: '維持', revise: '改定', retire: '撤回', adopt: '採択' }[p.action] +
          '**',
      )
      field('原則', p.principle)
      field('提案の根拠', p.why)
    }
  }
  const designers = r.agents.filter(
    (a) =>
      !replies(a).some((t) => typeof parse(t).approve === 'boolean') &&
      !r.votes.some((v) => v.role === a.role && !replies(a).length),
  )
  if (designers.length) runs(designers)
  for (const v of r.votes) {
    const t = ballot(r, v)
    add(
      '#### ' +
        v.role +
        '　' +
        cell(v.name) +
        '　｜　' +
        (v.approve ? '賛成' : '保留') +
        '　｜　' +
        (t ? cite(t) : '応答未照合'),
    )
    field('理由', v.reason)
    field('リスク', v.risk)
    field('改善指示', v.directive)
    if (v.supportPolicy !== undefined) add('経営方針案　' + (v.supportPolicy ? '支持' : '不支持'))
  }
  if (r.votes.length !== 5 || new Set(r.votes.map((v) => v.role)).size !== 5)
    add('**5席分の投票を確認できません。**')
}
for (const m of meetings) {
  const source = exports.find((s) => s.minutes.some((x) => x.id === m.id))!
  add(
    '<a id="record-' + m.seq + '"></a>',
    '## 記録 #' + m.seq + '　' + title(m) + '　' + cell(m.title),
    date(m.at) + '　｜　' + cell(source.file) + '　｜　' + m.id,
    cell(m.summary),
  )
  if (!m.portfolio && m.kind === 'launch' && !m.previousDecision) {
    const j = source.state.assignments.find((j) => j.id === m.target)
    if (j) {
      field('成果条件', j.outcome)
      field('手順と制約', j.rules)
    }
  }
  if (m.previousDecision) {
    const prior = rounds.get(m.previousDecision)
    add('前回決議　' + (prior ? ref(prior) + '　' : '') + m.previousDecision)
  }
  for (const link of m.related ?? []) {
    const related = meetings.find((x) => x.seq === link.seq)
    add('関連記録　' + (related ? ref(related) : '#' + link.seq + '（原本なし）') + '　' + cell(link.title))
  }
  for (const p of m.references.filter((p) => p.active))
    field('参照方針　' + p.role + '　第' + p.version + '版', p.principle)
  for (const [i, r] of agenda(m).entries()) showRound(m, r, i)
  if (m.policy)
    field(
      '経営方針　' +
        m.policy.role +
        '　第' +
        m.policy.version +
        '版　' +
        (m.policy.active ? '有効' : '撤回'),
      m.policy.principle,
    )
  const h = m.rounds.at(-1)?.human
  if (h) {
    const original = rounds.get(m.rounds.at(-1)!.id)
    if (original && original.id !== m.id) add('採決と試行の原記録　' + ref(original))
    field('決裁記録　' + date(h.at) + '　' + (h.accept ? '承認' : '見送り'), h.reason)
    add('決裁は検証コマンドに指定された値です。この記録だけでは判断した人の本人確認はできません。')
  }
  if (m.portfolio) {
    const p = m.portfolio
    const label = {
      applied: '切替済み',
      pending: '決裁待ち',
      held: '保留',
      kept: '現状維持',
      failed: '未完了',
      rejected: '不採用',
    }[p.status]
    const current = (jobs: typeof p.before) =>
      jobs.map((j) => cell(j.title) + '（' + j.steps.length + '工程）').join('、')
    add(
      '### 配置の比較　' + label,
      '変更前　' +
        current(p.before) +
        '  \n' +
        (p.status === 'applied' ? '変更後' : '検討案') +
        '　' +
        current(p.after),
    )
    if (p.moves.length)
      table(
        ['社員', '配置', '変更前', p.status === 'applied' ? '変更後' : '検討案', '社員 ID'],
        p.moves.map((v) => [
          cell(v.name),
          v.status,
          cell(v.from ?? '—'),
          cell(v.to ?? '—'),
          v.employeeId ?? '—',
        ]),
      )
    if (p.check && !m.rounds.some((r) => r.trial?.evidence === p.check)) field('試行と切替の記録', p.check)
    if (
      p.trialAgents?.length &&
      !m.rounds.some((r) => r.trial?.agents.some((a) => a.id === p.trialAgents![0].id))
    ) {
      add('試行後の票と対応しない試行記録')
      runs(p.trialAgents)
    }
  }
}
add(
  '## 運用成果と入力の出典',
  '隔離試行の提出案は含みません。業務 ID と実行時刻が一致する保存入力だけを掲載しています。',
)
for (const j of state.assignments) {
  add(
    '### ' + cell(j.brief) + '　｜　' + status(j) + '　｜　完了 ' + j.results.length + '件',
    '業務 ID　' + j.id,
  )
  if (j.predecessors?.length) add('統合元・変更元　' + j.predecessors.map(jobName).join('、'))
  if (j.supersededBy?.length) add('切替先　' + j.supersededBy.map(jobName).join('、'))
  for (const result of [...j.results].reverse()) {
    const source = exports.find((s) =>
      s.state.assignments.find((x) => x.id === j.id)?.results.some((r) => r.at === result.at),
    )!
    const saved = exports.find((s) => s.state.portfolioInputs?.[j.id]?.at === result.at)
    const b = source.state.assignments.find((x) => x.id === j.id)!.board
    const basis = b && b.at <= result.at && rounds.get(b.id)
    const approvedBy = meetings.find(
      (m) =>
        m.portfolio?.status === 'applied' &&
        m.portfolio.after.some((x) => x.id === j.id) &&
        m.at <= result.at,
    )
    add('#### ' + date(result.at) + '　｜　' + cell(result.model) + '　｜　' + cell(source.file))
    if (basis) add('適用決議　' + ref(basis))
    if (approvedBy) add('再編の決裁　' + ref(approvedBy))
    if (saved) {
      const input = saved.state.portfolioInputs![j.id]
      field('手渡し入力　' + cell(saved.file), input.text)
      for (const ref of input.references) field('参照資料　' + cell(ref.source), ref.text)
    } else add('この実行に対応する保存入力はありません。')
    runs(result.agents ?? [])
    for (const [i, s] of result.steps.entries())
      field(
        '工程 ' +
          (i + 1) +
          '　' +
          cell(s.name ?? '') +
          '　' +
          cell(s.role) +
          (i === result.steps.length - 1 ? '　最終成果' : ''),
        s.output,
      )
  }
}
const content = rows.join('\n\n') + '\n'
if (stdout) process.stdout.write(content)
else {
  const file = join(dir, 'minutes.md')
  await writeFile(file, content, { mode: 0o600 })
  console.log(
    join(basename(dir), 'minutes.md'),
    meetings.length + '件の議事録',
    calls.length + '応答',
    votes.filter(Boolean).length + '/' + votes.length + '票を照合',
    issues.size + '件の注意事項',
    unattached.length + '応答未照合',
  )
}

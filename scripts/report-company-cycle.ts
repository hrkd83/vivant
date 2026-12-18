// Read the two exports of check-company-portfolio.ts --real --cycle offline.
// Reproduce archived decisions and submitted evidence without asking a model
// to paraphrase or infer what a seat might have considered.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { AgentView } from '../server/agentTypes.ts'
import type { Assignment, BoardKnowledge, BoardMinute, Session, Step } from '../server/schema.ts'

type Cycle = {
  cycle: boolean
  historyOnly: boolean
  source: string
  submitted: Assignment[]
  state: Session
  board: BoardKnowledge
  calls: number
}
type Trace = {
  call: number
  at: string
  role: string
  phase?: string
  requested: string
  model?: string
  effort?: string
  message?: string
  status: number
  knowledge?: { 関連する判断: { 出典: string; [field: string]: unknown }[] }
}

const dir = resolve(process.argv[2] ?? '')
assert.ok(
  process.argv.length === 3 &&
    /^[a-f\d-]{36}$/i.test(basename(dir)) &&
    dir === localPaths().evidence('board-checks', basename(dir)),
  'node scripts/report-company-cycle.ts .local/<environment>/evidence/board-checks/<uuid>',
)
const read = async (file: string) => JSON.parse(await readFile(join(dir, file), 'utf8'))
const run: Cycle = await read('company.json')
const trace: Trace[] = (await read('trace.json')).sort((a: Trace, b: Trace) => a.call - b.call)
assert.ok(
  run.cycle && !run.historyOnly && run.board.minutes.length === run.board.total,
  '検証全体の記録を指定してください。',
)
assert.equal(new Set(trace.map((t) => t.call)).size, trace.length, '重複した応答番号があります。')
const meetings = run.board.minutes.slice().sort((a, b) => a.seq - b.seq)
const date = (iso: string) =>
  new Intl.DateTimeFormat('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'Asia/Tokyo',
  }).format(new Date(iso))
const type = (m: BoardMinute) =>
  m.kind === 'human' ? '人の判断' : m.portfolio ? '週次会議' : m.kind === 'launch' ? '開始審議' : '日次点検'
const reference = (seq: number) =>
  meetings.some((m) => m.seq === seq)
    ? '[記録 #' + seq + '](#record-' + seq + ')'
    : '記録 #' + seq + '（原本なし）'
const refs = (seqs: number[]) => [...new Set(seqs)].map(reference).join('、') || 'なし'
const quote = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\[\]*_~`\\])/g, '\\$1')
    .split(/\r?\n/)
    .map((line) => '> ' + line + '  ')
    .join('\n')
const sections: string[] = []
const add = (...s: string[]) => sections.push(...s)
const field = (name: string, value?: string) => {
  if (value) add('**' + name + '**', quote(value))
}
const steps = (items: Step[]) =>
  items.forEach((s, i) =>
    field('工程 ' + (i + 1) + '　' + s.role + ' · ' + (s.name ?? '氏名未設定'), s.instruction),
  )
const responseFor = (agent: AgentView) => {
  // Board members can vote concurrently. The same CEO also presents policy.
  // Use the role and the session window, never the order of HTTP completion.
  const candidates = trace.filter(
    (t) => t.role === agent.role && t.at >= agent.startedAt && agent.endedAt && t.at <= agent.endedAt,
  )
  const last = candidates.at(-1)
  if (!last?.message || last.status !== 200 || agent.outcome !== 'completed') return
  const text = JSON.parse(last.message) as Record<string, unknown>
  const sent = (last.knowledge?.関連する判断 ?? []).map((item) => {
    const number = item.出典.match(/^記録 #(\d+)$/)
    assert.ok(number, '出典の形式を確認してください。')
    return Number(number[1])
  })
  // Check only explanatory fields, never example record numbers in a prompt,
  // inherited workflow instructions, or numbers in nested related-record links.
  const mentions = new Set<number>()
  for (const key of [
    'reason',
    'directive',
    'risk',
    'summary',
    'analysis',
    'why',
    'design',
    'staffing',
    'connection',
  ]) {
    const s = text[key]
    if (typeof s === 'string')
      for (const match of s.normalize('NFKC').matchAll(/#\s*(\d+)/g)) mentions.add(Number(match[1]))
  }
  return {
    last,
    text,
    sent,
    cited: [...mentions].filter((n) => sent.includes(n)),
    unknown: [...mentions].filter((n) => !sent.includes(n)),
  }
}
const counted = new Set<number>()
const rounds = meetings.flatMap((m) =>
  m.kind === 'human'
    ? []
    : m.rounds.map((r, i) => {
        const inspectors = r.trial?.agents.filter((a) => a.role === '分析担当') ?? []
        const replies = [...inspectors, ...r.agents].map((a) => {
          const answer = responseFor(a)
          if (answer) {
            assert.ok(!counted.has(answer.last.call), '同じ応答が複数の担当に対応しています。')
            counted.add(answer.last.call)
            if (typeof answer.text.approve === 'boolean') {
              const vote = r.votes.find((v) => v.role === a.role)
              assert.ok(
                vote &&
                  vote.approve === answer.text.approve &&
                  vote.reason === String(answer.text.reason).trim() &&
                  (vote.risk ?? '') === String(answer.text.risk ?? '').trim() &&
                  vote.directive === String(answer.text.directive ?? '').trim(),
                '台帳の投票と応答が一致しません。',
              )
            }
          }
          return { a, answer }
        })
        return { m, r, i, replies }
      }),
)
const votes = (m: BoardMinute) =>
  m.rounds.map((r) => r.votes.filter((v) => v.approve).length + '/' + r.votes.length).join(' → ')
const anchor = (seq: number, i: number) => 'round-' + seq + '-' + (i + 1)
const counts = new Map<string, number>()
for (const t of trace) {
  const key = [t.model ?? t.requested, t.effort].filter(Boolean).join(' · ')
  counts.set(key, (counts.get(key) ?? 0) + 1)
}
add(
  '# Vivant　経営ボードの審議記録',
  '架空の業務を使った隔離検証です。時刻は日本時間です。日次点検は手動で起動します。週次会議は対象業務が2件そろった場合だけ、予定時刻をスケジューラーに渡して検証します。',
  [...counts].map(([name, n]) => name + '　' + n + '件').join('　／　') +
    '　｜　応答ログ ' +
    trace.length +
    '件、要求 ' +
    run.calls +
    '件',
  ...(run.calls !== trace.length
    ? [
        '検証側の要求数と応答ログ数に差があります。応答のない要求については、送信やモデルの実行を確認できません。',
      ]
    : []),
  '## 会議と結論',
)
for (const m of meetings)
  add(
    '**' +
      reference(m.seq) +
      '　' +
      type(m) +
      '　' +
      m.title +
      '**　' +
      date(m.at) +
      '　｜　賛成 ' +
      votes(m) +
      '  \n' +
      m.summary,
  )
const absent = ['開始審議', '日次点検', '週次会議'].filter((k) => !meetings.some((m) => type(m) === k))
if (absent.length) add('**記録未確定**　' + absent.join('、') + 'の確定議事録はこの検証にありません。')
const interrupted = trace.filter((t) => t.phase?.startsWith('日次・') && !counted.has(t.call))
if (interrupted.length && run.state.assignments.some((j) => j.boardError))
  add('[未完了の日次点検の応答原文](#interrupted)も掲載しています。確定した判断には含めません。')
if (run.state.pendingPortfolio) {
  const last = run.state.pendingPortfolio.rounds.at(-1)
  add(
    last?.stage === 'post' && last.trial?.passed
      ? '**人の最終判断待ち**　比較試行と試行後の審議を通過しました。現行の業務と配置を維持しています。'
      : '**人の最終判断待ち**　この再編案の比較試行と配置変更は未実施です。',
  )
}
add(
  '## 先例の参照経路',
  '「送付」は組織ナレッジの出典欄にあった記録です。「明示」は担当の説明中の番号が送付記録と一致した場合です。判断への使い方は下記の理由原文で確認できます。出典を示していても、先例がなければ結論が変わったとは断定できません。',
  '確定した各回の担当と応答を職務・実行時刻で照合しています。出力の形式を補正した場合は最終応答を掲載します。[業務で生成した成果](#work)と[実際に送付した先例の抜粋](#evidence)は巻末にまとめました。',
)
for (const { m, i, replies } of rounds) {
  const sent = replies.flatMap(({ answer }) => answer?.sent ?? [])
  const cites = replies.flatMap(({ a, answer }) =>
    answer?.cited.length ? [(answer.text.action ? '議長' : a.role) + '（' + refs(answer.cited) + '）'] : [],
  )
  const missing = replies.filter((x) => !x.answer).length
  add(
    '**[記録 #' +
      m.seq +
      '・第' +
      (i + 1) +
      '回](#' +
      anchor(m.seq, i) +
      ')**　' +
      type(m) +
      '　｜　送付 ' +
      refs(sent) +
      '  \n明示　' +
      (cites.join('、') || 'なし') +
      (missing ? '　｜　未照合 ' + missing + '件' : ''),
  )
}
add('## 検証の前提')
field('手渡した会議記録', run.source)
const charter = run.state.narrative
if (charter) {
  field('会社の使命', charter.mission)
  field('優先順位', charter.priorities)
  field('人に残す判断', charter.boundaries)
}
for (const job of run.submitted) {
  add('### ' + job.brief)
  field('完了条件', job.outcome)
  field('制約', job.rules)
  steps(job.steps)
}
for (const m of meetings) {
  add(
    '<a id="record-' + m.seq + '"></a>',
    '## 記録 #' + m.seq + '　' + type(m) + '　' + m.title,
    date(m.at) + '　｜　' + m.summary,
  )
  const linked = m.related?.map((l) => reference(l.seq)) ?? []
  if (linked.length) add('関連する判断　' + linked.join('、'))
  const next = rounds.filter(
    (x) => x.m.seq > m.seq && x.replies.some((t) => t.answer?.cited.includes(m.seq)),
  )
  if (next.length)
    add(
      'この記録を明示した後続審議　' +
        next
          .map((x) => '[記録 #' + x.m.seq + '・第' + (x.i + 1) + '回](#' + anchor(x.m.seq, x.i) + ')')
          .join('、'),
    )
  for (const { r, i, replies } of rounds.filter((x) => x.m.seq === m.seq)) {
    const title = r.portfolio
      ? '横断審議'
      : r.kind === 'improvement'
        ? '改善案'
        : r.kind === 'launch'
          ? '開始案'
          : '健全性の点検'
    add(
      '<a id="' + anchor(m.seq, i) + '"></a>',
      '### 第' +
        (i + 1) +
        '回　' +
        title +
        (r.stage ? '　' + { pre: '試行前', post: '試行後', monitor: '現状評価' }[r.stage] : '') +
        '　｜　賛成 ' +
        r.votes.filter((v) => v.approve).length +
        '/' +
        r.votes.length,
    )
    if (r.trial) {
      add(
        '**隔離試行 ' +
          r.trial.attempt +
          ' 回目**　' +
          date(r.trial.at) +
          (r.trial.passed ? '　｜　独立検査合格' : '　｜　独立検査で未達・未確認あり'),
      )
      field('検査結果', r.trial.evidence)
    }
    if (r.period)
      add(
        '前回の判断からの実績　完了 ' +
          r.period.runs +
          '件、失敗 ' +
          r.period.failed +
          '件、業務推論 ' +
          r.period.turns +
          '回',
      )
    for (const { a, answer } of replies) {
      if (!answer || typeof answer.text.approve === 'boolean') continue
      const result = answer.text
      const specialist = a.role === 'CEO' ? '議長による方針案' : a.role
      add('#### ' + specialist + '　' + (a.name ?? ''), audit(answer))
      for (const [key, label] of Object.entries({
        analysis: '分析',
        summary: '報告',
        design: '業務設計',
        staffing: '配置の判断',
        reason: a.role === '分析担当' ? '独立検査の判断' : '接続の判断',
        connection: '接続の判断',
        why: '提案の理由',
      })) {
        const value = result[key]
        if (typeof value === 'string') field(label, value)
      }
      if (result.strategy)
        add(
          '**提案**　' +
            ({ keep: '現状維持', merge: '統合', redesign: '再設計' } as Record<string, string>)[
              String(result.strategy)
            ],
        )
      if (result.instructions) add('提案した工程はこの回の「審議対象」に記載しています。')
      if (result.staff) add('担当の割り当てはこの回の「審議対象」に記載しています。')
      if (result.action && r.policyProposal) {
        const p = r.policyProposal
        add(
          '所管　' +
            p.role +
            '　｜　' +
            { keep: '維持', revise: '改定', adopt: '採択', retire: '撤回' }[p.action],
        )
        field('方針案', p.principle)
      }
    }
    add('#### 審議対象')
    if (r.portfolio)
      for (const plan of r.portfolio.plans) {
        add('**' + plan.title + '**')
        steps(plan.steps)
      }
    else steps(r.proposal?.steps ?? r.changes ?? [])
    for (const v of r.votes) {
      const matched = replies.find(
        (x) => x.a.role === v.role && typeof x.answer?.text.approve === 'boolean',
      )?.answer
      add(
        '#### ' + v.role + '　' + v.name + '　｜　' + (v.approve ? '賛成' : '保留'),
        matched ? audit(matched) : '応答との照合未完了',
      )
      field('理由', v.reason)
      field('リスク', v.risk)
      field('改善指示', v.directive)
      if (v.supportPolicy !== undefined) add('全社方針案　' + (v.supportPolicy ? '支持' : '不支持'))
    }
  }
  if (m.policy)
    field('確定した方針　' + m.policy.role + '　第' + m.policy.version + '版', m.policy.principle)
  const human = m.rounds.at(-1)?.human
  if (human) field('人の判断　' + date(human.at) + (human.accept ? '　承認' : '　見送り'), human.reason)
  if (m.portfolio) {
    const report = m.portfolio
    add('### 再編の結果', m.summary)
    if (report.moves.length)
      add(
        '**' + (report.status === 'applied' ? '確定配置' : '審議時の配置案') + '**',
        report.moves
          .map((v) => '- ' + v.name + '　' + v.status + '　' + [v.from, v.to].filter(Boolean).join(' → '))
          .join('\n'),
      )
    if (report.check !== m.rounds.at(-1)?.trial?.evidence) field('比較試行', report.check)
  }
}
const interim = new Set<number>()
if (interrupted.length && run.state.assignments.some((j) => j.boardError)) {
  add(
    '<a id="interrupted"></a>',
    '## 日次点検の途中記録　｜　未確定',
    'モデルから受け取った順に、保存された回答を掲載します。審議が中断したため、以下の応答は組織の議決や承認として確定していません。',
  )
  for (const t of interrupted) {
    if (!t.message || t.status !== 200) continue
    const text = JSON.parse(t.message)
    interim.add(t.call)
    const vote = typeof text.approve === 'boolean' ? (text.approve ? '　賛成' : '　保留') : ''
    add('### 応答 ' + t.call + '　' + t.phase + '　' + t.role + vote + '　' + date(t.at))
    for (const [key, label] of Object.entries({
      summary: '分析',
      why: '方針の理由',
      reason: '理由',
      risk: 'リスク',
      directive: '改善指示',
    }))
      if (typeof text[key] === 'string') field(label, text[key])
    if (Array.isArray(text.instructions))
      for (const instruction of text.instructions) field('工程案', instruction)
    if (text.staff) field('配置案', JSON.stringify({ staff: text.staff, additions: text.additions }))
  }
}
add('<a id="work"></a>', '## 業務で生成した成果')
for (const job of run.state.assignments) {
  add('### ' + job.brief + '　｜　完了 ' + job.results.length + '件')
  if (job.failedRuns) add('業務の中断・失敗　' + job.failedRuns + '件')
  if (job.boardError) field('未完了の理由', job.boardError)
  for (const result of [...job.results].reverse()) {
    const basis = meetings.findLast((m) => m.target === job.id && !m.portfolio && m.at <= result.at)
    add('#### ' + date(result.at))
    if (basis) add('実行直前の審議　' + reference(basis.seq))
    for (const [i, s] of result.steps.entries())
      field('工程 ' + (i + 1) + '　' + s.role + '　' + (s.name ?? ''), s.output)
  }
}
function audit(answer: NonNullable<ReturnType<typeof responseFor>>) {
  return (
    '応答 ' +
    answer.last.call +
    '　｜　送付 ' +
    refs(answer.sent) +
    '　｜　明示 ' +
    refs(answer.cited) +
    (answer.unknown.length ? '　｜　送付記録との一致を確認できない番号 ' + answer.unknown.join('、') : '')
  )
}
// Render each distinct excerpt once. Two meetings may receive the same record
// with different projections. Keep both in that case.
const excerpts = new Map<string, { record: { 出典: string; [field: string]: unknown }; calls: number[] }>()
for (const item of trace) {
  if (!counted.has(item.call) && !interim.has(item.call)) continue
  for (const record of item.knowledge?.関連する判断 ?? []) {
    const key = JSON.stringify(record)
    const group = excerpts.get(key) ?? { record, calls: [] }
    group.calls.push(item.call)
    excerpts.set(key, group)
  }
}
add('<a id="evidence"></a>', '## 実際に送付した先例の抜粋')
if (!excerpts.size) add('確定した審議と照合できた応答には、過去の判断の抜粋がありません。')
else
  add(
    '組織ナレッジから取り出した要点を掲載しています。省略記号や「非表示」は送付時の表記です。以下の番号は各担当の応答番号に対応します。',
  )
for (const { record, calls } of excerpts.values()) {
  const seq = Number(record.出典.slice('記録 #'.length))
  add('### ' + reference(seq) + '　送付内容', '**応答番号**　' + calls.join('、'))
  const lines = Object.entries(record)
    .filter(([field]) => field !== '出典')
    .map(
      ([field, value]) =>
        field + '　' + (typeof value === 'object' ? JSON.stringify(value) : String(value)),
    )
  add(quote(lines.join('\n')))
}
const comparison = await read('comparison-daily.json').catch((e: NodeJS.ErrnoException) => {
  if (e.code !== 'ENOENT') throw e
})
if (comparison) {
  const input = trace.find((t) => t.call === comparison.call)
  assert.equal(input?.role, comparison.role)
  assert.deepEqual(JSON.parse(input!.message!), comparison.original)
  assert.equal(comparison.arms.length, 2)
  add(
    '## 参考実験　日次分析で先例を外したときの違い',
    '正式な採決には含みません。同じモデルと推論設定、同じ工程・実績・会社の原則を使い、組織ナレッジの「関連する判断」と同じ業務の「過去の議事録」を空にした条件と、元の条件で、各1回分析しました。設計自体には前回の修正が残ります。各条件1回なので、応答の揺れを排除した検証ではありません。',
  )
  field('実際の審議での分析報告', comparison.original.summary)
  for (const a of comparison.arms)
    field(a.cond === 'empty' ? '先例を外した再分析' : '元と同じ先例を渡した再分析', a.response.summary)
}
const path = join(dir, 'minutes.md')
await writeFile(path, sections.join('\n\n') + '\n', { mode: 0o600 })
console.log(
  join(basename(dir), 'minutes.md'),
  meetings.length + '会議',
  rounds.length + 'ラウンド',
  counted.size + '担当応答を照合',
)

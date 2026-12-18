import type { Assignment, BoardMinute, CompanyNarrative } from '../server/schema.ts'

// Human-readable companion to an archived synthetic check. Never call a model
// to rewrite an officer's statement, even when an earlier vote has changed.
export function formatMinutes(
  request: { job: Assignment; company: CompanyNarrative; model: string; at: string },
  meeting: BoardMinute,
) {
  const { job, company } = request
  const date = (iso: string) =>
    new Intl.DateTimeFormat('ja-JP', {
      dateStyle: 'medium',
      timeStyle: 'medium',
      timeZone: 'Asia/Tokyo',
    }).format(new Date(iso))
  const roles = {
    CEO: '目的・提供価値',
    CAIO: 'AI人材・配置',
    CTO: '基盤・情報資産',
    CFO: '費用・投資効果',
    CRO: 'リスク・権限',
  }
  const status = (yes: boolean) => (yes ? '賛成' : '保留')
  const first = meeting.rounds[0]
  const lines: string[] = []
  function paragraph(text: string) {
    lines.push(text, '')
  }
  paragraph('# Vivant　' + (meeting.kind === 'regular' ? '定例会議' : '開始審議') + 'の議事録')
  paragraph('**' + meeting.summary + '**')
  paragraph('議題　' + job.brief)
  paragraph('架空の依頼を用いた実モデル試験　｜　' + request.model + '　｜　' + date(meeting.at) + ' JST')
  paragraph('会議ID　`' + meeting.id + '`')
  paragraph(
    '各役員が同じ案を個別に審査した記録です。判断理由、リスク、修正条件、工程と接続判断は台帳の原文です。役員同士の発言を再構成した会話や、実業務の完了記録は含みません。',
  )
  paragraph('## 投票の推移')
  const row = (cols: string[]) => lines.push('| ' + cols.join(' | ') + ' |')
  row(['役員', '責任範囲', ...meeting.rounds.map((_, i) => '第' + (i + 1) + '回')])
  row(['---', '---', ...meeting.rounds.map(() => ':---:')])
  for (const { name, role } of first.votes)
    row([
      role + ' ' + name,
      roles[role],
      ...meeting.rounds.map((r) => status(r.votes.find((v) => v.role === role)!.approve)),
    ])
  lines.push('')
  paragraph('## 依頼者が指定した条件')
  paragraph('**成果と完了条件**　' + job.outcome)
  paragraph('**手順と制約**　' + job.rules)
  paragraph(
    '**情報源**　' +
      job.sources
        .map((x) => [x.name, x.scope, x.route === 'manual' ? '手渡し' : x.route].join('・'))
        .join('、'),
  )
  paragraph('**会社の背景**　' + company.story)
  paragraph(
    '**会社の原則**　' +
      [company.mission, company.vision, company.values, company.priorities, company.boundaries].join(' '),
  )
  for (const [i, r] of meeting.rounds.entries()) {
    const count = r.votes.filter((v) => v.approve).length
    paragraph(
      '## 第' +
        (i + 1) +
        '回　' +
        (i ? '再設計案' : '当初案') +
        '　｜　賛成 ' +
        count +
        ' / ' +
        r.votes.length,
    )
    paragraph(
      date(r.at) +
        ' JST　｜　' +
        (r.proposal?.steps.length ?? 0) +
        '工程　｜　' +
        r.metrics.employees +
        '名',
    )
    if (r.analysis) paragraph('**分析担当の報告**　' + r.analysis)
    if (r.connection) paragraph('**AIツナグの接続判断**　' + r.connection)
    paragraph('### 審議した工程と担当')
    for (const [j, step] of (r.proposal?.steps ?? []).entries())
      paragraph(j + 1 + '. **' + step.role + '・' + (step.name ?? '氏名未設定') + '**　' + step.instruction)
    paragraph('### 役員の判断と改善条件')
    for (const v of r.votes) {
      paragraph('#### ' + v.role + '　' + v.name + '　｜　' + status(v.approve))
      paragraph('**判断理由**　' + v.reason)
      if (v.risk) paragraph('**リスク**　' + v.risk)
      if (v.directive) paragraph('**修正条件**　' + v.directive)
      if (v.supportPolicy !== undefined)
        paragraph('**全社方針案**　' + (v.supportPolicy ? '支持' : '不支持'))
    }
  }
  paragraph('## 最終決議')
  paragraph(meeting.summary)
  paragraph('台帳の記録番号　' + meeting.seq + '　／　審議した企業の原則　第' + company.version + '版')
  return lines.join('\n')
}

import { useState } from 'react'
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardList,
  Network,
  Users,
  GitFork,
  Workflow,
  Boxes,
  Newspaper,
  ShieldCheck,
  Sparkles,
  FileCheck2,
  Clock4,
  MessageCircle,
  X,
} from 'lucide-react'
import type { Props } from './main'
import { status } from './Work'
import secretary from '../../../docs/assets/members/sanada.png'
import '../../../docs/assets/office-scene.js'

declare global {
  interface Window {
    officeScene: (team: string, seat?: number) => string
  }
}
const modes = [
  ['flow', '業務フロー', Workflow],
  ['tree', '組織図', Network],
  ['office', 'オフィス', Boxes],
] as const

export default function Cockpit({ data: { state: s } }: Props) {
  const [mode, setMode] = useState('flow')
  const [filter, setFilter] = useState('todo')
  const [ask, setAsk] = useState(false)
  const [question, setQuestion] = useState(0)
  const { articles, incidents } = s
  const approved = articles.filter((a) => a.approved).length
  const issues = articles.filter((a) => a.issue).length
  const assigned = incidents.filter((a) => a.owner).length
  const total = articles.length + incidents.length,
    left = total - approved - assigned
  const employees = s.teams.reduce((n, t) => n + t.members.length, 1)
  const signals = incidents.reduce((n, c) => n + c.signals.length, 0)
  const rows = [
    ...incidents.map((c) => ({
      sec: true,
      id: c.id,
      title: c.title,
      more: c.signals.length + '件の通知',
      flag: c.owner ? '割当済み' : '担当未定',
      done: !!c.owner,
      by: c.by,
      priority: c.priority,
    })),
    ...articles.map((a, i) => ({
      sec: false,
      id: a.id,
      title: a.id === 'nec' && a.issue ? 'NEC原稿の指標と原典を照合' : a.title,
      more: a.source,
      flag: status(a),
      done: a.approved,
      by: ({ nec: '10:30', google: '11:30', techtouch: '13:00' } as Record<string, string>)[a.id] || '随時',
      priority: a.issue ? '確認' : '通常',
    })),
  ].sort((a, b) => a.by.localeCompare(b.by, 'ja', { numeric: true }))
  const todo = rows.filter((r) => !r.done)
  const shown = filter === 'todo' ? todo : filter === 'done' ? rows.filter((r) => r.done) : rows
  const link = (r: (typeof rows)[number]) => '#' + (r.sec ? 'sec' : 'pr') + '/' + r.id
  const briefing = !left
    ? '今日の判断は完了しました。割り当てた案件は引き続き調査待ちです。'
    : (assigned < incidents.length
        ? 'まず、' + incidents.find((c) => !c.owner)!.asset + 'の調査担当をお決めください。'
        : 'すべての案件に担当が決まりました。') +
      (issues
        ? '広報は原稿' + issues + '件に確認が必要です。'
        : articles.length > approved
          ? '広報はあと' + (articles.length - approved) + '件です。'
          : '広報の原稿は承認済みです。')
  const answers = [
    ['最初に確認することは？', briefing, todo.length ? link(todo[0]) : '#history'],
    [
      '広報の進み具合は？',
      articles.length +
        '件のうち' +
        approved +
        '件を承認しました。' +
        (issues ? '原典との照合が必要な原稿が' + issues + '件あります。' : '要確認の原稿はありません。') +
        ' 外部への投稿はありません。',
      '#pr/' + (articles.find((a) => a.issue)?.id || articles.find((a) => !a.approved)?.id || 'nec'),
    ],
    [
      '社内への影響は？',
      signals +
        '件の通知を' +
        incidents.length +
        '件の案件にまとめました。担当未定は' +
        (incidents.length - assigned) +
        '件。被害の有無は調査結果を待って判断します。',
      '#sec',
    ],
  ]
  const metrics = [
    {
      title: '判断待ち',
      value: left,
      unit: '件',
      caption: '全' + total + '件',
      icon: ClipboardList,
      style: 'gold',
      to: '#inbox',
    },
    {
      title: '原稿承認',
      value: approved,
      unit: '/ ' + articles.length + ' 件',
      caption: issues ? '要確認 ' + issues + '件' : '保留なし',
      icon: FileCheck2,
      style: 'jade',
      to: '#pr',
    },
    {
      title: '調査担当の割当',
      value: assigned,
      unit: '/ ' + incidents.length + ' 件',
      caption: '通知 ' + signals + '件',
      icon: ShieldCheck,
      style: 'indigo',
      to: '#sec',
    },
    {
      title: 'AI社員',
      value: employees,
      unit: '人',
      caption: s.teams.length + '部門・秘書含む',
      icon: Users,
      style: 'blue',
      to: '#org',
    },
  ]
  const steps = [
    [
      ['情報収集', articles.length + '件の原典', true],
      ['候補選定', articles.length + '件を選定', true],
      ['原稿検査', issues ? issues + '件を確認' : '確認済み', !issues],
      [
        '原稿承認',
        articles.length === approved ? '承認済み' : articles.length - approved + '件待ち',
        articles.length === approved,
      ],
    ],
    [
      ['通知確認', signals + '件を受信', true],
      ['案件集約', incidents.length + '案件', true],
      ['影響評価', '調査が必要', false],
      [
        '担当決定',
        assigned === incidents.length ? '割当済み' : incidents.length - assigned + '件待ち',
        assigned === incidents.length,
      ],
    ],
  ] as const
  return (
    <>
      <section className="metrics">
        {metrics.map((m) => (
          <a
            className={'panel metric ' + m.style}
            key={m.title}
            href={m.to}
            onClick={(e) => {
              if (m.to === '#inbox') {
                e.preventDefault()
                setFilter('todo')
                document.getElementById('inbox')?.scrollIntoView({ behavior: 'smooth' })
              }
            }}
          >
            <div className="spread">
              <div className="inline">
                <span className="symbol">
                  <m.icon />
                </span>
                {m.title}
              </div>
              <ArrowUpRight size={15} />
            </div>
            <div className="metric-value">
              <b>{m.value}</b>
              <span>{m.unit}</span>
              <small>{m.caption}</small>
            </div>
          </a>
        ))}
      </section>
      <div className="visual">
        <section className="panel operations">
          <div className="spread panelhead">
            <h2>演習の進み具合</h2>
            <div className="switch">
              {modes.map(([key, label, Icon]) => (
                <button key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>
                  <Icon />
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={'units ' + mode}>
            {s.teams.slice(0, 2).map((team, i) => {
              const href = '#' + team.id
              return (
                <div key={team.id} className={'unit ' + (i ? 'indigo' : 'jade')}>
                  <a href={href} className="spread teamtitle">
                    <div className="inline">
                      {i ? <ShieldCheck /> : <Newspaper />}
                      <b>{team.name}</b>
                      <span>{i ? '社内の脅威可視化' : 'AIニュース広報'}</span>
                    </div>
                    <span className="next">
                      {i ? '案件を見る' : '原稿を見る'}
                      <ChevronRight size={15} />
                    </span>
                  </a>
                  {mode === 'flow' ? (
                    <a href={href} className="flowchart">
                      {steps[i].map(([label, detail, ok], j) => (
                        <div
                          key={label}
                          className={'step ' + (ok ? 'done' : j === 3 ? 'waiting' : 'review')}
                        >
                          <div className="stephead">
                            {ok ? <Check /> : j === 3 ? <Clock4 /> : <CircleAlert />}
                            {label}
                          </div>
                          <small>{detail}</small>
                        </div>
                      ))}
                    </a>
                  ) : mode === 'tree' ? (
                    <a href={'#org/' + team.id} className="treechart">
                      <strong>
                        <GitFork size={16} />
                        {team.name}
                      </strong>
                      <div>
                        {team.members.map((m, j) => (
                          <span key={j}>
                            <b>{m.name}</b>
                            <small>{m.role}</small>
                          </span>
                        ))}
                      </div>
                    </a>
                  ) : (
                    <a className="scene" href={'#org/' + team.id} aria-label={team.name + 'の編成を確認'}>
                      <div dangerouslySetInnerHTML={{ __html: window.officeScene(i ? 'sec' : 'pr') }} />
                      <div className="seats">
                        {team.members.slice(0, 3).map((m) => (
                          <span key={m.role}>
                            {m.name} · {m.role}
                          </span>
                        ))}
                      </div>
                    </a>
                  )}
                </div>
              )
            })}
          </div>
        </section>
        <aside className="panel secretary">
          <div className="portrait">
            <img src={secretary} alt="専属AI秘書のイメージ" />
            <div>
              <span>
                <Sparkles size={16} />
                専属AI秘書
              </span>
              <small>静止画・定型回答</small>
            </div>
          </div>
          <div className="notes">
            <p>{s.paused ? '業務を停止しています。再開すると、途中の判断から続けられます。' : briefing}</p>
            <button
              className="btn primary"
              onClick={() => {
                setQuestion(0)
                setAsk(true)
              }}
            >
              <MessageCircle />
              秘書に聞く
              <ArrowRight />
            </button>
          </div>
        </aside>
      </div>
      <section id="inbox" className="panel inbox">
        <div className="spread panelhead">
          <h2>判断トレイ</h2>
          <div className="filters">
            {(
              [
                ['todo', '判断待ち', left],
                ['done', '対応済み', total - left],
                ['all', 'すべて', total],
              ] as const
            ).map(([id, label, count]) => (
              <button aria-pressed={filter === id} key={id} onClick={() => setFilter(id)}>
                {label}
                <b>{count}</b>
              </button>
            ))}
          </div>
        </div>
        {!shown.length ? (
          <div className="empty">
            <CircleCheck size={24} />
            {filter === 'todo' ? '判断待ちの案件はありません。' : '対応済みの案件はまだありません。'}
          </div>
        ) : (
          shown.map((row) => (
            <a key={row.id} className={'ticket ' + (row.sec ? 'indigo' : 'jade')} href={link(row)}>
              <time>{row.by}</time>
              <span className="dept">
                {row.sec ? <ShieldCheck /> : <Newspaper />}
                {s.teams[row.sec ? 1 : 0].name}
              </span>
              <div className="item">
                <strong>{row.title}</strong>
                <small>{row.more}</small>
              </div>
              <span className={'tag ' + (row.done ? 'ok' : row.flag === '要確認' ? 'warn' : '')}>
                {row.flag}
              </span>
              <ChevronRight size={17} />
            </a>
          ))
        )}
      </section>
      {ask && (
        <div className="backdrop" onClick={() => setAsk(false)}>
          <section
            className="panel dialog"
            role="dialog"
            aria-modal="true"
            aria-label="専属AI秘書"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAsk(false)
            }}
          >
            <div className="spread">
              <h2>専属AI秘書</h2>
              <button className="iconbtn" aria-label="閉じる" autoFocus onClick={() => setAsk(false)}>
                <X />
              </button>
            </div>
            <div className="inline reply">
              <img src={secretary} alt="" />
              <p>{answers[question][1]}</p>
            </div>
            <small>業務台帳に基づく定型回答です。</small>
            <div className="questions">
              {answers.map(([label], i) => (
                <button
                  key={i}
                  className={'btn ' + (i === question ? 'selected' : '')}
                  onClick={() => setQuestion(i)}
                >
                  {label}
                </button>
              ))}
            </div>
            <a href={answers[question][2]} className="btn primary">
              内容を確認する
              <ArrowRight />
            </a>
          </section>
        </div>
      )}
    </>
  )
}

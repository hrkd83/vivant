import { changeArticle, createArticles, type Article } from './news.ts'
import { groupSignals } from './grouping.ts'
import type { LedgerRecord, LogEvent } from './ledger.ts'

export type Signal = { id: string; caseId: string; time: string; text: string }
export type Incident = {
  id: string
  title: string
  asset: string
  priority: string
  by: string
  suggested: string
  owner: string | null
  task: string
  impact: string
  signals: Signal[]
}
export type Team = { id: string; name: string; goal: string; members: { name: string; role: string }[] }
export type Story = Article & { needsWriting?: boolean; generated?: boolean }
export type Company = {
  company: string
  teams: Team[]
  articles: Story[]
  incidents: Incident[]
  engine: 'rust' | 'typescript' | null
  paused: boolean
  lessons: { source: string; text: string; sourceVersion: number }[]
  lastRun?: { news: string; security: string; newsOK: boolean; securityOK: boolean; at: string }
}
export type Dashboard = LedgerRecord<Company> & { draftEnabled: boolean; demo: boolean }
export type Command = {
  action:
    | 'fix'
    | 'approve'
    | 'edit'
    | 'sourceChanged'
    | 'assign'
    | 'pause'
    | 'resume'
    | 'reset'
    | 'replay'
    | 'org'
    | 'collect'
    | 'draft'
    | 'morning'
  target?: string
  revision?: number
  title?: string
  body?: string
  owner?: string
  team?: Team
  company?: string
}
type Transition = { state: Company; event: Omit<LogEvent, 'seq' | 'at'> }
export class Invalid extends Error {}
export function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Invalid(message)
}
function short(value: unknown, limit: number) {
  requireValue(
    typeof value === 'string' && !!value.trim() && value.length <= limit,
    '入力が空欄か、文字数の上限を超えています。',
  )
  return value.trim()
}

const notices = [
  ['INC-21', '08:12', '通常と異なる環境からのサインイン通知'],
  ['INC-21', '08:15', '同じIDで新しい端末の利用を記録'],
  ['INC-21', '08:23', '同じIDで帳票の閲覧件数が増加'],
  ['INC-22', '08:30', '設計資料Aの共有範囲が拡大'],
  ['INC-22', '08:31', '同じ案件の設計資料Bの共有範囲が拡大'],
  ['INC-23', '08:47', '経理端末の状態報告が予定時刻を過ぎても未着'],
].map(([caseId, time, text], i) => ({ id: 'EVT-0' + (i + 1), caseId, time, text }))

const cases = [
  {
    id: 'INC-21',
    asset: '販売管理',
    title: '販売管理で普段と異なる操作',
    priority: '高',
    by: '09:30',
    suggested: 'ID管理班',
    task: '本人の利用状況と帳票の利用目的を確認し、受注処理への影響を報告してください。',
    impact:
      '3件とも同じIDの通知です。出張や機種変更でも起こり得ます。本人の利用か、情報流出があったかは未確認です。',
  },
  {
    id: 'INC-22',
    asset: '設計資料',
    title: '設計資料の共有範囲に変更',
    priority: '中',
    by: '10:00',
    suggested: '文書管理班',
    task: '文書ごとに承認履歴を確認し、意図した共有先と実際の閲覧範囲を照合してください。',
    impact: '関連する文書は2件です。取引先との共同作業の可能性があります。社外からの閲覧は未確認です。',
  },
  {
    id: 'INC-23',
    asset: '経理端末',
    title: '経理端末の状態報告が途絶',
    priority: '要確認',
    by: '11:00',
    suggested: '端末管理班',
    task: '点検予定と最後に状態を確認できた時刻を突き合わせ、次の確認時刻を記録してください。',
    impact: '現在、状態を観測できません。定期点検の可能性もあり、経理業務への影響は不明です。',
  },
]
function aggregate(input: Signal[], prior: Incident[] = []) {
  const { engine, groups } = groupSignals(input)
  const byId = new Map(input.map((n) => [n.id, n]))
  const incidents = groups.map(({ caseId, signalIds }) => ({
    ...cases.find((c) => c.id === caseId)!,
    owner: prior.find((c) => c.id === caseId)?.owner ?? null,
    signals: signalIds.map((id) => ({ ...byId.get(id)! })),
  }))
  return { incidents, engine }
}

export function initial(): Transition {
  return {
    state: {
      company: '',
      teams: [],
      articles: [],
      incidents: [],
      engine: null,
      paused: false,
      lessons: [],
    },
    event: { actor: 'VIVANT', target: 'org', action: 'initialize', label: 'ローカル台帳を作成' },
  }
}

export function initialExercise(): Transition {
  return {
    state: {
      company: 'VIVANT',
      paused: false,
      articles: createArticles(),
      lessons: [],
      ...aggregate(notices),
      teams: [
        {
          id: 'pr',
          name: '広報部',
          goal: 'AIの最新動向を、試したくなるニュースにする',
          members: [
            { name: '森川', role: '調査' },
            { name: '水野', role: '編集' },
            { name: '真田', role: '品質管理' },
          ],
        },
        {
          id: 'sec',
          name: 'セキュリティ部',
          goal: '社内の通知を集約し、確認を急ぐ案件を見極める',
          members: [
            { name: '戸田', role: '監視' },
            { name: '新井', role: '分析' },
            { name: '高瀬', role: '影響評価' },
          ],
        },
      ],
    },
    event: {
      actor: 'VIVANT',
      target: 'org',
      action: 'initialize',
      label: '広報原稿3件を準備し、架空の通知6件を3案件に集約',
    },
  }
}

// Mutations are synchronous: every decision and its audit record commit as one transaction.
export function transition(
  previous: Company,
  cmd: Command,
  extra?: { items?: Article[]; draft?: { title: string; body: string } },
): Transition {
  const state = structuredClone(previous)
  const { action, target = 'org' } = cmd
  const done = (label: string, actor = '経営責任者'): Transition => ({
    state,
    event: { label, actor, action, target },
  })
  requireValue(!state.paused || action === 'resume', '業務を停止中です。再開後に操作してください。')
  switch (action) {
    case 'morning': {
      // Both steps are independent. A failed source must not erase the previous data.
      let security = '集約に失敗しました。前回の案件を表示しています。'
      let news = '公式RSSに接続できませんでした。保存済みの候補を表示しています。'
      let securityOK = false
      try {
        const result = transition(previous, { action: 'replay' })
        state.incidents = result.state.incidents
        state.engine = result.state.engine
        securityOK = true
        security =
          '演習の通知' +
          notices.length +
          '件を' +
          state.incidents.length +
          '案件に集約。担当を維持しました。'
      } catch {
        /* Retain the existing incidents on worker failure. */
      }
      if (extra?.items) {
        const result = transition(previous, { action: 'collect' }, extra)
        state.articles = result.state.articles
        news = result.event.label
      }
      state.lastRun = { news, security, newsOK: !!extra?.items, securityOK, at: new Date().toISOString() }
      return done('朝の業務　' + news + ' ／ ' + security, 'VIVANT')
    }
    case 'reset':
      return {
        ...initialExercise(),
        event: { action, target: 'org', label: '演習用の2部門と案件を初期化', actor: '経営責任者' },
      }
    case 'pause':
    case 'resume':
      requireValue(state.paused === (action === 'resume'), '稼働状態が変わりました。')
      state.paused = !state.paused
      return done(state.paused ? '全業務の新しい処理を停止' : '全業務を再開')
    case 'replay': {
      const before = state.incidents.flatMap((c) => c.signals)
      Object.assign(state, aggregate([...before, ...notices], state.incidents))
      return done('通知6件を再集約。重複6件を除外し、担当と3案件を維持', state.teams[1].members[1].name)
    }
    case 'org': {
      const t = cmd.team
      state.company = short(cmd.company, 36)
      requireValue(
        t && Array.isArray(t.members) && t.members.length >= 1 && t.members.length <= 12,
        'AI社員を1〜12人設定してください。',
      )
      const pos = state.teams.findIndex((item) => item.id === t.id)
      requireValue(pos >= 0 || (!t.id && state.teams.length < 20), '部門を追加できません。')
      const current = state.teams[pos]
      const name = short(t.name, 26)
      requireValue(
        !state.teams.some((other) => other.id !== t.id && other.name === name),
        '同じ部門名が存在します。',
      )
      const members = t.members.map((m) => ({ name: short(m?.name, 20), role: short(m?.role, 20) }))
      requireValue(
        new Set(members.map((m) => m.name)).size === members.length,
        '部門内のAI社員の名前を区別してください。',
      )
      if (current?.id === 'pr' || current?.id === 'sec') {
        requireValue(
          current.members.slice(0, 3).every((m, i) => m.role === members[i]?.role),
          '業務に必要な職務は維持してください。',
        )
      }
      const team = { id: current?.id ?? crypto.randomUUID(), goal: short(t.goal, 160), name, members }
      if (current) state.teams[pos] = team
      else state.teams.push(team)
      return done(name + 'の編成を' + (current ? '更新' : '新設') + '（AI社員' + members.length + '人）')
    }
    case 'collect': {
      const ids = new Set(state.articles.map((a) => a.id)),
        urls = new Set(state.articles.map((a) => a.url))
      requireValue(extra?.items, '取得結果がありません。')
      const items = extra.items
        .filter((a) => {
          if (ids.has(a.id) || urls.has(a.url)) return false
          ids.add(a.id)
          urls.add(a.url)
          return true
        })
        .map((a) => ({ ...a, needsWriting: true }))
      state.articles.unshift(...items)
      return done(
        items.length
          ? '公式RSSから' + items.length + '件の新しい候補を取得'
          : '公式RSSを確認。新しい候補はありません',
        state.teams.find((t) => t.id === 'pr')?.members[0].name ?? 'RSS取得（手動）',
      )
    }
    case 'assign': {
      const c = state.incidents.find((i) => i.id === target)
      requireValue(c, '調査案件が見つかりません。')
      requireValue(cmd.owner && cases.some((i) => i.suggested === cmd.owner), '指定できない担当です。')
      requireValue(c.owner !== cmd.owner, 'すでに同じ担当が割り当てられています。')
      c.owner = cmd.owner
      return done(c.id + '　' + c.asset + 'の調査を' + c.owner + 'に割り当て')
    }
    case 'fix':
    case 'approve':
    case 'edit':
    case 'sourceChanged':
    case 'draft': {
      const pos = state.articles.findIndex((a) => a.id === target)
      const story = state.articles[pos]
      requireValue(story && story.revision === cmd.revision, '最新版の原稿を確認してください。')
      requireValue(action !== 'approve' || !story.needsWriting, '候補を編集して投稿案を作成してください。')
      const input = action === 'draft' ? extra?.draft : cmd
      const edit = action === 'edit' || action === 'draft'
      if (edit) {
        short(input?.title, 240)
        short(input?.body, 4000)
        requireValue(
          input?.title?.trim() !== story.title || input?.body?.trim() !== story.body,
          '変更してから保存してください。',
        )
      }
      let updated: Story
      try {
        updated = changeArticle(story, action === 'draft' ? 'edit' : action, {
          revision: story.revision,
          title: input?.title,
          body: input?.body,
        })
      } catch (e) {
        throw new Invalid((e as Error).message)
      }
      if (edit) updated.needsWriting = false
      if (action === 'draft') updated.generated = true
      state.articles[pos] = updated
      if (action === 'sourceChanged') state.lessons = state.lessons.filter((l) => l.source !== target)
      if (
        target === 'nec' &&
        action === 'approve' &&
        story.revision > 1 &&
        !state.lessons.length &&
        story.body.includes('起票額') &&
        story.body.includes('伸び率')
      ) {
        state.lessons.push({
          source: target,
          text: '伸び率同士の比較と売上倍率を区別し、指標名と比較対象を原典で確認する。',
          sourceVersion: story.sourceVersion,
        })
      }
      const labels = {
        fix: '原稿を再検査',
        approve: '原稿を承認',
        edit: '原稿を編集',
        sourceChanged: '原典の更新を模擬し再確認待ちに変更',
        draft: 'Azureで草稿を生成',
      }
      const pr = state.teams.find((t) => t.id === 'pr')
      const actor =
        action === 'fix'
          ? (pr?.members[2].name ?? '定型検査')
          : action === 'draft'
            ? (pr?.members[1].name ?? 'Azure OpenAI')
            : '経営責任者'
      return done(story.source + '　' + labels[action] + '（版 ' + updated.revision + '）', actor)
    }
    default:
      throw new Invalid('実行できない操作です。')
  }
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { initial, initialExercise, Invalid, transition, type Command, type Company } from './workflow.ts'

function articleCommand(state: Company, target: string, action: Command['action']) {
  const article = state.articles.find((a) => a.id === target)!
  return { action, target, revision: article.revision }
}

test('演習の初期化で広報3件と2部門を用意し、通知6件を重複なく3案件にまとめる', () => {
  const { state, event } = initialExercise()
  assert.equal(event.action, 'initialize')
  assert.equal(state.paused, false)
  assert.deepEqual(
    state.teams.map((t) => t.id),
    ['pr', 'sec'],
  )
  assert.deepEqual(
    state.articles.map((a) => a.id),
    ['nec', 'google', 'techtouch'],
  )
  assert.deepEqual(state.lessons, [])
  assert.deepEqual(
    state.incidents.map((c) => [c.id, c.signals.length, c.owner]),
    [
      ['INC-21', 3, null],
      ['INC-22', 2, null],
      ['INC-23', 1, null],
    ],
  )
  assert.equal(new Set(state.incidents.flatMap((c) => c.signals.map((s) => s.id))).size, 6)
  for (const item of state.incidents) assert.ok(item.signals.every((s) => s.caseId === item.id))
  assert.notStrictEqual(state.incidents[0].signals[0], initialExercise().state.incidents[0].signals[0])
})

test('NECの教訓は訂正版の承認時にのみ残し、原典更新で失効して再承認時に新しい版を記録する', () => {
  const start = initialExercise().state
  const old = articleCommand(start, 'nec', 'approve')
  assert.throws(() => transition(start, old), Invalid)
  const fixed = transition(start, articleCommand(start, 'nec', 'fix'))
  assert.equal(fixed.event.actor, start.teams[0].members[2].name)
  assert.equal(fixed.state.lessons.length, 0)
  assert.throws(() => transition(fixed.state, old), /最新版/)
  const approved = transition(fixed.state, articleCommand(fixed.state, 'nec', 'approve')).state
  assert.equal(approved.lessons.length, 1)
  assert.equal(approved.lessons[0].source, 'nec')
  assert.match(approved.lessons[0].text, /伸び率/)
  assert.equal(approved.lessons[0].sourceVersion, approved.articles[0].sourceVersion)
  const changed = transition(approved, articleCommand(approved, 'nec', 'sourceChanged')).state
  assert.equal(changed.articles[0].approved, false)
  assert.deepEqual(changed.lessons, [])
  assert.equal(approved.lessons.length, 1)
  assert.throws(() => transition(changed, articleCommand(changed, 'nec', 'approve')), Invalid)
  const checked = transition(changed, articleCommand(changed, 'nec', 'fix')).state
  const renewed = transition(checked, articleCommand(checked, 'nec', 'approve')).state
  assert.equal(renewed.lessons[0].sourceVersion, approved.lessons[0].sourceVersion + 1)
})

test('RSSは既存・同時取得のIDとURLを重複排除し、変更を保存するまで承認を止める', () => {
  const start = initialExercise().state
  const original = start.articles[1]
  const item = { ...original, id: 'feed-example', url: 'https://blog.google/example/' }
  const items = [
    { ...original, id: 'feed-old-url' },
    { ...original, url: 'https://blog.google/other/' },
    item,
    { ...item, id: 'feed-same-url' },
    { ...item, url: 'https://blog.google/another/' },
  ]
  const { state, event } = transition(start, { action: 'collect' }, { items })
  assert.equal(event.actor, state.teams[0].members[0].name)
  assert.equal(state.articles.length, start.articles.length + 1)
  assert.equal(state.articles[0].id, item.id)
  assert.equal(state.articles[0].needsWriting, true)
  assert.throws(() => transition(state, articleCommand(state, item.id, 'approve')), /編集/)
  const edit = articleCommand(state, item.id, 'edit')
  assert.throws(() => transition(state, { ...edit, title: item.title, body: ' ' + item.body }), /変更/)
  const written = transition(state, {
    ...edit,
    title: '新しい見出し',
    body: '原典を確認した上で書いた本文です。',
  }).state
  const approved = transition(written, articleCommand(written, item.id, 'approve')).state
  assert.ok(approved.articles[0].approved)
  assert.deepEqual(transition(approved, { action: 'collect' }, { items }).state.articles, approved.articles)
})

test('草稿作成はサーバーの生成結果だけを採用し、承認待ちにする', () => {
  const start = initialExercise().state
  const cmd = { ...articleCommand(start, 'google', 'draft'), title: '入力した見出し', body: '入力した本文' }
  assert.throws(() => transition(start, cmd), Invalid)
  const draft = { title: '通話が終わったら？', body: '通話後も作業を継続できます。' }
  const { state, event } = transition(start, cmd, { draft })
  const story = state.articles.find((a) => a.id === cmd.target)!
  assert.equal(event.actor, start.teams[0].members[1].name)
  assert.equal(story.title, draft.title)
  assert.equal(story.body, draft.body)
  assert.equal(story.generated, true)
  assert.equal(story.approved, false)
})

test('停止中は再開だけを許可し、再開で停止前の状態に戻す', () => {
  const start = initialExercise().state
  const stopped = transition(start, { action: 'pause' }).state
  assert.ok(stopped.paused)
  for (const action of [
    'reset',
    'pause',
    'assign',
    'replay',
    'fix',
    'edit',
    'approve',
    'sourceChanged',
    'draft',
    'collect',
    'org',
  ] as const) {
    assert.throws(() => transition(stopped, { action }), /停止中/)
  }
  const running = transition(stopped, { action: 'resume' }).state
  assert.deepEqual(running, start)
  assert.throws(() => transition(running, { action: 'resume' }), Invalid)
})

test('担当の変更を記録し、繰り返し再集約しても担当・案件・通知を維持する', () => {
  const start = initialExercise().state
  const [first, second] = start.incidents
  const assign = { action: 'assign', target: first.id, owner: first.suggested } as const
  assert.throws(() => transition(start, { ...assign, owner: '不明な担当' }), Invalid)
  const assigned = transition(start, assign).state
  assert.throws(() => transition(assigned, assign), Invalid)
  const changed = transition(assigned, { ...assign, owner: second.suggested })
  assert.equal(changed.event.target, first.id)
  assert.equal(changed.state.incidents[0].owner, second.suggested)
  assert.equal(assigned.incidents[0].owner, first.suggested)
  const replayed = transition(changed.state, { action: 'replay' })
  assert.equal(replayed.event.actor, start.teams[1].members[1].name)
  assert.deepEqual(replayed.state.incidents, changed.state.incidents)
  assert.deepEqual(
    transition(replayed.state, { action: 'replay' }).state.incidents,
    changed.state.incidents,
  )
})

test('部門を新設・改名し、社員名の重複や既存の必須職務の削除を拒否する', () => {
  const start = initialExercise().state
  const team = { id: '', name: '開発部', goal: '製品の改善', members: [{ name: '池田', role: '設計' }] }
  const create = { action: 'org', company: ' 新会社 ', team } as const
  const added = transition(start, create).state
  assert.equal(added.company, '新会社')
  assert.equal(added.teams.length, 3)
  assert.ok(added.teams[2].id)
  assert.throws(() => transition(added, create), /同じ部門名/)
  assert.throws(
    () =>
      transition(added, {
        ...create,
        team: { ...added.teams[2], members: [...team.members, ...team.members] },
      }),
    /名前/,
  )
  const pr = structuredClone(added.teams[0])
  assert.throws(
    () => transition(added, { ...create, team: { ...pr, members: pr.members.slice(0, 2) } }),
    /職務/,
  )
  pr.name = '企業広報部'
  pr.members[2].name = '秋田'
  const updated = transition(added, { ...create, team: pr }).state
  assert.deepEqual(updated.teams[0], pr)
  assert.deepEqual(updated.teams.slice(1), added.teams.slice(1))
  assert.equal(transition(updated, articleCommand(updated, 'nec', 'fix')).event.actor, '秋田')
  assert.deepEqual(transition(updated, { action: 'reset' }).state, start)
})

test('朝の業務は一方の失敗時も他の成果を保持し、再実行しても重複させない', () => {
  const start = initialExercise().state
  const local = transition(start, { action: 'morning' }).state
  assert.equal(local.lastRun?.newsOK, false)
  assert.equal(local.lastRun?.securityOK, true)
  assert.deepEqual(local.incidents, start.incidents)
  assert.deepEqual(local.articles, start.articles)
  const input = { items: [{ ...start.articles[1], id: 'feed-one', url: 'https://blog.google/article/' }] }
  const first = transition(start, { action: 'morning' }, input).state
  assert.equal(first.articles.length, 4)
  assert.equal(first.lastRun?.newsOK, true)
  assert.equal(transition(first, { action: 'morning' }, input).state.articles.length, 4)
  const broken = structuredClone(start)
  broken.incidents[0].signals[0].caseId = 'INC-22'
  const partial = transition(broken, { action: 'morning' }, input).state
  assert.equal(partial.lastRun?.securityOK, false)
  assert.equal(partial.lastRun?.newsOK, true)
  assert.deepEqual(partial.incidents, broken.incidents)
})

test('通常の台帳は空で、最初の部門も自由に職務を変更できる', () => {
  const start = initial().state
  assert.equal(start.company, '')
  assert.equal(start.engine, null)
  assert.deepEqual([start.teams, start.articles, start.incidents, start.lessons], [[], [], [], []])
  const cmd: Command = {
    action: 'org',
    company: '自社',
    team: {
      id: '',
      name: '最初の部門',
      goal: '改善',
      members: [{ name: '担当', role: '設計' }],
    },
  }
  const saved = transition(start, cmd).state
  const updated = transition(saved, {
    action: 'org',
    company: saved.company,
    team: { ...saved.teams[0], members: [{ name: '担当', role: '評価' }] },
  }).state
  assert.equal(updated.teams[0].members[0].role, '評価')
  assert.deepEqual(updated.incidents, [])
})

test('通常のRSS取得と原稿編集は部門や社員が未登録でも可能。社員名を実行者に使わない', () => {
  const item = { ...initialExercise().state.articles[1], id: 'feed-example' }
  const collected = transition(initial().state, { action: 'collect' }, { items: [item] })
  assert.equal(collected.event.actor, 'RSS取得（手動）')
  const start = collected.state
  assert.equal(start.articles.length, 1)
  const draft = { title: '新着記事', body: '投稿案の本文' }
  const generated = transition(start, articleCommand(start, item.id, 'draft'), { draft })
  assert.equal(generated.event.actor, 'Azure OpenAI')
  const manual = transition(start, { ...articleCommand(start, item.id, 'edit'), ...draft }).state
  const result = transition(manual, articleCommand(manual, item.id, 'approve'))
  assert.ok(result.state.articles[0].approved)
  assert.equal(result.state.teams.length, 0)
})

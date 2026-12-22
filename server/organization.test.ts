import { approvedView, fixtureNarrative } from '../scripts/fixtures/board.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { organizationContext, voiceStatus } from './organization.ts'
import type { Assignment, Dashboard } from './schema.ts'

const now = new Date('2026-12-17T16:00:00Z')
const session = { id: '非公開の要求', since: now.toISOString(), target: '非公開の業務', role: '照合' }
const turn = { model: '非公開のモデル', question: '非公開の相談', answer: '非公開の返答' }
const step = { role: '照合', instruction: '非公開の指示' }
const result = {
  at: '2026-12-17T15:00:00.000Z',
  model: turn.model,
  steps: [{ ...step, role: '前担当', id: '非公開の社員', output: '非公開の成果物' }],
}
function job(id = session.target, brief = '発注の照合'): Assignment {
  const job: Assignment = {
    id,
    brief,
    approved: true,
    model: turn.model,
    outcome: '非公開の成果条件',
    rules: '非公開の規定',
    discussion: [turn],
    sources: [
      { route: 'manual', name: '非公開の資料', scope: '非公開の範囲', operation: '', endpoint: '' },
    ],
    steps: [step, step],
    results: [],
  }
  return job.approved ? approvedView(job) : job
}
function snapshot(...assignments: Assignment[]): Dashboard {
  return {
    seq: 17,
    events: [],
    endpoints: [{ id: turn.model, name: '非公開の接続', protocol: 'LLM' }],
    state: { assignments, chat: [turn] },
  }
}

test('作戦室と同じ状態と日本時間の日次集計を使い、相談中も工程案・過去の担当を稼働中と数えない', () => {
  const data = snapshot(
    { ...job(), results: [{ ...result, at: '2026-12-17T14:59:59.999Z' }, result] },
    { ...job('b'), approved: false },
    { ...job('c'), model: '' },
    { ...job('d'), approved: false, steps: [] },
  )
  data.state.active = { ...session, action: 'chat', role: 'AI連絡官' }
  const before = structuredClone(data)
  const view = JSON.parse(organizationContext(data, { now }))
  assert.deepEqual(view.集計, {
    委託業務: 4,
    状態別: { 実行可能: 1, 審議待ち: 1, 接続要確認: 1, 設計待ち: 1 },
    承認済み: 2,
    稼働中のAI社員: 0,
    完了回数: 2,
    本日の成果物数_日本時間: 1,
  })
  assert.equal(view.時点, now.toISOString())
  assert.equal(view.台帳版, data.seq)
  assert.equal(view.実行中, null)
  assert.equal(view.業務[0].最終完了, result.at)
  assert.deepEqual(view.業務[0].設計職務順, ['照合', '照合'])
  assert.deepEqual(view.業務[0].前回の回収済み職務順, ['前担当'])
  assert.deepEqual(data, before)
})

test('標準定例と個別委託を区別し、企業情報の登録を状態にだけ反映する', () => {
  const data = snapshot(
    {
      ...job('routine', '単価更新'),
      presetId: 'prices',
      board: undefined,
      presetApproval: { version: 1, at: result.at, fingerprint: '非公開の指紋', seats: [] },
    },
    job('order'),
  )
  const initial = JSON.parse(organizationContext(data, { target: 'routine' }))
  assert.equal(initial.集計.個別委託, 0)
  assert.equal(initial.業務[0].状態, '承認済み · 企業情報待ち')
  data.state.narrative = { ...fixtureNarrative, mission: '非公開の企業情報' }
  const raw = organizationContext(data)
  assert.doesNotMatch(raw, /非公開/)
  const view = JSON.parse(raw)
  assert.equal(view.集計.委託業務, 2)
  assert.equal(view.集計.標準定例, 1)
  assert.equal(view.集計.個別委託, 1)
  assert.equal(view.業務[0].区分, '標準定例')
  assert.equal(view.業務[0].状態, '実行可能')
  assert.equal(view.業務[1].区分, '個別委託')
  const compact = JSON.parse(organizationContext(data, { budget: raw.length - 1 }))
  assert.equal(compact.省略件数, 1)
  assert.deepEqual(compact.集計, view.集計)
  const individual = JSON.parse(organizationContext(data, { target: 'order' }))
  assert.equal(individual.集計.委託業務, 1)
  assert.equal(individual.集計.標準定例, undefined)
  assert.equal(individual.集計.個別委託, undefined)
})

test('ハヤトは旧業務名で後継を特定し、旧業務を重複集計せず元の相談も渡さない', () => {
  const data = snapshot(
    job('other', '別の業務'),
    { ...job('current', '統合した照合'), predecessors: [session.target] },
    { ...job(), approved: false, supersededBy: ['current'] },
  )
  const raw = organizationContext(data, { query: '発注の照合' })
  const view = JSON.parse(raw)
  assert.equal(view.集計.委託業務, 2)
  assert.equal(view.業務[0].依頼, '統合した照合')
  assert.deepEqual(view.業務[0].再編前の業務, ['発注の照合'])
  assert.doesNotMatch(raw, /非公開/)
  assert.doesNotMatch(organizationContext(data, { target: 'current' }), /発注の照合/)
})

test('資料準備、実行中の同名工程、回収後を区別し、対象外の業務を集計にも含めない', () => {
  const data = snapshot(job('b', '別件'), { ...job(), results: [result] })
  data.state.active = { ...session, action: 'run', role: '資料の準備' }
  const preparing = JSON.parse(organizationContext(data))
  assert.match(preparing.実行中.状態, /準備/)
  assert.equal(preparing.集計.稼働中のAI社員, 0)
  data.state.active = { ...session, action: 'run', agent: '非公開の担当' }
  data.events = ['agent', 'agent', 'begin'].map((action, i) => ({
    seq: data.seq - i,
    target: session.target,
    at: session.since,
    action,
    label: '非公開の履歴',
    actor: 'Vivant',
  }))
  const raw = organizationContext(data)
  assert.doesNotMatch(raw, /非公開/)
  const running = JSON.parse(raw)
  assert.equal(running.集計.稼働中のAI社員, 1)
  assert.equal(running.実行中.工程番号, 2)
  assert.equal(running.実行中.職務, step.role)
  assert.equal(running.業務[0].状態, '実行中')
  const scoped = organizationContext(data, { target: 'b' })
  assert.doesNotMatch(scoped, /発注|前担当/)
  const view = JSON.parse(scoped)
  assert.equal(view.実行中, null)
  assert.equal(view.集計.稼働中のAI社員, 0)
  assert.equal(view.集計.委託業務, 1)
  assert.equal(view.集計.完了回数, 0)
  assert.deepEqual(JSON.parse(organizationContext(data, { target: '不明' })).業務, [])
  delete data.state.active
  assert.equal(JSON.parse(organizationContext(data)).実行中, null)
})

test('待機と回収を区別し、兼務した担当は最後に回収された時点で一度だけ数える', () => {
  const agent = {
    model: turn.model,
    tools: [],
    turns: 2,
    limit: 4,
    startedAt: session.since,
    state: 'released',
  } as const
  const first = { ...agent, tools: [], id: '非公開の担当1', role: '編集', endedAt: '2026-12-17T15:00:02Z' }
  const second = { ...agent, tools: [], id: '非公開の担当2', role: '照合', endedAt: '2026-12-17T15:00:01Z' }
  const data = snapshot({ ...job(), results: [{ ...result, agents: [first, second] }] })
  data.state.active = {
    ...session,
    action: 'run',
    agent: '非公開',
    agents: [{ ...first, state: 'waiting' }, second],
  }
  const raw = organizationContext(data)
  assert.doesNotMatch(raw, /非公開/)
  const view = JSON.parse(raw)
  assert.deepEqual(view.業務[0].前回の回収済み職務順, ['照合', '編集'])
  assert.deepEqual(view.実行中.待機中の職務, ['編集'])
  assert.deepEqual(view.実行中.回収済みの職務, ['照合'])
})

test('接続情報・IDや本文を含めず、依頼と担当のラベルは一行に制限する', () => {
  const data = snapshot(
    { ...job(), brief: '発注\n非公開の依頼本文', results: [result] },
    job('b', 'https://example.org/非公開'),
    { ...job('c', 'APIキー：非公開'), steps: [{ ...step, role: 'Bearer 非公開' }] },
    job('d', '連絡先 contact@example.com'),
    job('e', 'C:\\Users\\非公開'),
    job('f', '機密以外'.repeat(50) + '非公開'),
  )
  const text = organizationContext(data)
  assert.doesNotMatch(text, /非公開|example|Bearer|Users/)
  assert.equal(JSON.parse(text).業務[0].依頼, '発注')
  assert.ok(JSON.parse(text).業務.at(-1).依頼.length <= 49)
})

test('名簿の名前を過去の社員IDで引き当て、同じ職務の後任と区別する。名前と職務を両方で検索できる', () => {
  const data = snapshot(job('別業務', '別件'), {
    ...job(),
    steps: [{ ...step, name: 'AIセイ' }],
    results: [
      {
        ...result,
        agents: [
          {
            employeeId: '非公開の社員ID',
            id: '非公開の実行ID',
            role: step.role,
            state: 'released',
            tools: [],
            model: turn.model,
            turns: 1,
            limit: 4,
            startedAt: result.at,
          },
        ],
      },
    ],
  })
  data.directory = [
    {
      id: '非公開の社員ID',
      role: step.role,
      name: 'AIノゾミ',
      status: 'retired',
      scope: session.target,
      createdAt: result.at,
    },
  ]
  for (const query of ['AIノゾミの前回の仕事', 'せいの仕事は？']) {
    const raw = organizationContext(data, { query, now })
    assert.doesNotMatch(raw, /非公開/)
    const first = JSON.parse(raw).業務[0]
    assert.equal(first.依頼, '発注の照合')
    assert.deepEqual(first.設計職務順, ['AIセイ（照合）'])
    assert.deepEqual(first.前回の回収済み職務順, ['AIノゾミ（照合）'])
  }
  assert.match(voiceStatus(data, { query: 'ノゾミの成果物', now }).join(''), /AIノゾミ/)
  assert.deepEqual(data.state.assignments[1].results[0].agents?.[0].name, undefined)
})

test('件数は全体のまま、実行中・質問に合う依頼や職務・直近の完了を優先し、上限内で省略件数を返す', () => {
  const data = snapshot(
    ...Array.from({ length: 1000 }, (_, i) => job(String(i), '定例業務' + i)),
    { ...job('last', '納期回答の取りまとめ'), steps: [{ ...step, role: '調達班' }] },
    { ...job('recent', '予算確認'), results: [result] },
    job(),
  )
  data.state.active = { ...session, action: 'run', agent: '非公開の担当' }
  for (const query of ['納期回答はどうなった？', '調達班の状況は？']) {
    for (const budget of [1700, 4200]) {
      const text = organizationContext(data, { query, budget })
      const view = JSON.parse(text)
      assert.ok(text.length <= budget)
      assert.equal(view.業務[0].依頼, '発注の照合')
      assert.equal(view.業務[1].依頼, '納期回答の取りまとめ')
      assert.match(text, /予算確認/)
      assert.equal(view.集計.委託業務, 1003)
      assert.ok(view.省略件数 > 0)
      assert.equal(view.省略件数 + view.業務.length, 1003)
    }
  }
})

function statusFrames(data: Dashboard, query?: string, target?: string) {
  const lines = voiceStatus(data, { now, query, target })
  assert.ok(lines.length >= 1 && lines.length <= 2)
  return lines.map((line) => {
    assert.ok(Buffer.byteLength(JSON.stringify(line)) <= 350)
    assert.match(line, /^台帳\{/)
    assert.doesNotMatch(line, /非公開/)
    const content = JSON.parse(line.slice('台帳'.length))
    assert.equal(content.台帳版, data.seq)
    return content
  })
}

test('通話では準備・実行・完了を区別し、新規完了時だけ前回実績を追加する', () => {
  const data = snapshot(job(), job('other', '別件'))
  data.state.active = { ...session, action: 'run', role: '資料の準備' }
  const [preparing] = statusFrames(data)
  assert.match(preparing.状態, /準備/)
  assert.equal(preparing.稼働中のAI社員, 0)
  data.state.active = { ...session, action: 'run', agent: '非公開の担当' }
  const [running] = statusFrames(data)
  assert.equal(running.職務, '照合')
  assert.equal(running.稼働中のAI社員, 1)
  assert.equal(running.工程, '1/2')
  delete data.state.active
  data.state.assignments[0].results.push(result)
  data.events.unshift({
    seq: ++data.seq,
    action: 'run',
    target: session.target,
    label: '非公開の履歴',
    actor: 'Vivant',
    at: result.at,
  })
  const [idle, last] = statusFrames(data)
  assert.equal(idle.稼働中のAI社員, 0)
  assert.equal(idle.実行中, null)
  assert.equal(idle.本日の成果物数_日本時間, 1)
  assert.deepEqual(last.前回の回収済み職務順, ['前担当'])
  assert.equal(last.最終完了, result.at)
  const scoped = statusFrames(data, '前担当', 'other')
  assert.equal(scoped.length, 1)
  assert.equal(scoped[0].本日の成果物数_日本時間, 0)
  data.events.unshift({ ...data.events[0], seq: ++data.seq, action: 'chat' })
  assert.equal(statusFrames(data).length, 1)
  assert.deepEqual(statusFrames(data, '前担当')[1].前回の回収済み職務順, ['前担当'])
})

test('通話中の質問では、実行中の業務と別に該当する業務の設計職務を示す', () => {
  const data = snapshot(
    ...Array.from({ length: 1000 }, (_, i) => job(String(i), '定例' + i)),
    { ...job('other', '工場の棚卸し'), steps: [{ ...step, role: '集計担当' }] },
    job(),
  )
  data.state.active = { ...session, action: 'run', agent: '非公開の担当' }
  const [current] = statusFrames(data)
  assert.equal(current.委託業務, 1002)
  for (const query of ['棚卸しはどうなった？', '集計担当は何の仕事だっけ？']) {
    const [same, related] = statusFrames(data, query)
    assert.deepEqual(same, current)
    assert.equal(same.実行中, '発注の照合')
    assert.equal(related.依頼, '工場の棚卸し')
    assert.deepEqual(related.設計職務順, ['集計担当'])
  }
})

test('引用符と多バイト文字を含む長い名称でも通話用のJSONは欠けず、最大8工程を保持する', () => {
  const role = '検品' + '🦅"'.repeat(14)
  const brief = '販売計画' + '"🦅'.repeat(48)
  const data = snapshot({
    ...job(session.target, brief),
    steps: Array(8).fill({ ...step, role }),
    results: [result],
  })
  data.state.active = { ...session, role, action: 'run', agent: '非公開の担当' }
  const [current, related] = statusFrames(data, '販売計画')
  assert.match(current.職務, /^検品/)
  assert.match(related.依頼, /^販売計画/)
  assert.equal(related.設計職務順.length, 8)
  assert.equal(related.最終完了, result.at)
})

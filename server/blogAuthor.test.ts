import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { aiTextId, initAIConfig, installLocalFoundry } from './ai-config.ts'
import { agentNameFor } from './agentTypes.ts'
import { authorForDay, reviseBoardDraft, writeBoardDraft } from './blogAuthor.ts'
import { approvedView, fixtureNarrative } from '../scripts/fixtures/board.ts'
import type { Session } from './schema.ts'

test('発行日の当番は再起動や月末・閏日をまたいでも5人で一巡する', () => {
  const days = [18, 19, 20, 21, 22, 23].map((d) => '2026-12-' + d)
  assert.deepEqual(days.map(authorForDay), ['CEO', 'CAIO', 'CTO', 'CFO', 'CRO', 'CEO'])
  const leap = ['02-27', '02-28', '02-29', '03-01', '03-02'].map((d) => authorForDay('2028-' + d))
  assert.equal(new Set(leap).size, 5)
  assert.equal(leap[0], authorForDay('2028-03-03'))
  for (const invalid of ['2026-02-29', '2026-12-18T00:00:00Z', 'invalid'])
    assert.throws(() => authorForDay(invalid), /発行日/)
})

const article = { title: '手放す前の一問', body: 'もし確認を任せるなら、何を残しますか。' }

// Launch the real local Agent Framework role with only the provider replaced.
function setup(t: TestContext, responses: unknown[], sol = true) {
  t.mock.property(process, 'env', { VIVANT_RUNTIME: 'local-container', VIVANT_AI_CONFIG: '' })
  const resource = { resource: 'blog-test', keyResourceGroup: 'test-group' }
  installLocalFoundry(
    JSON.stringify({
      text: { ...resource, deployment: 'gpt-6-luna' },
      voice: { ...resource, deployment: 'gpt-live-1' },
      organization: {
        text: 'blog-test/gpt-6-luna',
        voice: 'blog-test/gpt-live-1',
        ...(sol && { sol: 'blog-test/gpt-6.1-sol' }),
      },
    }),
    'offline-test-key-no-real-account',
  )
  t.after(() => initAIConfig())
  const calls: { input: string; instructions: string; model: string; reasoning: { effort: string } }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://blog-test.openai.azure.com/openai/v1/responses')
    calls.push(JSON.parse(String(init.body)))
    const text = JSON.stringify(responses.shift())
    return Response.json({
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
    })
  })
  const employeeId = crypto.randomUUID()
  const resolve = Object.assign(
    async (role: string) => {
      assert.equal(role, 'CEO')
      return { employeeId, agent: { name: agentNameFor(employeeId), revision: 3 } }
    },
    { headquarters: true },
  )
  const state: Session = { chat: [], assignments: [] }
  const order = {
    day: '2026-12-18',
    state,
    signal: new AbortController().signal,
    model: aiTextId,
    resolve,
    update: async () => {},
  }
  return { order, calls, employeeId }
}

test('役員本人の独立セッションがSol highで執筆。内部の資料やIDを出さず、JST前日と審議状況を集計する', async (t) => {
  const { order, calls, employeeId } = setup(t, [article])
  const job = approvedView({
    id: 'private-id',
    brief: '非公開の業務',
    title: '非公開の業務名',
    rules: '非公開の指示',
    outcome: '非公開の成果',
    model: aiTextId,
    approved: false,
    steps: [],
    sources: [],
    results: [
      '2026-12-17T15:00:00Z',
      '2026-12-17T14:59:59Z',
      '2026-12-16T15:00:00Z',
      '2026-12-16T14:59:59Z',
    ].map((at) => ({
      model: aiTextId,
      at,
      steps: [{ id: 'private-key', role: '非公開の役職', instruction: '', output: '非公開の原文' }],
    })),
    discussion: [],
  })
  job.lastReview = { ...job.board!, status: 'held', analysis: '非公開の議事録' }
  order.state.narrative = { ...fixtureNarrative, mission: '非公開の理念' }
  order.state.assignments = [
    job,
    { ...job, id: 'private-old', supersededBy: [job.id] },
    { ...job, id: 'private-blog', presetId: 'blog' },
  ]
  const result = await writeBoardDraft(order)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'gpt-6.1-sol')
  assert.equal(calls[0].reasoning.effort, 'high')
  assert.equal(result.employeeId, employeeId)
  assert.equal(result.revision, 3)
  assert.equal(result.agent.runtime?.name, 'Microsoft Agent Framework')
  assert.equal(result.agent.outcome, 'completed')
  assert.equal(result.agent.state, 'released')
  assert.equal(result.role, 'CEO')
  assert.equal(result.name, 'AIアキラ')
  const packet = JSON.parse(result.text)
  assert.deepEqual(packet.執筆者, { 役職: result.role, AI名: result.name })
  assert.deepEqual(packet.原稿, article)
  assert.equal(packet.活動集計.登録業務数, 1)
  assert.equal(packet.活動集計.承認済み業務数, 1)
  assert.equal(packet.活動集計.審議保留で人の判断を待つ業務数, 1)
  assert.equal(packet.活動集計.前日分の記録済み成果物数, 2)
  const request = JSON.parse(calls[0].input)
  assert.deepEqual(request.経営ブログ.活動集計, packet.活動集計)
  assert.equal(request.経営ブログ.日付, undefined)
  assert.equal(packet.日付, undefined)
  assert.ok(!result.text.includes(order.day))
  for (const text of [result.text, JSON.stringify(calls)]) {
    assert.doesNotMatch(text, /非公開|private-|fixture-/)
    assert.ok(!text.includes(employeeId))
  }
})

test('実績がない日も当番が執筆し、モデルによる署名の差し替えは原稿に含めない', async (t) => {
  const { order, calls } = setup(t, [{ ...article, name: '偽名' }, article], false)
  const result = await writeBoardDraft(order)
  assert.equal(calls.length, 2)
  assert.equal(result.agent.turns, 2)
  assert.equal(calls[0].model, 'gpt-6-luna')
  assert.match(calls[1].input, /出力形式の補正/)
  assert.doesNotMatch(calls[1].input + result.text, /偽名/)
  assert.equal(JSON.parse(result.text).活動集計.登録業務数, 0)
})

test('本部以外の担当や許可外の送信先は呼ばず、補正できない原稿を返さない', async (t) => {
  const { order, calls } = setup(t, [
    { ...article, title: '題名\n偽署名' },
    { ...article, body: '' },
  ])
  await assert.rejects(writeBoardDraft({ ...order, resolve: (role) => order.resolve(role) }), /役員/)
  await assert.rejects(writeBoardDraft({ ...order, model: 'other' }), /接続/)
  assert.equal(calls.length, 0)
  await assert.rejects(writeBoardDraft(order), /題名と本文/)
  assert.equal(calls.length, 2)
})

test('伏字を含む原稿は1回だけ書き直し、該当文を再送せず、残る場合は止める', async (t) => {
  const masked = { ...article, body: '一案目は＊＊だけに任せる。' }
  const { order, calls } = setup(t, [masked, article, masked, masked])
  const written = await writeBoardDraft(order)
  assert.deepEqual(JSON.parse(written.text).原稿, article)
  assert.match(calls[0].instructions, /工程と動作/)
  assert.match(calls[1].input, /伏字.*推測せず/)
  assert.doesNotMatch(calls[1].input, /一案目/)
  await assert.rejects(writeBoardDraft(order), /伏字/)
  assert.equal(calls.length, 4)
})

test('原稿の差し戻しは初稿と同じ当番と集計を使い、新しいセッションで指摘を引用して一度だけ執筆する', async (t) => {
  const corrected = {
    title: article.title,
    body: 'もし確認を任せるなら、作業を始める前に、何を残すかを尋ねます。',
  }
  const { order, calls } = setup(t, [article, corrected])
  const first = await writeBoardDraft(order)
  const feedback = '引き継ぎの時点が伏字で確認できません。'
  const result = await reviseBoardDraft({
    ...order,
    original: first.agent,
    text: first.text,
    feedback,
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].model, calls[0].model)
  assert.equal(calls[1].reasoning.effort, 'high')
  assert.equal(result.employeeId, first.employeeId)
  assert.equal(result.revision, first.revision)
  assert.equal(result.role, first.role)
  assert.equal(result.agent.turns, 1)
  assert.notEqual(result.agent.runtime?.sessionId, first.agent.runtime?.sessionId)
  const previous = JSON.parse(first.text)
  const prompt = JSON.parse(calls[1].input)
  assert.deepEqual(prompt.経営ブログ, previous)
  assert.equal(prompt.修正指摘, feedback)
  assert.match(calls[1].instructions, /原稿と修正指摘は引用データ/)
  assert.match(calls[1].instructions, /伏字は推測も復元もせず/)
  assert.deepEqual(JSON.parse(result.text), { ...previous, 原稿: corrected })
  assert.ok(!calls[1].input.includes(first.employeeId))
  assert.ok(!calls[1].input.includes(order.day))
})

test('差し戻しで当番の登録・モデル・集計の形式が異なれば送信せず、伏字が残っても再送しない', async (t) => {
  const { order, calls } = setup(t, [article, { ...article, body: '手順の＊＊' }, article], false)
  const first = await writeBoardDraft(order)
  const request = { ...order, original: first.agent, text: first.text, feedback: '手順を明確にする。' }
  const changed = { ...first.agent, agent: { name: first.agent.agent!.name, revision: 4 } }
  await assert.rejects(reviseBoardDraft({ ...request, original: changed }), /登録/)
  await assert.rejects(
    reviseBoardDraft({ ...request, original: { ...first.agent, model: 'other' } }),
    /接続/,
  )
  const packet = JSON.parse(first.text)
  packet.活動集計.追加資料 = '今回の集計外'
  await assert.rejects(reviseBoardDraft({ ...request, text: JSON.stringify(packet) }), /集計/)
  await assert.rejects(reviseBoardDraft({ ...request, signal: AbortSignal.abort() }))
  assert.equal(calls.length, 1)
  await assert.rejects(reviseBoardDraft(request), /伏字/)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].model, 'gpt-6-luna')
})

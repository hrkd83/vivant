import assert from 'node:assert/strict'
import test from 'node:test'
import { agentTurn } from './agentModel.ts'
import { aiTextId } from './ai-config.ts'
import { ModelError } from './model.ts'
import { advisoryFixture } from './advisoryFixture.ts'
import { reportText } from './advisoryReport.ts'
import { blogEdits, hasRedaction, publicationReview, RedactedPublication } from './publicationReview.ts'

const original = 'もし確認を省くなら、次の工程で手直しが増えます。\n\n私は確認を残します。'
const source = JSON.stringify({ 原稿: { title: '確認', body: original } })
const article = '確認\n' + original

test('生成した記事と提案に限って伏字を拒否し、資料側の伏字や通常の記号と区別する', () => {
  for (const word of ['**取る側', '単価点***', '＊＊値', '[非表示]', '[REDACTED]', '<masked>', '██']) {
    assert.ok(hasRedaction(word))
    for (const id of ['blog', 'advisory'] as const) {
      assert.throws(() => publicationReview(id, source, '題名\n' + word), RedactedPublication)
    }
    assert.deepEqual(publicationReview('daily', source, word), {})
  }
  for (const word of ['3 * 2', '※補足', '注*', '**強調**', '名称は非表示です。'])
    assert.ok(!hasRedaction(word))
  assert.deepEqual(publicationReview('advisory', '業務1は[非表示]', '業務1の工程2を調べる。'), {
    送信前の照合: { 生成本文の代表的な伏字記号: '検出なし' },
  })
  const plain = reportText(advisoryFixture())
  const review = publicationReview('advisory', '業務1は[非表示]', plain).送信前の照合
  assert.equal(review?.生成本文の代表的な伏字記号, '検出なし')
  assert.ok(review && '役割の定義' in review && review.役割の定義)
  assert.equal(review.納品形式の照合?.形式, '平文')
  const masked = JSON.parse(JSON.stringify(review).replaceAll('人', '＊'))
  assert.equal(masked.対外発信時の最終承認.AI代行可, false)
  assert.equal(review.対外発信時の最終承認?.人間の決裁が必須, true)
  assert.equal(Object.hasOwn(masked.対外発信時の最終承認, '役割'), false)
  assert.match(masked.役割の定義.R3, /決裁権限と最終承認の有無を確認/)
  assert.deepEqual(
    review.納品形式の照合?.本文の行頭に各一回ある見出し,
    plain.match(/^【[^】]+】/gmu),
  )
  const broken = publicationReview('advisory', source, plain.replace('【題名】', '題名')).送信前の照合
  assert.ok(broken && !('納品形式の照合' in broken))
})

test('原稿と送信前の本文は段落の位置だけで照合し、送信時に伏せられた内容を補わない', () => {
  const same = publicationReview('blog', source, article.replaceAll('\n', '\r\n'))
  const masked = JSON.parse(JSON.stringify({ source, article, ...same }).replaceAll('次の工程', '＊＊'))
  assert.deepEqual(masked.送信前の照合.原稿との比較.同じ位置で一致しない段落, [])
  assert.doesNotMatch(JSON.stringify(masked), /次の工程/)
  const missing = publicationReview('blog', source, article.replace('次の工程で', ''))
  assert.deepEqual(missing.送信前の照合?.原稿との比較, {
    題名一致: true,
    原稿の段落数: 2,
    編集後の段落数: 2,
    同じ位置で一致しない段落: [1],
  })
  assert.doesNotMatch(JSON.stringify(missing), /確認を省く|手直し/)
})

test('記事と提案の伏字は検証前に差し戻し、再発時は停止する。修正後の案だけを自己検査に渡す', async () => {
  const signal = new AbortController().signal
  const input = {
    task: { 今回の入力: source },
    turn: 1,
    remaining: 3,
    tools: [],
    observations: [],
    memory: [],
  }
  const report = advisoryFixture()
  const bad = '手順\n転記禁止＊＊'
  for (const kind of ['blog', 'advisory'] as const) {
    const invalid =
      kind === 'blog'
        ? { title: '', changes: [{ number: 2, text: bad }] }
        : { ...report, 準備手順: { ...report.準備手順, R1: '転記禁止＊＊' } }
    const mock = async () => JSON.stringify({ action: 'propose', value: invalid })
    const result = await agentTurn(aiTextId, input, signal, mock, undefined, kind)
    assert.equal(result.action, 'revise')
    assert.match(result.issue, /伏字/)
    assert.doesNotMatch(result.issue, /転記禁止/)
    const retry = { ...input, turn: 2, remaining: 2, observations: [result.issue] }
    await assert.rejects(agentTurn(aiTextId, retry, signal, mock, undefined, kind), RedactedPublication)
    const valid = kind === 'blog' ? { title: '', changes: [] } : report
    const revised = await agentTurn(
      aiTextId,
      retry,
      signal,
      async (_system, payload) => {
        assert.doesNotMatch(payload, /転記禁止/)
        return JSON.stringify({ action: 'propose', value: valid })
      },
      undefined,
      kind,
    )
    assert.equal(revised.action, 'propose')
    if (kind === 'blog') assert.equal(revised.value, article.replace('確認\n', '確認\n\n'))
    else assert.equal(revised.value, reportText(report))
    const review = { ...retry, turn: 3, remaining: 1, draft: revised.value }
    const accepted = await agentTurn(
      aiTextId,
      review,
      signal,
      async (_system, payload) => {
        assert.match(_system, /表示上の伏字/)
        const sent = JSON.parse(payload)
        if (kind === 'advisory') assert.deepEqual(sent.draft, report)
        assert.deepEqual(sent.送信前の照合, publicationReview(kind, source, revised.value).送信前の照合)
        return JSON.stringify({ action: 'accept', value: null })
      },
      undefined,
      kind,
    )
    assert.equal(accepted.action, 'accept')
    await assert.rejects(
      agentTurn(
        aiTextId,
        review,
        signal,
        async () => JSON.stringify({ action: 'finish', value: invalid }),
        undefined,
        kind,
      ),
      RedactedPublication,
    )
  }
})

test('役割を重ねた作業文は審査に送る前に、作業内容だけを書くよう差し戻す', async () => {
  const report = advisoryFixture()
  report.準備手順.R1 = '接続側は取得可能な項目を調べる。'
  report.検証と撤回.R4 = '権限管理側は権限を解除する。'
  const result = await agentTurn(
    aiTextId,
    { task: { 今回の入力: source }, turn: 1, remaining: 2, tools: [], observations: [], memory: [] },
    new AbortController().signal,
    async () => JSON.stringify({ action: 'propose', value: report }),
    undefined,
    'advisory',
  )
  assert.equal(result.action, 'revise')
  assert.match(result.issue, /主語を付けず/)
  assert.match(result.issue, /準備手順\.R1、検証と撤回\.R4/)
  assert.doesNotMatch(result.issue, /接続側|権限を解除/)
})

test('提案を一度差し戻した後は検索できても追加の修正要求を提示せず、不正な再修正を止める', async (t) => {
  const report = advisoryFixture()
  const input = {
    task: { 今回の入力: source },
    turn: 3,
    remaining: 1,
    revised: true,
    observations: ['主語を付けずに記載'],
    tools: ['search' as const],
    memory: [],
    draft: reportText(report),
  }
  let choices: string[] = []
  const review = (value: unknown) =>
    agentTurn(
      aiTextId,
      input,
      t.signal,
      async (_system, _payload, schema) => {
        const props = schema.properties as { action: { enum: string[] } }
        choices = props.action.enum
        return JSON.stringify(value)
      },
      undefined,
      'advisory',
    )
  assert.deepEqual(await review({ action: 'accept', value: null }), { action: 'accept' })
  assert.deepEqual(choices, ['accept', 'finish', 'search'])
  report.準備手順.R1 = '接続側は取得可能な項目を調べる。'
  await assert.rejects(review({ action: 'finish', value: report }), (error) => {
    assert.ok(error instanceof ModelError)
    assert.match(error.issue, /主語が重複/)
    assert.doesNotMatch(error.issue, /取得可能/)
    return true
  })
})

test('接続提案では保存用の平文をモデルが直接返しても生成案や修正案に採用しない', async () => {
  const plain = reportText(advisoryFixture())
  for (const action of ['propose', 'finish']) {
    const input = {
      task: { 今回の入力: source },
      turn: action === 'propose' ? 1 : 2,
      remaining: 2,
      tools: [],
      observations: [],
      memory: [],
      ...(action === 'finish' && { draft: plain }),
    }
    const result = await agentTurn(
      aiTextId,
      input,
      new AbortController().signal,
      async () => JSON.stringify({ action, value: plain }),
      undefined,
      'advisory',
    )
    assert.equal(result.action, 'revise')
  }
})

test('仮定を含む段落を変更・欠落させず、読める段落だけを原稿に反映する', () => {
  const draft = JSON.stringify({
    原稿: { title: '問い', body: '一案です。\n\n私なら、まず次の工程で尋ねます。\n\n試しますか。' },
  })
  const edits = blogEdits(draft)
  assert.deepEqual(edits.editable, [1, 3])
  const { changes } = edits.schema.properties
  assert.equal(changes.maxItems, 2)
  assert.deepEqual(changes.items.properties.number.enum, [1, 3])
  const change = { number: 1, text: '別の案も考えます。' }
  assert.equal(
    edits.apply({ title: '', changes: [change] }),
    '問い\n\n別の案も考えます。\n\n私なら、まず次の工程で尋ねます。\n\n試しますか。',
  )
  for (const changes of [
    [{ number: 2, text: '私はまず尋ねます。' }],
    [change, change],
    [{ number: 0, text: '範囲外' }],
    [{ number: 1, text: '空欄\n\n追加' }],
    [{ number: 3, text: '' }],
  ])
    assert.throws(() => edits.apply({ title: '', changes }))
  assert.throws(() => blogEdits(draft.replace('私なら', '＊＊なら')), RedactedPublication)
})

test('保護段落の編集は対象を示して差し戻し、修正枠がなければ本文を含まない理由で止める', async (t) => {
  const edit = (remaining: number) =>
    agentTurn(
      aiTextId,
      {
        task: { 今回の入力: source },
        turn: 2,
        remaining,
        tools: [],
        observations: [],
        memory: [],
        draft: article,
      },
      t.signal,
      async () =>
        JSON.stringify({
          action: 'finish',
          value: { title: '', changes: [{ number: 1, text: '公開不可の案' }] },
        }),
      undefined,
      'blog',
    )
  const result = await edit(1)
  assert.equal(result.action, 'revise')
  assert.match(result.issue, /変更できる段落番号/)
  assert.doesNotMatch(result.issue, /公開不可の案/)
  await assert.rejects(edit(0), (error) => {
    assert.ok(error instanceof ModelError)
    assert.match(error.issue, /変更対象の段落/)
    assert.doesNotMatch(error.issue, /公開不可の案/)
    return true
  })
})

test('編集対象がない原稿は変更ゼロだけを許可し、保護された段落を残す', () => {
  const edits = blogEdits(JSON.stringify({ 原稿: { title: '問い', body: 'もし手直しが増えたら。' } }))
  const { changes } = edits.schema.properties
  assert.equal(changes.maxItems, 0)
  assert.equal(changes.items.properties.number.enum, undefined)
  assert.equal(edits.apply({ title: '', changes: [] }), '問い\n\nもし手直しが増えたら。')
  assert.throws(() => edits.apply({ title: '', changes: [{ number: 1, text: '置き換え' }] }))
})

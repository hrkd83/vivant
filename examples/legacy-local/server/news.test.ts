import assert from 'node:assert/strict'
import test from 'node:test'
import { changeArticle, createArticles, type Article } from './news.ts'

function approve(article: Article) {
  return changeArticle(article, 'approve', { revision: article.revision })
}

test('3件の初稿のうちNECのみ要修正。原典の指標に訂正した版を一度だけ承認できる', () => {
  const articles = createArticles()
  assert.deepEqual(
    articles.map((article) => article.id),
    ['nec', 'google', 'techtouch'],
  )
  const [nec, google, techtouch] = articles
  assert.ok(approve(google).approved)
  assert.ok(approve(techtouch).approved)
  assert.match(nec.title, /売上4\.1倍/)
  assert.match(nec.evidence, /注2/)
  assert.throws(() => approve(nec), /要修正/)
  const fixed = changeArticle(Object.freeze(nec), 'fix', nec)
  assert.equal(fixed.issue, null)
  assert.equal(fixed.revision, nec.revision + 1)
  assert.doesNotMatch(fixed.title + fixed.body, /売上/)
  assert.match(fixed.body, /新規案件の起票額の伸び率.*11社.*＋87％.*＋21％/)
  assert.throws(() => changeArticle(fixed, 'fix', fixed), /必要な箇所/)
  const approved = approve(fixed)
  assert.equal(approved.revision, fixed.revision + 1)
  assert.ok(approved.approved)
  assert.throws(() => approve(approved), /承認済み/)
  assert.deepEqual(createArticles(), articles)
})

test('編集時に見出しと本文を検査し、再入力した誤記だけを修正する', () => {
  const [nec] = createArticles()
  const draft = { revision: nec.revision, title: '  人に残る役割  ', body: '配属は人が承認します。' }
  for (const invalid of [{ title: '　' }, { body: '\n' }, { body: undefined }, { title: undefined }]) {
    assert.throws(() => changeArticle(nec, 'edit', { ...draft, ...invalid }), /見出しと本文/)
  }
  const edited = changeArticle(nec, 'edit', draft)
  assert.equal(edited.title, '人に残る役割')
  const approved = approve(edited)
  for (const edit of [{ title: '売り上げは約４．１倍' }, { body: draft.body + '\n売上が 4.1 倍に。' }]) {
    const wrong = changeArticle(approved, 'edit', { ...draft, ...edit, revision: approved.revision })
    assert.equal(wrong.approved, false)
    assert.throws(() => approve(wrong), /要修正/)
    const fixed = changeArticle(wrong, 'fix', wrong)
    assert.doesNotMatch(fixed.title + fixed.body, /売り?上/)
    assert.ok(fixed.body.startsWith(draft.body))
    if (edit.body) assert.equal(fixed.title, edited.title)
    assert.ok(approve(fixed).approved)
  }
})

test('原典更新で承認が失効する。編集後も再照合が必須で、編集内容は残る', () => {
  for (const article of createArticles()) {
    const ready = article.issue ? changeArticle(article, 'fix', article) : article
    const approved = approve(ready)
    const changed = changeArticle(approved, 'sourceChanged', approved)
    assert.equal(changed.sourceVersion, approved.sourceVersion + 1)
    assert.equal(changed.revision, approved.revision + 1)
    assert.equal(changed.approved, false)
    assert.throws(() => approve(changed), /再照合/)
    const edited = changeArticle(changed, 'edit', {
      ...changed,
      title: '編集した見出し',
      body: '一文目。\n二文目。',
    })
    assert.throws(() => approve(edited), /再照合/)
    const checked = changeArticle(edited, 'fix', edited)
    assert.deepEqual(checked, { ...edited, issue: null, revision: edited.revision + 1 })
    assert.ok(approve(checked).approved)
  }
})

test('原典更新と誤記が重なっても誤記を見逃さず、全操作で古い版を拒否する', () => {
  const [nec] = createArticles()
  const changed = changeArticle(nec, 'sourceChanged', nec)
  const checked = changeArticle(changed, 'fix', changed)
  assert.doesNotMatch(checked.title + checked.body, /売上/)
  for (const action of ['edit', 'fix', 'sourceChanged', 'approve'] as const) {
    assert.throws(() => changeArticle(checked, action, nec), /最新版/)
  }
})

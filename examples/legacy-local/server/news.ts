export type Article = {
  id: string
  source: string
  date: string
  url: string
  title: string
  body: string
  reason: string
  evidence: string
  issue: string | null
  revision: number
  approved: boolean
  reviewer: string
  sourceVersion: number
}

const metricIssue =
  '要修正。「売上4.1倍」という記述を裏付ける数字がありません。NECの発表の注2を確認してください。'
const sourceIssue = '原典が更新されました。承認前に新しい版と原稿を再照合してください。'
const correctedTitle = 'NECのAI社員が約200体に。配属と緊急停止を決めるのは誰？'
const correctedMetric =
  '新規案件の起票額の伸び率は、営業支援を使った11社で＋87％、使わなかった顧客群で＋21％でした。'

// docs/morning-brief.html に収録した発表と検査例。外部サイトの取得や投稿は行わない。
export function createArticles(): Article[] {
  const initial = { revision: 1, sourceVersion: 1, approved: false, issue: null }
  return [
    {
      ...initial,
      id: 'nec',
      source: 'NEC',
      date: '12/14',
      url: 'https://jpn.nec.com/press/202612/20261214_01.html',
      title: 'AI社員の導入で売上4.1倍？',
      body: '8月に17体で始まったNECのAI組織は、約200体に拡大しました。配属の承認や緊急停止は人が担当します。\nAIを営業支援に使った11社で売上が4.1倍になりました。',
      reason: 'AI社員が増えたとき、人が担う判断を具体的に伝えます。',
      evidence:
        'NECの発表・注2（11月30日時点）。新規案件の起票額の伸び率は、ノートを作成した11社で＋87％、未作成群で＋21％。両者の比が約4.1倍です。',
      issue: metricIssue,
      reviewer: '4.1倍は二つのグループの伸び率を比べた値です。売上の変化やAI単独の効果までは分かりません。',
    },
    {
      ...initial,
      id: 'google',
      source: 'Google',
      date: '12/15',
      url: 'https://blog.google/intl/ja-jp/company-news/technology/gemini-live-task/',
      title: '「じゃあ、あとはお願い」で電話を切ったら、何が届く？',
      body: '移動中に相談して、スマホを閉じる。デスクに着くころ、頼んでおいた作業の完了通知が届く。そんな使い方がGemini Liveで始まります。\nGoogleは、話しながら複数の用事を頼める機能を発表しました。通話後も作業を続けられます。AndroidとiOSに順次提供中です。',
      reason: '会話の中で頼んだ作業が、通話後にどう進むかを紹介します。',
      evidence:
        'Googleの日本語版ブログによると、Gemini Liveは通話後も作業を継続できます。対象はAndroidとiOSのアプリです。',
      reviewer: '発表の対象はスマホ向けアプリです。開発用APIでも同じ動作ができるかは確認できません。',
    },
    {
      ...initial,
      id: 'techtouch',
      source: 'テックタッチ',
      date: '12/11',
      url: 'https://techtouch.jp/news/20261209_techtouchuiagent/',
      title: '経費申請、最後のコピペをAIに任せられたら？',
      body: '領収書の数字を読み取った後に残る、画面への転記とファイルの添付。テックタッチが発表したUI Agentは、ブラウザの業務画面でその作業を引き受けます。最後の確定は人が担当します。\n業務別のAIは提供中です。自社で作ったAIとの連携はβ版で、先行検証の段階です。',
      reason: '身近な経費申請を例に、画面操作をどこまで任せられるかを示します。',
      evidence:
        'テックタッチの発表では、UI Agentがブラウザ上の入力やファイル添付を支援します。業務別AIは提供中で、自社AIとの連携はβ版です。',
      reviewer: '経費申請は利用場面の一例です。業務別AIと自社AI連携では提供段階が異なります。',
    },
  ]
}

// デモの誤記のみを検査する。全角の数字や「売り上げ」などの表記ゆれも対象。
function salesClaim(text: string): boolean {
  const normalized = text.normalize('NFKC').replace(/\s/g, '')
  return /(?:売り?上げ?|受注)額?[^。！？!?]{0,16}4\.1倍|4\.1倍の(?:売り?上げ?|受注)/.test(normalized)
}

export function changeArticle(
  article: Article,
  action: 'fix' | 'edit' | 'approve' | 'sourceChanged',
  input: { revision: number; title?: string; body?: string },
): Article {
  if (input?.revision !== article.revision) {
    throw new Error('原稿の版が変わりました。最新版を確認してください。')
  }
  const next = { ...article, revision: article.revision + 1, approved: false }
  switch (action) {
    case 'sourceChanged':
      return { ...next, sourceVersion: article.sourceVersion + 1, issue: sourceIssue }
    case 'edit': {
      if (
        typeof input.title !== 'string' ||
        typeof input.body !== 'string' ||
        !input.title.trim() ||
        !input.body.trim()
      ) {
        throw new Error('見出しと本文を両方入力してください。')
      }
      const title = input.title.trim()
      const body = input.body.trim()
      const wrongMetric = article.id === 'nec' && (salesClaim(title) || salesClaim(body))
      // 編集だけでは原典更新後の再照合を完了できない。
      const issue = article.issue === sourceIssue ? sourceIssue : wrongMetric ? metricIssue : null
      return { ...next, title, body, issue }
    }
    case 'fix': {
      if (!article.issue) throw new Error('修正や再照合が必要な箇所はありません。')
      if (article.id === 'nec') {
        if (salesClaim(article.title)) next.title = correctedTitle
        next.body = article.body.replace(/[^。！？!?\s][^。！？!?]*[。！？!?]?/g, (sentence) =>
          salesClaim(sentence) ? correctedMetric : sentence,
        )
      }
      return { ...next, issue: null }
    }
    case 'approve':
      if (article.approved) throw new Error('この原稿は承認済みです。')
      if (article.issue) throw new Error('原稿を承認できません。' + article.issue)
      return { ...next, approved: true }
    default:
      throw new Error('指定された原稿の操作はできません。')
  }
}

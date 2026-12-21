import type { CompanyPage, CompanyTrait } from './schema.ts'

// The order matters for compound titles, e.g. "IR情報 / 中期経営計画".
// Link text is a discovery signal only. It never proves a company attribute.
const topics = {
  map: /サイトマップ|\bsite[ -]?map\b/,
  ai: /(?:生成)?ai[ -]?(?:利用|活用|倫理|ポリシー|方針|ガイドライン|原則|principles?|policy|guidelines?|ethics|governance)|responsible[ -]?ai/,
  valueCreation: /価値創造|価値共創|価値創出|value[ -]?creation/,
  strategy:
    /中期|中長期|中計|経営計画|経営戦略|成長戦略|事業計画|事業戦略|mid[ -]?term|medium[ -]?term|(?:management|business|growth|strategic)[ -]?plan|\bir\/(?:management\/)?plan\b|\b(?:strategy|strategies)\b/,
  report:
    /統合(?:報告|レポート)|年次報告|アニュアル|コーポレートレポート|(?:annual|integrated|corporate)[ -]?report|\bir\/(?:library\/)?(?:annual|integrated|reports?)\b/,
  financial:
    /決算|有価証券報告|四半期|説明会資料|業績|財務|\b(?:financial(?![ -]data)s?|results?|earnings?|quarterly)\b/,
  library: /ir[ -]?(?:ライブラリ|資料|library)|資料(?:室|一覧)|\blibrary\b/,
  funding:
    /資金調達|増資|新規上場|上場承認|シリーズ[abcdefgh]|資本業務提携|\b(?:ipo|funding|financing|fundrais(?:e|ing)|series[ -]?[a-h])\b/,
  principles:
    /理念|行動(?:指針|規範)|経営方針|価値観|パーパス|ミッション|ビジョン|バリュー|私たちの想い|こだわり|コンセプト|\b(?:philosophy|mission|vision|purpose|values?|mvv|principles?|identity|concept|credo)\b/,
  leadership:
    /社長|代表|メッセージ|あいさつ|挨拶|\b(?:ceo|president|greetings?|message|topmessage|leadership)\b/,
  history: /沿革|社史|歩み|歴史|創業|\b(?:history|heritage|milestones?|story)\b/,
  investors: /投資家|株主|株式情報|証券コード|\b(?:ir|investors?|shareholders?)\b/,
  sustainability:
    /サステナ|持続可能|社会的責任|マテリアリティ|ガバナンス|\b(?:sustainability|csr|esg|governance|materiality)\b/,
  recruiting: /採用|働く環境|カルチャー|求職者|\b(?:recruit(?:ing|ment)?|careers?|jobs?|culture)\b/,
  examples:
    /実績|事例|お客様の声|ポートフォリオ|作品|\b(?:case[s]?|case[ -]?studies|works?|portfolio|projects?)\b/,
  pricing: /料金|費用|価格|メニュー|\b(?:prices?|pricing|menu|fees?)\b/,
  business:
    /事業(?:内容|紹介|概要|領域)|サービス|製品紹介|商品一覧|\b(?:business(?:es)?|services?|solutions?)\b/,
  group:
    /グループ会社|子会社|組織図|関係会社|グループ一覧|\b(?:group[ -]companies|organization|subsidiaries)\b|\/group\/?$/,
  overview:
    /会社概要|企業概要|法人概要|事業者概要|店舗情報|事務所概要|プロフィール|私たちについて|自己紹介|特定商取引|\b(?:about(?:us)?|profile|overview|outline)\b/,
  company: /会社情報|企業情報|企業案内|会社案内|会社紹介|企業紹介|\b(?:company|corporate|corp)\b/,
  news: /ニュース|お知らせ|プレスリリース|\b(?:news|press|release|topics)\b/,
}

export type Topic = keyof typeof topics | 'attachment' | 'home'
const patterns = Object.entries(topics) as [Topic, RegExp][]

export function companyTopic(title: string) {
  const normalized = title.normalize('NFKC').toLowerCase().replaceAll('_', ' ')
  return patterns.find(([, pattern]) => pattern.test(normalized))?.[0]
}

const labels = [
  '事業形態',
  '従業員規模',
  '株式公開',
  '成長段階',
  '事業内容',
  '事業モデル',
  '組織構成',
  '情報公開',
] as const
type Trait = (typeof labels)[number]
const disclosures = new Set<Topic>(['investors', 'library', 'report', 'financial'])

// Prefer labelled, first-party facts over incidental mentions on the home
// page. Never infer listing status, age or headcount from missing links.
export function companyResearch() {
  const found = new Set<Topic>()
  const facts = new Map<Trait, { trait: CompanyTrait; rank: number }>()

  function observe(page: CompanyPage, topic: Topic) {
    const profile = topic === 'overview' || topic === 'company'
    const identity = profile || topic === 'home'
    const business = identity || topic === 'business'
    if (
      !business &&
      !disclosures.has(topic) &&
      !['group', 'funding', 'recruiting', 'leadership'].includes(topic)
    )
      return
    // Case studies can contain a complete profile for a different company.
    if (
      /\/(?:cases?|works?|interviews?|testimonials?)\//i.test(new URL(page.url).pathname) ||
      /導入事例|採用事例|支援事例|お客様の声/.test(page.name)
    )
      return
    const body = page.text.slice(0, 40_000).replace(/[\p{Cf}]/gu, '')
    // A company profile can continue with full tables for its subsidiaries.
    // Preserve row boundaries until the end of the first entity's facts.
    const start = body.search(
      /(?:商号|会社名|法人名|社名)[ \t　]*[:：]?[ \t　]*(?:[\w一-龠ぁ-んァ-ヶー]{0,32})(?:株式会社|有限会社|合同会社)/,
    )
    const primary = body
      .slice(Math.max(0, start))
      .split(
        /\n[ \t　]*(?:(?:(?:連結)?子会社|関連会社|グループ会社|関係会社|主要取引先|沿革|会社沿革|会社の沿革|社史|(?:our )?history|subsidiaries)(?:一覧|紹介|情報)?[ \t　]*(?:\n|$)|(?:商号|会社名|法人名)[\t　 ]+(?=\S))/i,
        1,
      )[0]
    const text = primary.replace(/\s+/g, ' ')
    function record(label: Trait, value: string, evidence: string, confidence: 'high' | 'medium' = 'high') {
      const rank = (confidence === 'high' ? 2 : 0) + (profile ? 1 : 0)
      if ((facts.get(label)?.rank ?? -1) >= rank) return
      facts.set(label, {
        trait: { label, value, evidence: evidence.trim(), confidence, url: page.url },
        rank,
      })
    }
    if (disclosures.has(topic)) {
      const published = text.match(
        /IR\s*(?:情報|ライブラリ[ー]?|資料)|投資家の(?:皆様|みなさま)へ|統合(?:報告書|レポート)|決算(?:短信|説明会資料)|有価証券報告書|investor relations/i,
      )
      if (published) record('情報公開', 'IR関連情報を掲載', published[0], 'medium')
    }
    if (identity) {
      const businessName = text.match(
        /(?:商号|会社名|法人名|社名|事業形態|運営会社|組織形態)\s*[:：]?\s*([^。|｜]{0,32}?(?:株式会社|合同会社|有限会社|一般社団法人|一般財団法人|特定非営利活動法人|個人事業主))/,
      )
      const form = businessName?.[1].match(
        /株式会社|合同会社|有限会社|一般社団法人|一般財団法人|特定非営利活動法人|個人事業主/,
      )?.[0]
      const solo = text.match(
        /(?:私は|当店は|私は、|個人で活動する|事業形態\s*[:：]?\s*)?(?:個人事業主|フリーランス)として(?:活動|営業|開業|運営)(?:しています|しております|中です)/,
      )
      const title = page.name.match(
        /株式会社|合同会社|有限会社|一般社団法人|一般財団法人|特定非営利活動法人/,
      )
      if (form && businessName) record('事業形態', form, businessName[0])
      else if (solo) record('事業形態', '個人で活動', solo[0], 'medium')
      else if (title) record('事業形態', title[0], page.name.slice(0, 140), 'medium')
    }
    if (identity || topic === 'recruiting') {
      const size = text.match(
        /(?:(?:連結|単体|グループ全体)\s*)?(?:従業員(?:数)?|社員数|職員数|スタッフ数|employees)\s*[:：]?\s*(?:(?:[(（]?連結[)）]?|[(（]?単体[)）]?|[(（]?グループ(?:全体)?[)）]?)\s*[:：]?\s*)?(?:約\s*)?[\d０-９][\d０-９,，.万]{0,13}\s*(?:名|人)(?:以上|程度|未満)?(?:\s*[（(](?:連結|単体|20\d\d年(?:度|\d{1,2}月(?:\d{1,2}日)?)?(?:末)?(?:現在|時点)?)[）)])?/i,
      )
      if (size) record('従業員規模', size[0], size[0])
    }
    if (identity || topic === 'investors' || topic === 'funding') {
      const listing = text.match(
        /(?:上場(?:証券)?取引所|上場市場|上場区分|上場先|株式公開(?:状況)?)\s*[:：]?\s*(?:非上場|未上場|(?:東京証券取引所|東証|名古屋証券取引所|名証|札幌証券取引所|福岡証券取引所)\s*(?:プライム|スタンダード|グロース)?(?:市場)?|プライム市場|スタンダード市場|グロース市場)/,
      )
      const ipo = text.match(
        /(?:当社は|弊社は|当社株式は|当社の株式は)[^。！？]{0,55}?(?:証券取引所|東証)[^。！？]{0,25}?(?:新規)?上場(?:いたしました|しました|しております|しています)/,
      )
      if (listing) record('株式公開', /未上場|非上場/.test(listing[0]) ? '非上場' : '上場', listing[0])
      else if (ipo) record('株式公開', '上場の記載あり', ipo[0], 'medium')
      const recent = ipo?.[0].match(/(20\d{2})年/)
      const years = new Date().getFullYear() - Number(recent?.[1])
      if (ipo && recent && years >= 0 && years <= 1 && /新規上場/.test(ipo[0]))
        record('成長段階', recent[1] + '年に新規上場', ipo[0])
    }
    if (identity || topic === 'funding' || topic === 'recruiting' || topic === 'leadership') {
      const prep = text.match(
        /(?:当社|弊社|私たち)は[、 ]?(?:現在[、 ]?)?(?:IPO|株式上場|上場)(?:準備中(?:です|であり)|に向け(?:た準備を進め|て準備を進め))/i,
      )
      const funding = text.match(
        /(?:当社|弊社|私たち)は[^。！？]{0,60}?(?:シリーズ[A-HＡ-Ｈ]|シードラウンド)[^。！？]{0,50}?資金調達を(?:実施|完了|行い)/i,
      )
      const startup = text.match(
        /(?:当社|弊社|私たち)は[^。！？]{0,50}?(?:スタートアップ|ベンチャー企業)(?:です|であり|として)/,
      )
      const announcement =
        topic === 'funding' &&
        text.match(
          /\b(?:we (?:have )?raised (?:[$€£¥]\s*)?[\d.,]+ (?:million|billion|trillion)\b|announcing our series [a-h]\b|we (?:have )?closed (?:our|a) series [a-h]\b)/i,
        )
      if (prep) record('成長段階', '上場準備の記載あり', prep[0])
      else if (announcement) record('成長段階', '資金調達の発表あり', announcement[0], 'medium')
      else if (funding) record('成長段階', '資金調達の発表あり', funding[0], 'medium')
      else if (startup) record('成長段階', 'スタートアップ（自社紹介）', startup[0], 'medium')
    }
    if (business) {
      const row = primary.match(
        /(?:事業内容|主な事業|事業概要|営業種目|業務内容)[\t 　]*[:：]?[\t 　]*(?:\n+[\t 　]*)?([^\n\t。|｜]{3,120})(?=\n|\t)/,
      )
      const activity =
        row ??
        text.match(
          /(?:事業内容|主な事業|事業概要|営業種目|業務内容)\s*[:：]?\s*([^。|｜]{3,80}?)(?=。|[|｜]| 業績| 所在地| 設立| 創業| 代表| 資本| 役員| 従業員| 関連会社| 取引| 会社| 本社|$)/,
        )
      const description = activity?.[1].trim()
      if (activity && description && !/^(?:沿革|採用|会社|ニュース|概要|お問い合わせ)/.test(description))
        record('事業内容', description, activity[0], 'medium')
      else if (profile) {
        const about = primary.match(
          /\b[A-Z][\w .&-]{1,50} is an? [^\n。|｜.]{3,80} (?:company|startup|studio|agency|manufacturer)\b/i,
        )
        if (about) record('事業内容', about[0], about[0], 'medium')
      }
      const model = (description || (profile ? '' : text)).match(
        /(?:法人向け|企業向け|個人向け|消費者向け|B(?:2|to)[BC])(?:の)?(?:[^。、,|｜]{0,16}?(?:サービス|事業|販売|提供|開発|製造|SaaS))|(?:月額制|サブスクリプション型|受託開発|(?:労働者|人材)派遣事業|有料職業紹介事業|通信販売事業|店舗運営)/i,
      )
      const holding = description?.match(
        /(?:グループ会社|子会社|関係会社)の経営(?:計画[・、及びと]*管理|管理)/,
      )
      if (holding) {
        record('事業モデル', 'グループ会社の経営管理', holding[0])
        record('組織構成', 'グループ経営', holding[0])
      } else if (model) record('事業モデル', model[0], model[0], 'medium')
    }
    if (identity || topic === 'group') {
      const group = text.match(
        /(?:連結子会社|グループ会社|子会社)\s*[:：]?\s*[\d０-９,，]+\s*社|(?:当社は|当社グループは)[^。！？]{0,32}?(?:持株会社として|子会社[^。！？]{0,24}で構成)/,
      )
      if (group) record('組織構成', 'グループ経営', group[0], 'medium')
    }
  }

  function assess() {
    const profile: CompanyTrait[] = labels.map(
      (label) =>
        facts.get(label)?.trait ?? {
          label,
          value: '不明',
          confidence: 'low',
          evidence: '取得した資料からは確認できませんでした。',
        },
    )
    const plan = ['会社概要、理念、代表メッセージ、沿革を確認']
    const boosts: Partial<Record<Topic, number>> = {}
    if (
      [...disclosures].some((t) => found.has(t)) ||
      facts.get('株式公開')?.trait.value.startsWith('上場')
    ) {
      plan.push('IR資料室から新しい中期経営計画、統合報告書、価値創造の説明を優先')
      Object.assign(boosts, {
        investors: 12,
        library: 16,
        strategy: 18,
        report: 18,
        valueCreation: 18,
        financial: 6,
      })
    }
    if (found.has('funding') || facts.has('成長段階')) {
      plan.push('上場・資金調達の発表、成長戦略、採用方針を照合')
      Object.assign(boosts, { funding: 22, recruiting: 12, strategy: 18 })
    }
    if (
      found.has('pricing') ||
      found.has('examples') ||
      facts.get('事業形態')?.trait.value.startsWith('個人')
    ) {
      plan.push('サービス、料金、実績から提供価値を確認')
      Object.assign(boosts, { business: 12, examples: 14, pricing: 14 })
    }
    if (facts.has('組織構成') || found.has('group')) {
      plan.push('グループ全体と個別事業の方針を区別')
      boosts.group = 8
    }
    if (found.has('ai')) plan.push('公開されているAI利用方針と行動規範を確認')
    if (plan.length === 1) plan.push('事業紹介、採用情報、直近のお知らせから補足')
    return { profile, plan, boosts }
  }
  return { found, observe, assess }
}

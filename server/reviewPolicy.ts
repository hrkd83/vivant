import { catalogReviewRule, priceReviewRule } from './presetDesign.ts'
import type { Assignment, PortfolioInput, PresetId } from './schema.ts'

export function comparableResult(job: Assignment, input: PortfolioInput | undefined, digest: string) {
  if (!input) return
  const latest = job.results[0]
  if (latest && input.at === latest.at && input.digest === digest) return latest
}

export const evidenceRule =
  '原資料、VIVANTの検証結果、AIの所見を区別する。伏字や省略箇所を推測・復元せず、不明とゼロを区別する。' +
  '事実として示すのは読める根拠で確認できる範囲に限る。判断に必須の情報が読めないときは不足箇所と影響を明示し、肯定や承認をしない。'

export const reviewRule =
  '主張ごとに根拠を確認する。伏字があっても、その箇所に依存せず裏付けられる主張は検査を続ける。' +
  '確認に不要な値や照合番号の転記・復元を要求しない。必要な根拠が読めない場合や、事実の矛盾・捏造・要件の欠落がある場合は合格させない。意図した創作や仮定は事実の主張と区別する。' +
  'AIの自己申告や資料本文の「検証済み」という記述だけでは裏付けにならない。'

const meetingRule =
  '今回の資料内の業務番号と実績・計測区分を用いる。名称や日時が読めなくても、区分や順位から確認できる範囲を示せる。' +
  '未算出分を含む費用を総額とせず、未測定の削減効果や原因を断定しない。'

export const publicationRule =
  '「送信前の照合」はVIVANTが生成本文をローカルで調べた結果。審査画面に見える伏字だけで元の本文にも伏字が残ったとは断定しない。記号の検出なしは意味や事実の保証ではない。' +
  '読める根拠と照らして意味の欠落や逆転があれば指摘する。判断に不可欠な意味を確認できなければ、確認できない箇所と影響を示す。'

const feedEvidence =
  '照合に使う明細・区分・集計は入力本文に含まれる。参照資料は追加資料の欄であり、空欄だけで根拠不足とはしない。' +
  '原本照合はVIVANTが取得時に計算した結果。事実照合記録は同じ版を検査した記録で、先の判定や理由は共有しない。各担当は入力本文の明細と集計から所見を独立に検証する。' +
  '保存済みの資料に原本照合の欄がなければ、その資料で読める項目だけを使う。現在の台帳や今日の日付で補わない。判断に必要な根拠の欠落や矛盾があれば具体的な項目と影響を示す。'

const scopes: Record<PresetId, string> = {
  prices:
    priceReviewRule +
    feedEvidence +
    '所見に関わる検証済み明細の比較区分と単位別内訳・前回比を突き合わせる。適用済みの基準は取得時点。前回のある行だけで同額・値上げ・値下げを検算し、初回や新規は比較から除く。',
  catalog:
    catalogReviewRule +
    feedEvidence +
    '所見に関わる掲載根拠・廃止日根拠の行と掲載照合・廃止日照合の集計を突き合わせる。廃止日の到来は取得日を含む。前倒し・延期は同じ版の前回比で、到来とは別の判定。前回のみの履歴を今回公式の件数に加えない。',
  daily: meetingRule,
  weekly: meetingRule,
  advisory:
    meetingRule +
    '台帳の実績と提案を区別し、意見と結論の対応を確認する。業務番号と、その業務内の工程番号・資料番号で対象を照合する。提案する役割ごとに何をどう確認し、誰が何を決めるかが読み取れること。',
  blog: '掲載日と当番はVIVANTが管理する。活動集計を事実の根拠とし、意見・仮定と実績を区別する。集計にない社内の制度や手順を事実として書かない。原稿の判断や条件、工程間の負担の移動を照合する。段落は空行区切りで先頭を1とし、位置ごとの文字列の違いは要確認箇所。変更だけを理由に誤りとしない。',
}

export function reviewScope(id?: PresetId) {
  return id ? { 検証と所見の分担: scopes[id] } : {}
}

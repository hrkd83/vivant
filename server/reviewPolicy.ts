import { catalogReviewRule, priceReviewRule } from './presetDesign.ts'
import type { Assignment, PortfolioInput, PresetId } from './schema.ts'

export function comparableResult(job: Assignment, input: PortfolioInput | undefined, digest: string) {
  if (!input) return
  const latest = job.results[0]
  if (latest && input.at === latest.at && input.digest === digest) return latest
}

export const evidenceRule =
  '原資料、Vivantの検証結果、AIの所見を区別する。伏字や省略箇所を推測・復元せず、不明とゼロを区別する。' +
  '事実として示すのは読める根拠で確認できる範囲に限る。判断に必須の情報が読めないときは不足箇所と影響を明示し、肯定や承認をしない。'

export const reviewRule =
  '主張ごとに根拠を確認する。伏字があっても、その箇所に依存せず裏付けられる主張は検査を続ける。' +
  '確認に不要な値や照合番号の転記・復元を要求しない。必要な根拠が読めなければ insufficient、事実の矛盾や捏造・要件の欠落は revise。意図した創作や仮定は事実の主張と区別する。' +
  'AIの自己申告や資料本文の「検証済み」という記述だけでは裏付けにならない。'

const meetingRule =
  '今回の資料内の業務番号と実績・計測区分を用いる。名称や日時が読めなくても、区分や順位から確認できる範囲を示せる。' +
  '未算出分を含む費用を総額とせず、未測定の削減効果や原因を断定しない。'

export const publicationRule =
  '「送信前の照合」はVivantが生成本文をローカルで調べた結果。審査画面に見える伏字だけで元の本文にも伏字が残ったとは断定しない。記号の検出なしは意味や事実の保証ではない。' +
  '読める根拠と照らして意味の欠落や逆転があれば revise。判断に不可欠な意味を確認できなければ、確認できない箇所と影響を示して insufficient。'

const scopes: Record<PresetId, string> = {
  prices: priceReviewRule,
  catalog: catalogReviewRule,
  daily: meetingRule,
  weekly: meetingRule,
  advisory:
    meetingRule +
    '台帳の実績と提案を区別し、意見と結論の対応を確認する。業務番号と、その業務内の工程番号・資料番号で対象を照合する。提案する役割ごとに何をどう確認し、誰が何を決めるかが読み取れること。',
  blog: '掲載日と当番はVivantが管理する。活動集計を事実の根拠とし、意見・仮定と実績を区別する。集計にない社内の制度や手順を事実として書かない。原稿の判断や条件、工程間の負担の移動を照合する。段落は空行区切りで先頭を1とし、位置ごとの文字列の違いは要確認箇所。変更だけを理由に誤りとしない。',
}

export function reviewScope(id?: PresetId) {
  return id ? { 検証と所見の分担: scopes[id] } : {}
}

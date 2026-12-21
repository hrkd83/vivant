import { boardNames, type BoardRole } from './headquarters.ts'
import type { Result } from './schema.ts'

// The workflow emits text, never executable HTML. The checked text itself
// becomes the source of both the in-app report and the standalone document.
const headings = [
  '題名',
  '経営要旨',
  '期待効果と負担',
  '人の判断',
  '現状と根拠',
  '接続方式とデータ',
  '権限と管理',
  '準備手順',
  '検証と撤回',
] as const
type Section = (typeof headings)[number]
export const reportSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...headings],
  properties: Object.fromEntries(headings.map((h) => [h, { type: 'string' }])),
}
export const advisoryReferences =
  '名称や職務は補足にとどめ、伏字や途切れた語を復元・転記しない。業務は台帳の番号で区別し、工程番号と資料番号には業務番号を添える。' +
  '同じ番号の工程と資料に対応関係を仮定しない。ツールとの対応は台帳のツール番号で確認し、同じ伏字から一致を推定しない。' +
  '今後の分担は提案として、誰が何を確かめるかを短い文で示す。例「業務側は必要な項目を選ぶ。接続側は取得範囲を調べる。判断する人は続行の可否を決める。」既存の担当や権限を推測しない。'

export const reportInstruction =
  '提案書のvalueは9項目のオブジェクト。見出しはVivantが付けるため各値には平文の本文のみ。題名は1行。要旨は結論から簡潔に。検討の提案と導入の承認を区別する。' +
  advisoryReferences +
  '台帳の計測区分を事実とし、分析・接続案・意見は所見、結論はVivantによる集計と区別する。負担、準備、検証、撤回の各段階で同じ役割には同じ呼び方を使い、対象と確認方法を明記する。' +
  '現状は台帳上の対象範囲と確認できた事実に限定する。未測定をゼロとせず、接続案と役員の意見を既成事実としない。重要な意見と判断理由は本文に要約し、別添や外部資料への参照は書かない。' +
  '見送りなら権限付与や接続は勧めず、人が根拠を集める手順と再評価条件を示す。対象なしのときも確認する担当・項目・比較方法・再検討の条件を具体的に記し、該当しない作業は理由を示す。' +
  '今回の社内審議・試行手順を、対象業務への導入条件と混同しない。将来の検証案は未承認と明示し、原資料が求める検証を優先する。合成データは補助試験用で、導入効果の実証には使わない。' +
  '数値を創作せず、必要な利用許可を人が確認したうえで同一対象・同一品質基準で現行手段と比較する方法、精度・処理時間・費用の指標、合否条件と撤回方法を具体化する。'
export function reportText(input: unknown): string {
  if (typeof input === 'string' && parseSections(input)) return input.trim()
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== headings.length
  )
    throw Error('提案書の項目を確認してください。')
  const output = headings
    .map((h) => {
      const value = (input as Record<Section, unknown>)[h]
      if (typeof value !== 'string' || !value.trim()) throw Error('提案書に空欄があります。')
      return '【' + h + '】' + value.trim()
    })
    .join('\n\n')
  if (!parseSections(output)) throw Error('提案書の形式を確認してください。')
  return output
}
export const advisoryFormat =
  '次の全見出しを順に各1回、行頭にそのまま記し、各項目の本文を付ける。' +
  headings.map((h) => '【' + h + '】').join('、') +
  '。題名は1行。平文のみ。HTML・URL・認証値は書かない。'

export type Opinion = { role: BoardRole; support: boolean; reason: string }
export const advisoryDecision = (candidate: boolean, votes: Opinion[]) =>
  candidate && votes.length === Object.keys(boardNames).length && votes.every((v) => v.support)
    ? '検討を提案'
    : '追加を見送り'

export function parseSections(output: string) {
  if (!output || /[\p{Bidi_Control}\u0000]|https?:\/\/|<\/?[a-z][^>]*>/iu.test(output)) return
  const src = output.trim()
  const markers = Array.from(src.matchAll(/^【([^】\r\n]+)】/gmu))
  if (markers.length !== headings.length || markers[0].index !== 0) return
  const parts = {} as Record<Section, string>
  for (const [i, heading] of headings.entries()) {
    const marker = markers[i]
    const body = src.slice(marker.index! + marker[0].length, markers[i + 1]?.index).trim()
    if (marker[1] !== heading || !body || (i === 0 && /[\r\n]/u.test(body))) return
    parts[heading] = body
  }
  return parts
}

export function advisoryOutput(output: string, material: string) {
  try {
    const record = JSON.parse(material)
    const jobs = record?.台帳?.業務
    const proposal = record?.接続案
    if (
      !Array.isArray(jobs) ||
      jobs.length !== record.台帳.対象件数 ||
      !jobs.every((row, i) => row?.番号 === i + 1) ||
      !record.分析?.trim() ||
      !proposal?.plan?.trim() ||
      typeof proposal.candidate !== 'boolean' ||
      (proposal.candidate ? !jobs.some((row) => row.番号 === proposal.target) : proposal.target !== 0) ||
      !Array.isArray(record?.意見) ||
      record.意見.length !== Object.keys(boardNames).length ||
      !Object.keys(boardNames).every((role) =>
        record.意見.some(
          (v: Opinion) =>
            v.role === role &&
            typeof v.support === 'boolean' &&
            (proposal.candidate || !v.support) &&
            v.reason?.trim(),
        ),
      ) ||
      record.結論 !== advisoryDecision(proposal.candidate, record.意見)
    )
      return
    return parseSections(output)
  } catch {
    return
  }
}

export function reportFrom(result: Result) {
  const meeting = result.advisory
  const parts = parseSections(result.steps.at(-1)?.output ?? '')
  if (
    !meeting ||
    !parts ||
    !result.factCheck?.required ||
    result.quality?.length !== 2 ||
    !result.quality.every((c) => c.status === 'pass')
  )
    return
  return {
    parts,
    votes: meeting.votes,
    decision: advisoryDecision(meeting.candidate, meeting.votes),
    date: new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long', timeZone: 'Asia/Tokyo' }).format(
      new Date(result.at),
    ),
  }
}

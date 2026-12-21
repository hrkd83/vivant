import { checkCopy } from './publicationCopy.ts'
import { boardNames, type BoardRole } from './headquarters.ts'
import type { Result, WorkBranch } from './schema.ts'

// An approved text step may finish the report on an earlier branch.
export function isReportStep(branches: WorkBranch[] | undefined, last: boolean) {
  return branches?.some((branch) => branch.next === 'end') ?? last
}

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
// IDs refer to functions in a proposal, never to people or granted permissions.
const labels = {
  R1: '業務側',
  R2: '接続側',
  R3: '判断する人',
  R4: '権限管理側',
} as const
type RoleId = keyof typeof labels

export const roleDuties: Record<RoleId, string> = {
  R1: '業務の手順、必要な項目、現行の品質と作業量を確認する。',
  R2: '接続の仕様、取得範囲、利用条件と費用を調べ、試験方法を考える。',
  R3: '人が検討・利用・中止の可否を判断する。対外発信があれば最終承認も人が行う。',
  R4: '必要な権限を持つ人が、別途許可された範囲で設定や取り消しを行う。',
}

const assignments: Partial<Record<Section, RoleId[]>> = {
  期待効果と負担: ['R1', 'R2'],
  人の判断: ['R3'],
  接続方式とデータ: ['R1', 'R2'],
  権限と管理: ['R2', 'R3', 'R4'],
  準備手順: ['R1', 'R2', 'R3'],
  検証と撤回: ['R1', 'R2', 'R3', 'R4'],
}

type Fields = Record<Section, string | Record<string, string>>
type Tasks = Partial<Record<Section, { id: RoleId; label: string; text: string }[]>>
const stringField = { type: 'string' }
function requiredGroup(keys: RoleId[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: keys,
    properties: Object.fromEntries(keys.map((key) => [key, stringField])),
  }
}
export const reportSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...headings],
  properties: Object.fromEntries(
    headings.map((h) => {
      const ids = assignments[h]
      return [h, ids ? requiredGroup(ids) : stringField]
    }),
  ),
}
export const roleRule =
  'R1〜R4は今回提案する分担の固定記号。実在の人や部署の特定、権限の保有や行使、接続の承認を表さない。' +
  'R1は業務の確認、R2は仕様の調査、R3は人による可否の判断、R4は別途許可された設定・取り消しの実施を表す。'
export const reportReviewRule =
  roleRule +
  '確認対象はVivantが納品用の平文と照合した9項目。各項目のキーと「役割の定義」を使い、判断と実施の分離、作業の対象、条件や根拠を点検する。表示名や氏名を本文で繰り返す必要はない。' +
  '構造だけで合格とせず、作業が役割と矛盾する場合、内容が曖昧な場合は項目と記号を挙げて指摘する。見送りなら接続や権限操作を実行しないこと、再評価条件と未確認事項を点検する。'
export const advisoryReferences =
  '名称や職務は補足にとどめ、伏字や途切れた語を復元・転記しない。業務は台帳の番号で区別し、工程番号と資料番号には業務番号を添える。' +
  '同じ番号の工程と資料に対応関係を仮定しない。ツールとの対応は台帳のツール番号で確認し、同じ伏字から一致を推定しない。' +
  '今後の分担は提案として、誰が何を確かめるかを短い文で示す。例「業務側は必要な項目を選ぶ。接続側は取得範囲を調べる。判断する人は続行の可否を決める。」既存の担当や権限を推測しない。'

export const reportInstruction =
  '提案書のvalueは9項目のオブジェクト。見出しはVivantが付けるため各値には平文の本文のみ。題名は1行。要旨は結論から簡潔に。検討の提案と導入の承認を区別する。' +
  roleRule +
  '役割別の項目は指定のキーごとに、対象・動作・条件を各1行で記す。見出し、役割記号、役割名、氏名は本文に書かない。Vivantが各行に役割を付ける。例「対象項目の取得可否と保存期間を仕様書で確認する。」' +
  '見送り時は実施しない作業と理由、確認事項を記す。「原資料に記載なし」と断定せず「今回提示された資料の範囲では確認できない」と区別する。伏字の復元や転記、実在の担当や権限の推測をしない。' +
  '業務は台帳の番号で区別し、工程番号・資料番号に業務番号を添える。工程と資料の対応は番号の一致で推測しない。' +
  '台帳の計測区分を事実とし、分析・接続案・意見は所見、結論はVivantによる集計と区別する。負担、準備、検証、撤回の各段階で対象と確認方法を明記する。' +
  '現状は台帳上の対象範囲と確認できた事実に限定する。未測定をゼロとせず、接続案と役員の意見を既成事実としない。重要な意見と判断理由は本文に要約し、別添や外部資料への参照は書かない。' +
  '見送りなら権限付与や接続は勧めず、人が根拠を集める手順と再評価条件を示す。対象なしのときも確認する担当・項目・比較方法・再検討の条件を具体的に記し、該当しない作業は理由を示す。' +
  '今回の社内審議・試行手順を、対象業務への導入条件と混同しない。将来の検証案は未承認と明示し、原資料が求める検証を優先する。合成データは補助試験用で、導入効果の実証には使わない。' +
  '数値を創作せず、必要な利用許可を人が確認したうえで同一対象・同一品質基準で現行手段と比較する方法、精度・処理時間・費用の指標、合否条件と撤回方法を具体化する。'
function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

// Only Vivant emits delimiters and role labels. Treat every field as one line
// of untrusted copy, including fields that may be joined in the same section.
function cleanField(value: unknown): string {
  if (typeof value !== 'string') throw Error('提案書の本文を確認してください。')
  checkCopy(value)
  const text = value.trim()
  if (
    !text ||
    /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029【】]|https?:\/\/|<\/?[a-z][^>]*>/iu.test(value) ||
    /(?:^|[^a-z0-9])R[0-9]+(?![a-z0-9])/iu.test(text.normalize('NFKC'))
  )
    throw Error('提案書には各項目の本文だけを1行で記載してください。')
  return text
}
const prefix = (id: RoleId) => id + '（' + labels[id] + '）　'
// A second subject can contradict the key and be masked on the way to review.
// Keep references such as 「接続側に仕様を確認する」 intact.
const roleSubject = new RegExp('^(?:' + Object.values(labels).join('|') + ')(?:[はが:、]|\\s|$)', 'u')
export class RepeatedRole extends Error {}
function taskLine(id: RoleId, value: unknown) {
  const task = cleanField(value)
  if (roleSubject.test(task.normalize('NFKC'))) throw new RepeatedRole()
  return prefix(id) + task
}

export function reportText(input: unknown): string {
  if (!exactKeys(input, headings)) throw Error('提案書の項目を確認してください。')
  return headings
    .map((heading) => {
      const field = input[heading]
      const ids = assignments[heading]
      const marker = '【' + heading + '】'
      if (!ids) return marker + cleanField(field)
      if (!exactKeys(field, ids)) throw Error('提案書の役割別の作業を確認してください。')
      return marker + ids.map((id) => taskLine(id, field[id])).join('\n')
    })
    .join('\n\n')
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

// Decode only the canonical text that was checked and bound to the review
// digest. A second, independently editable set of tasks is never persisted.
function decodeReport(output: string) {
  if (typeof output !== 'string' || !output) return
  const blocks = output.split('\n\n')
  if (blocks.length !== headings.length) return
  const parts = {} as Record<Section, string>
  const fields = {} as Fields
  const tasks: Tasks = {}
  for (const [i, heading] of headings.entries()) {
    const marker = '【' + heading + '】'
    if (!blocks[i].startsWith(marker)) return
    const body = blocks[i].slice(marker.length)
    parts[heading] = body
    const ids = assignments[heading]
    if (!ids) {
      fields[heading] = body
      continue
    }
    const lines = body.split('\n')
    if (lines.length !== ids.length) return
    const rows: NonNullable<Tasks[Section]> = []
    for (const [n, id] of ids.entries()) {
      const tag = prefix(id)
      if (!lines[n].startsWith(tag)) return
      rows.push({ id, label: labels[id], text: lines[n].slice(tag.length) })
    }
    tasks[heading] = rows
    fields[heading] = Object.fromEntries(rows.map((r) => [r.id, r.text]))
  }
  try {
    if (reportText(fields) === output) return { fields, parts, tasks }
  } catch {
    return
  }
}
export const parseSections = (output: string) => decodeReport(output)?.parts
export const reportFields = (output: string) => decodeReport(output)?.fields
export function checkedReport(output: unknown) {
  const fields = typeof output === 'string' && reportFields(output)
  if (!fields) throw Error('提案資料の本文と分担を照合できません。')
  return fields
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
  const report = decodeReport(result.steps.at(-1)?.output ?? '')
  if (
    !meeting ||
    !report ||
    !result.factCheck?.required ||
    result.quality?.length !== 2 ||
    !result.quality.every((c) => c.status === 'pass')
  )
    return
  return {
    parts: report.parts,
    tasks: report.tasks,
    votes: meeting.votes,
    decision: advisoryDecision(meeting.candidate, meeting.votes),
    date: new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long', timeZone: 'Asia/Tokyo' }).format(
      new Date(result.at),
    ),
  }
}

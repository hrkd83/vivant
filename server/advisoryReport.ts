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
  R3: '検討・利用・中止の可否を人が判断する。対外発信時には決裁権限と最終承認の有無を確認する。',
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
  'R1は業務の確認、R2は仕様の調査、R3は人による可否の判断、R4は別途許可された設定・取り消しの実施を表す。' +
  '対外発信には、組織の規程で決裁権限を持つ人間による最終承認が別途必要。AIによる代行は禁止。この提案では決裁権限を割り当てない。'
const evidenceScope =
  'この会議の根拠は今回提示された台帳と会議資料。個別業務の原資料を直接調べたとは書かない。' +
  '裏付けがない場合は「今回提示された資料の範囲では確認できない」とし、次に何を確かめるかを示す。'
export const reportReviewRule =
  roleRule +
  evidenceScope +
  '各キーと作業文を組み合わせて分担を確認する。誰が実際に作業するか不明なら確認事項として残し、職名や伏字を補わない。' +
  'VIVANTは納品用の平文を検査し、見出しと役割をキーに変換して審査に渡す。このJSONは審査用の表現である。平文の見出し・順序・行頭の判定には「納品形式の照合」があればそれを使い、審査用JSONへの変換を納品形式の不備と誤認しない。' +
  '各項目のキーと「役割の定義」を使い、判断と実施の分離、作業の対象、条件や根拠を点検する。表示名や氏名を本文で繰り返す必要はない。' +
  'R3欄の条件を読み、対外発信があれば最終承認を自動化せず、実際の権限を確認する手順があるか点検する。非表示の文字から決裁権限を推測しない。' +
  '構造だけで合格とせず、作業が役割と矛盾する場合、内容が曖昧な場合は項目と記号を挙げて指摘する。見送りなら接続や権限操作を実行しないこと、再評価条件と未確認事項を点検する。'
export const advisoryReferences =
  evidenceScope +
  roleRule +
  '名称や職務は補足にとどめ、伏字や途切れた語を復元・転記しない。業務は台帳の番号で区別し、工程番号と資料番号には業務番号を添える。' +
  '同じ番号の工程と資料に対応関係を仮定しない。ツールとの対応は台帳のツール番号で確認し、同じ伏字から一致を推定しない。' +
  '接続案の分担には記号を使い、役職名や氏名を置かない。例「R1 必要項目を選ぶ。R2 取得範囲を調べる。R3 続行の可否を決める。」実際に誰が担当できるかは確認事項に残す。'

export const reportInstruction =
  '提案書のvalueは9項目のオブジェクト。見出しはVIVANTが付けるため各値には平文の本文のみ。題名は1行。要旨は結論から簡潔に。検討の提案と導入の承認を区別する。' +
  roleRule +
  evidenceScope +
  '接続案の記号は該当する欄を選ぶためだけに使う。欄の本文では2文目以降も主語を省き、役割の言い換えや「（提案）」付きの職名を置かない。' +
  '実際に誰が各作業を行うか不明なら、経営要旨だけに「実際に作業する人は未定。試験前に決める」と明示する。R1は現行業務の確認、R2は比較方法の設計、R3は可否の判断、R4は別途許可された設定や取り消しに限る。試験を実施する人を勝手に決めない。' +
  'R1〜R4の各値は対象物か条件から始める。「担当」「責任者」「実施者」など誰が行うかを示す語を一切入れない。例「対象項目を確認する。許可を得るまでは取得しない。」' +
  '役割別の項目は指定のキーごとに、対象・動作・条件を各1行で記す。見出し、役割記号、役割名、氏名は本文に書かない。VIVANTが各行に役割を付ける。例「対象項目の取得可否と保存期間を仕様書で確認する。」' +
  '見送り時は実施しない作業と理由、確認事項を記す。伏字の復元や転記、実在する役職や権限の推測をしない。' +
  '業務は台帳の番号で区別し、工程番号・資料番号に業務番号を添える。工程と資料の対応は番号の一致で推測しない。' +
  '確認対象とする業務・工程・資料の範囲を全欄でそろえる。対外発信に関わる場合は「人の判断」のR3欄で、対象範囲と決裁権限を先に確認し、最終承認を自動化しないことを明記する。' +
  '台帳の方式は設計上の記録で、実際の運用・作業は要確認とする。データの削除など設定や権限の取り消し以外の操作は、実施の可否と権限を別途確認する。' +
  '台帳の計測区分を事実とし、分析・接続案・意見は所見、結論はVIVANTによる集計と区別する。負担、準備、検証、撤回の各段階で対象と確認方法を明記する。' +
  '不支持は今回の案への判断に限る。将来の検討にも反対したと解釈しない。今回の案で示された試験資料の条件と対象外の情報、失敗例や境界例の扱いは修正後も保つ。' +
  '人の作業量と処理時間は別々に扱う。将来の比較方法には同じ対象を用いること、作業時間と手直し回数の記録、精度・処理時間・費用の測り方を含める。基準値が未定なら試験前に合否条件を決める手順を示す。' +
  '現状は台帳上の対象範囲と確認できた事実に限定する。未測定をゼロとせず、接続案と役員の意見を既成事実としない。重要な意見と判断理由は本文に要約し、別添や外部資料への参照は書かない。' +
  '見送りなら権限付与や接続は勧めず、人が根拠を集める手順と再評価条件を示す。対象なしのときも確認する担当・項目・比較方法・再検討の条件を具体的に記し、該当しない作業は理由を示す。' +
  '今回の社内審議・試行手順を、対象業務への導入条件と混同しない。将来の検証案は未承認と明示し、今回の資料で確認できた検証条件を優先する。合成データは補助試験用で、導入効果の実証には使わない。' +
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

// The meeting gets an inventory, never the individual source documents.
// A future check or a conditional test is different from asserting absence.
const missingFromOriginal =
  /(?:原資料|原本|元の?資料)(?:に|で|上|の)[^。!?]{0,64}?(?:記載|明記|記述|説明|掲載)(?:が|は|されては?)?(?:ない|なし|ありません|いない|いません|なかった)(?!場合|なら|とき|時|か)/u
const inspectedOriginal =
  /(?:原資料|原本|元の?資料)(?:を|で|から)(?:直接)?(?:確認|参照|調査|精査|検証)(?:済み|しました|した(?:ところ|結果|[。!?、]|$))/u

export function checkAdvisoryEvidence(value: string) {
  const text = value.normalize('NFKC').replace(/\s+/gu, '')
  if (missingFromOriginal.test(text) || inspectedOriginal.test(text))
    throw Error('今回の会議に提示された資料で確認できた範囲と、追加確認が必要な点を区別してください。')
  return value
}

// Only VIVANT emits delimiters and role labels. Treat every field as one line
// of untrusted copy, including fields that may be joined in the same section.
function cleanField(value: unknown, published: boolean): string {
  if (typeof value !== 'string') throw Error('提案書の本文を確認してください。')
  checkCopy(value)
  const text = value.trim()
  if (
    !text ||
    /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029【】]|https?:\/\/|<\/?[a-z][^>]*>/iu.test(value) ||
    /(?:^|[^a-z0-9])R[0-9]+(?![a-z0-9])/iu.test(text.normalize('NFKC'))
  )
    throw Error('提案書には各項目の本文だけを1行で記載してください。')
  return published ? text : checkAdvisoryEvidence(text)
}
const prefix = (id: RoleId) => id + '（' + labels[id] + '）　'
// A second subject can contradict the key and be masked on the way to review.
// Keep references such as 「接続側に仕様を確認する」 intact.
const roleSubject = new RegExp('^(?:' + Object.values(labels).join('|') + ')(?:[はが:、]|\\s|$)', 'u')
export class RepeatedRole extends Error {}
// A role can also be paraphrased, qualified as a proposal or repeated in
// a second sentence. References to the person being consulted are allowed.
const anotherSubject =
  /(?:担当者?|調査役|確認役|責任者|承認者|管理者|調べる人|確認する人|判断する人|業務側|接続側|権限管理側)(?:\s*\([^()]{1,16}\))?\s*(?:は|が|:)/u

export function reportText(input: unknown): string {
  return renderReport(input, false)
}

function renderReport(input: unknown, published: boolean) {
  if (!exactKeys(input, headings)) throw Error('提案書の項目を確認してください。')
  // The SDK permits one revision. Identify all invalid fields together
  // using only fixed schema keys, never rejected text or inferred names.
  const repeated: string[] = []
  const output = headings
    .map((heading) => {
      const field = input[heading]
      const ids = assignments[heading]
      const marker = '【' + heading + '】'
      if (!ids) return marker + cleanField(field, published)
      if (!exactKeys(field, ids)) throw Error('提案書の役割別の作業を確認してください。')
      const lines = ids.map((id) => {
        const task = cleanField(field[id], published)
        const normalized = task.normalize('NFKC')
        if (roleSubject.test(normalized) || (!published && anotherSubject.test(normalized)))
          repeated.push(heading + '.' + id)
        return prefix(id) + task
      })
      return marker + lines.join('\n')
    })
    .join('\n\n')
  if (repeated.length) throw new RepeatedRole(repeated.join('、'))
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

// Decode only the canonical text that was checked and bound to the review
// digest. A second, independently editable set of tasks is never persisted.
function decodeReport(output: string, published = false) {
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
    if (renderReport(fields, published) === output) return { fields, parts, tasks }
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
  // New authoring rules must not rewrite or hide already delivered reports.
  const report = decodeReport(result.steps.at(-1)?.output ?? '', true)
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

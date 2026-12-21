import { boardRoute, organizationAccess } from './ai-config.ts'
import { sameBinding, type AgentView, type ResolveEmployee } from './agentTypes.ts'
import { consultBoard, duties, runBoardAgent } from './boardAgent.ts'
import { seats, validDecisionReason } from './boardPolicy.ts'
import { businessDay, japanDate } from './businessDay.ts'
import { complete, endpoints } from './gateway.ts'
import { boardNames, type BoardRole } from './headquarters.ts'
import { checkCopy, RedactedPublication } from './publicationReview.ts'
import type { Session } from './schema.ts'

// The caller supplies a Japan calendar date. Choose the same seat across
// restarts, isolated trials and publication, regardless of host timezone.
export function authorForDay(day: string): BoardRole {
  const date = Date.parse(day + 'T00:00:00+09:00')
  if (!Number.isFinite(date) || japanDate(date) !== day)
    throw Error('経営ブログの発行日を確認してください。')
  const index = businessDay(date)
  return seats[((index % seats.length) + seats.length) % seats.length]
}

// A seven-day editorial cycle gives each of the five seats a different
// question on its next turn. These are writing prompts, never purported events.
const questions = [
  '何も起きない日にこそ、確かめておきたいことは何か。',
  '仕事を引き継ぐ最初の日、相手に何を一つ尋ねるか。',
  '二つの選択肢がどちらも良さそうなら、何を決め手にするか。',
  'うまくいったように見える結果を、どこから疑うか。',
  '明日、一つの作業をやめるとしたら、何を確かめてからやめるか。',
  '手間をかけてでも、人の判断に残したいことは何か。',
  '自分の考えを変えるとしたら、どんな証拠を見たときか。',
]

function activity(state: Session, day: string) {
  const yesterday = businessDay(Date.parse(day + 'T00:00:00+09:00')) - 1
  const jobs = state.assignments.filter((j) => !j.supersededBy && j.presetId !== 'blog')
  let delivered = 0
  for (const job of jobs) {
    for (const result of job.results) {
      if (businessDay(Date.parse(result.at)) === yesterday) delivered++
    }
  }
  // Only counts leave the ledger. Never copy titles, raw minutes, examples,
  // member assignments, company principles or summaries into this prompt.
  return {
    範囲: '経営ブログと再編前の業務を除くVivantの業務台帳。件数は前日の成果物以外は執筆時点の値。',
    登録業務数: jobs.length,
    承認済み業務数: jobs.filter((j) => j.approved).length,
    試行待ちの業務数: jobs.filter((j) => j.candidate).length,
    審議保留で人の判断を待つ業務数: jobs.filter(
      (j) => j.lastReview?.status === 'held' && !j.lastReview.human,
    ).length,
    前日分の記録済み成果物数: delivered,
  }
}

const schema = {
  type: 'object',
  additionalProperties: false,
  properties: { title: { type: 'string' }, body: { type: 'string' } },
  required: ['title', 'body'],
}

function parse(raw: unknown) {
  const draft = raw as Partial<{ title: string; body: string }>
  if (
    !draft ||
    Object.keys(draft).length !== 2 ||
    !validDecisionReason(draft.title) ||
    !validDecisionReason(draft.body) ||
    /[\r\n\u2028\u2029]/u.test(draft.title.trim()) ||
    /[\p{Bidi_Control}]/u.test(draft.title + draft.body)
  )
    throw Error('執筆原稿の題名と本文を確認できませんでした。')
  return { title: checkCopy(draft.title.trim()), body: checkCopy(draft.body.trim()) }
}

type Order = {
  state: Session
  day: string
  model: string
  signal: AbortSignal
  resolve: ResolveEmployee
  update: (agents: AgentView[], turn: number) => Promise<void>
}

export async function writeBoardDraft({ state, day, model, signal, resolve, update }: Order) {
  signal.throwIfAborted()
  const role = authorForDay(day)
  const name = boardNames[role]
  const endpoint = endpoints().find((e) => e.id === model && e.protocol === 'LLM')
  if (!endpoint || organizationAccess().model !== model)
    throw Error('経営ブログの組織接続を確認してください。')
  if (
    !resolve.headquarters ||
    (process.env.VIVANT_RUNTIME === 'azure' && !resolve.specialists?.get(role)?.binding)
  )
    throw Error('執筆役員の登録と配備先を確認してください。')
  const seat = await resolve(role)
  const route = boardRoute()
  const brief = {
    集計期間: '執筆時点。成果物は日本時間で前の暦日の集計。',
    執筆者: { 役職: role, AI名: name },
    テーマ: questions[new Date(day + 'T00:00:00Z').getUTCDay()],
    活動集計: activity(state, day),
  }
  const result = await runBoardAgent({
    role,
    mission:
      '今日は社内の「経営ブログ」に寄稿する当番。あなた自身の判断軸を、現場の読者に伝える。' + duties[role],
    instructions: [
      '読者はAIに仕事を任せる人。テーマをあなたの担当領域の具体的な迷いに置き換え、短い日本語の随筆を書く。問いをそのまま題名にしない。',
      '一人称で、日常の小さな選択から書き始める。迷う二案と代償、私ならどう決めるか、その理由を自分の言葉で。最後に読者が次の仕事で試せる工夫か問いを一つ残す。',
      '活動集計だけが今回の事実。関係する数字があれば期間と範囲を守って使う。集計から原因、実績の良し悪し、個別の出来事を推測しない。実績がなくても自分の判断軸だけで書ける。例は「もし」から始めた仮定と明示する。',
      '会議の発言、経験、登場人物、会社名、固有の業務、成果や数値を創作しない。個別情報やリンク、内部識別子を書かない。決議や正式方針の発表、指示、操作、外部送信をしない。',
      '組織の制度や手順を集計から補わない。私の意見と、仮に置いた状況を分け、条件・選択・理由を短い文で書く。',
      '人名や部署名に頼らず、工程と動作で説明する。手間の移動を論じるなら、どの作業が減り、どの工程で何が増えるかを対にする。例「もし、作成時の確認を省いて、次の工程で修正が増えるなら」。伏字は使わず、読めない内容を想像で埋めない。',
      '題名は一行、本文は空行で区切った短い段落の平文。挨拶・署名・見出し記号は不要。次のJSON形式のみを返す。' +
        JSON.stringify(schema),
    ],
    task: { 担当: role, 経営ブログ: brief },
    model: route?.name ?? endpoint.name,
    signal,
    resolve,
    update,
    infer: (system, input, owner) => {
      if (organizationAccess().model !== model || boardRoute()?.name !== route?.name)
        throw Error('執筆中にモデル接続が変わりました。')
      return route
        ? consultBoard(system, input, owner, schema)
        : complete(model, system, input, { signal: owner, schema })
    },
    parse,
    repair: (error) =>
      error instanceof RedactedPublication
        ? '伏字を含む原稿は使えません。隠れた内容を推測せず、テーマと読める集計だけから、仮定と私の判断を工程と動作で新しく書いてください。'
        : 'title は一行の題名、body は本文。どちらも空でない文字列。この2項目だけのJSONで返す。',
  })
  signal.throwIfAborted()
  if (!sameBinding(result.agent, seat) || !sameBinding(result.agent, await resolve(role)))
    throw Error('執筆中に役員の登録が変わりました。')
  return {
    text: JSON.stringify({ ...brief, 原稿: result.value }),
    role,
    name,
    employeeId: result.employeeId,
    revision: result.revision,
    agent: result.agent,
  }
}

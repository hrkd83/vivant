import { limits } from './limits.ts'
import { duties, type BoardAsk } from './boardAgent.ts'
import {
  maxRounds,
  seats,
  qualityRules,
  qualityReviewersFor,
  reservedQualityLabel,
  qualityBallotRule,
} from './boardPolicy.ts'
import { isEmployeeName } from './employeeNames.ts'
import { boardNames, headquartersNames, type BoardRole, type HostedPost } from './headquarters.ts'
import { LabError, type LabJob, type LabRound } from './labTypes.ts'
import type { BoardVote, FactCheckPlan } from './schema.ts'

// A business designer authors complete instructions. The organization designer
// can group steps under one role but cannot rewrite those instructions. No
// company, operation, work product or expected result is built into the review.
export const text = { type: 'string' }
export const shape = (properties: Record<string, object>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const processSchema = shape({
  strategy: { type: 'string', enum: ['keep', 'merge', 'redesign'] },
  design: text,
  jobs: { type: 'array', items: shape({ title: text, instructions: { type: 'array', items: text } }) },
})
const voteSchema = shape({ approve: { type: 'boolean' }, reason: text, risk: text, directive: text })

// Only static, actionable hints go back to the same seat on a formatting
// correction. Never reflect the invalid answer itself into an instruction.
export function invalid(hint: string, code: 'shape' | 'length' | 'ballot' = 'shape'): never {
  const error = new LabError(code)
  error.message = hint
  throw error
}
export function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    invalid('指定の全項目を省略せず、指定外の項目を足さずに返してください。')
}
// Preserve full supporting evidence for the next round. Only structured
// fields persisted as workflow definitions have field-specific size limits.
export function explanation(value: unknown, key: string, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || /[\u0000\p{Cs}]/u.test(value))
    invalid(key + 'は有効な文字列で記載してください。')
  return value.trim()
}
export function line(value: unknown, key: string, max: number, empty = false) {
  const result = explanation(value, key, empty)
  if (result.length > max) invalid(key + 'を' + max + '文字以内に要約してください。', 'length')
  return result
}
function narrative(key: string) {
  return (value: unknown) => {
    fields(value, [key])
    return explanation(value[key], key)
  }
}
function plan(value: unknown) {
  fields(value, ['strategy', 'design', 'jobs'])
  const { strategy, jobs } = value
  if (strategy !== 'keep' && strategy !== 'merge' && strategy !== 'redesign')
    invalid('strategyはkeep、merge、redesignのいずれかです。')
  const count = strategy === 'keep' ? 0 : strategy === 'merge' ? 1 : 2
  if (!Array.isArray(jobs) || jobs.length !== count)
    invalid('現状維持ならjobsは空配列、統合は1業務、分けた再設計は2業務にしてください。')
  const proposed = jobs.map((job: unknown) => {
    fields(job, ['title', 'instructions'])
    if (!Array.isArray(job.instructions) || !job.instructions.length)
      invalid('業務ごとに実行する工程を1件以上含めてください。')
    return {
      title: explanation(job.title, 'title'),
      instructions: job.instructions.map((s: unknown) => explanation(s, '工程指示')),
    }
  })
  const size = proposed.reduce((n, job) => n + job.instructions.length, 0)
  if (strategy !== 'keep' && (size < 2 || size > limits.workflow.steps))
    invalid('全業務合計2〜' + limits.workflow.steps + '工程で末尾の作成と独立照合は別工程にしてください。')
  return { strategy, design: explanation(value.design, 'design'), jobs: proposed } as const
}

// Employee IDs stay in the ledger. Only unambiguous roster names may be
// carried over by the organization designer. Repeated steps are one post.
function roster(jobs: LabJob[]) {
  const people = new Map<string, { 業務: string; 職務: string }>()
  for (const job of jobs) {
    const seen = new Set<string>()
    for (const { name, role } of job.steps) {
      const current = people.get(name)
      if (current && (!seen.has(name) || current.職務 !== role)) throw new LabError('session')
      seen.add(name)
      people.set(name, { 業務: job.title, 職務: role })
    }
  }
  return people
}

function staffingChanges(current: ReturnType<typeof roster>, proposals: LabJob[]) {
  const next = roster(proposals)
  return [...new Set([...current.keys(), ...next.keys()])].map((name) => {
    const before = current.get(name)
    const after = next.get(name)
    const status = !before ? '新規' : !after ? '休止' : before.職務 === after.職務 ? '続投' : '異動'
    return { 氏名: name, 区分: status, 現行: before, 提案: after }
  })
}

// Match typography and a trailing 担当/担当者 label only. Do not guess
// whether two differently described responsibilities are equivalent.
export function roleKey(role: string) {
  return role
    .normalize('NFKC')
    .replace(/\s+/gu, '')
    .replace(/(?<=.)担当者?$/u, '')
    .toLowerCase()
}

function teamPlan(flow: ReturnType<typeof plan>, initial: LabJob[], current: ReturnType<typeof roster>) {
  const steps = flow.jobs.flatMap(({ title, instructions }, job) =>
    instructions.map((instruction) => ({ job, title, instruction })),
  )
  const slots = steps.map(({ job, title, instruction }, i) => ({
    id: 'step_' + (i + 1),
    job,
    title,
    instruction,
    kind:
      i === steps.length - 1
        ? ('verify' as const)
        : i === steps.length - 2
          ? ('draft' as const)
          : ('work' as const),
  }))
  const reserved = Object.values(headquartersNames)
  const headquartersRoles = new Set(Object.keys(headquartersNames).map(roleKey))
  const incumbents = Array.from(current, ([氏名, post]) => ({ 氏名, ...post }))
  const staff = shape(Object.fromEntries(slots.map((s) => [s.id, shape({ role: text, name: text })])))
  const keep = flow.strategy === 'keep'
  return {
    schema: keep ? shape({ staffing: text }) : shape({ staffing: text, staff }),
    data: keep
      ? { 現状維持の対象: initial }
      : { 配置の対象: slots, 在籍者: incumbents, 配置できない本部の名前: reserved },
    parse(value: unknown) {
      fields(value, keep ? ['staffing'] : ['staffing', 'staff'])
      const staffing = explanation(value.staffing, 'staffing')
      if (keep) return { staffing, proposals: structuredClone(initial) }
      const assigned = value.staff
      fields(
        assigned,
        slots.map((s) => s.id),
      )
      const proposals: LabJob[] = flow.jobs.map((job) => ({ title: job.title, steps: [] }))
      const employees = new Map<string, { name: string; job: number }>()
      const names = new Set<string>()
      const roles = new Map(incumbents.map(({ 職務 }) => [roleKey(職務), 職務]))
      for (const { id, kind, job, instruction } of slots) {
        const assignee = assigned[id]
        fields(assignee, ['role', 'name'])
        const requested = line(assignee.role, 'role', limits.workflow.roleLength)
        const key = roleKey(requested)
        const name = line(assignee.name, 'name', 10)
        if (
          !isEmployeeName(name) ||
          reserved.includes(name) ||
          reservedQualityLabel(requested) ||
          key === roleKey(name) ||
          headquartersRoles.has(key) ||
          /[\p{Cc}\p{Cf}]/u.test(requested)
        )
          invalid(id + 'は本部と異なる職務名と、AI＋全角カタカナ2〜8文字の名前にしてください。')
        const role = roles.get(key) ?? requested
        const previous = employees.get(key)
        if (kind === 'verify' && (previous || names.has(name)))
          invalid(
            '最終照合には、この試行で他の工程を担当しない別職務の専任者を配置してください。在籍者を選べます。',
          )
        if (previous ? previous.job !== job || previous.name !== name : names.has(name))
          invalid(
            id +
              'の名前または職務が重複しています。1人1職務とし、同一業務内の兼務には同じ職務と名前を指定してください。別業務の兼務はできません。',
          )
        roles.set(key, role)
        employees.set(key, { name, job })
        names.add(name)
        proposals[job].steps.push({
          role,
          name,
          instruction,
          kind,
          ...(current.has(name) && { sourceName: name }),
        })
      }
      return { staffing, proposals }
    },
  }
}

function ballot(value: unknown) {
  fields(value, ['approve', 'reason', 'risk', 'directive'])
  const { approve } = value
  const reason = explanation(value.reason, 'reason')
  const risk = explanation(value.risk, 'risk', true)
  const directive = explanation(value.directive, 'directive', true)
  if (typeof approve !== 'boolean' || (approve ? !!risk || !!directive : !risk || !directive))
    invalid(
      '賛否は変えず、承認ならriskとdirectiveは空文字、保留ならリスクと改善要求の両方を記入してください。',
      'ballot',
    )
  return { approve, reason, risk, directive }
}

// Each seat gets a fresh parser for each motion. A format repair may fill in
// the explanation, but cannot turn a readable hold into approval or vice versa.
function ballotParser() {
  let first: boolean | undefined
  return (value: unknown) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'approve')) {
      const vote = Reflect.get(value, 'approve')
      if (typeof vote === 'boolean') {
        if (first !== undefined && vote !== first)
          invalid('形式補正で初回の賛否が変更されたため、この票は採用できません。', 'ballot')
        first = vote
      }
    }
    try {
      return ballot(value)
    } catch (error) {
      if (error instanceof LabError && first !== undefined)
        error.message = '初回のapprove=' + first + 'を維持してください。' + error.message
      throw error
    }
  }
}

// Build a new agenda from closed rounds only. Never include the current votes.
export function portfolioAgenda(rounds: (LabRound | PortfolioRound<unknown>)[]) {
  const previous = rounds.at(-1)
  return {
    審議回: rounds.length + 1,
    前回案: previous && {
      方針: previous.strategy,
      業務設計: previous.design,
      配置: previous.staffing,
      接続: previous.connection,
      業務: 'plans' in previous ? previous.plans : previous.proposals,
    },
    改善指示: rounds.flatMap((r) =>
      r.votes
        .filter((v) => !v.approve)
        .map(({ role, reason, risk, directive }) => ({
          審議回: r.number,
          role,
          reason,
          risk,
          directive,
        })),
    ),
  }
}

export function analyzePortfolio(request: BoardAsk) {
  return request(
    '分析担当',
    '入力から最終成果まで業務を横断して分析。実測した成果と参考の過去集計を区別し、維持する理由、重複や引継ぎの負担、役割を分ける効果と品質上の課題を分析し、根拠のある選択肢をanalysisに報告する。',
    {},
    shape({ analysis: text }),
    narrative('analysis'),
  )
}

// Each task is routed by the same board agent runner as a normal meeting.
// A failed seat never counts as a hold.
export async function reviewPortfolio(
  ask: BoardAsk,
  initial: LabJob[],
  signal: AbortSignal,
  onRound: (round: LabRound) => void,
  onVoteFailure?: (role: BoardRole, round: number) => void,
): Promise<LabRound[]> {
  const current = roster(initial)
  const rounds: LabRound[] = []
  await reviewAcrossJobs<LabJob>(ask, signal, {
    onVoteFailure,
    onRound({ plans, ...record }) {
      const round = { ...record, proposal: plans[0], proposals: plans }
      rounds.push(round)
      onRound(structuredClone(round))
    },
    connections:
      '提示済みの手渡し資料と工程出力だけで業務を遂行できるか、受渡し方法・参照範囲・制約・不足をconnectionに記載。外部接続や権限は追加しない。不足が残ればボードに明示する。',
    mandate: '決議案は今回の比較試行の対象。実運用の許可や成果物の最終承認を代行しない。',
    async prepare(request, analysis) {
      const { value: flow } = await request(
        '業務デザイナー',
        [
          '会社の原則・分析と成果から、比較試行すべき構成を自ら決める。現行維持ならstrategy=keepかつjobs=[]、統合ならmergeで1業務、分けたまま再設計ならredesignで2業務。designに選定理由・代替案との差・品質確認方法を記載。',
          '変更時は業務名titleと、担当AIに渡す具体的な作業指示instructionsを実行順に記載。業務ごとに1工程以上、全体で2〜' +
            limits.workflow.steps +
            '工程。業務間を含め直前工程の出力を次に渡す。必要な処理と中間成果形式を定義する。外部操作、権限追加、人の承認の代行は不可。',
          'この演習で指定された専門検証に限り、全体の末尾2工程は成果の作成、その後に別担当が入力原本全件と独立照合し、人の確認に回す工程。固定品質検査担当を配置しない。両工程とも正常時は提示された最終成果のJSON仕様にそろえ、異常時は基盤が定めた停止条件と例外出力に従うよう明記する。追加のキーや説明文を出さない。照合不一致は隠さない。',
        ].join(''),
        { 分析: analysis },
        processSchema,
        plan,
      )
      const team = teamPlan(flow, initial, current)
      const {
        value: { staffing, proposals },
      } = await request(
        '組織デザイナー',
        flow.strategy === 'keep'
          ? '現行配置で運用を続ける利点と懸念・必要な対策をstaffingに示す。新しい社員は配置しない。'
          : [
              'staffの各工程IDに職務role（' +
                limits.workflow.roleLength +
                '文字以内）と社員名nameを割り当てる。在籍者の続投・異動を優先。別の業務や職務にも異動できる。続投・異動には在籍者の氏名を正確に指定し、職務が同じなら現行の職務名もそのまま使う。',
              '在籍者では不足する具体的な根拠がある場合だけ新規採用とし、本部・在籍者と重ならない新しい名前（AI＋全角カタカナ2〜8字）を使う。再審議で変更理由のない配置・職務名・氏名は前回案を維持する。',
              '1人1職務。1業務内で複数の工程を兼務する場合は同じroleとnameを繰り返す。異なる業務の職務・氏名の重複は禁止。最終verifyは今回の試行で他の工程に参加しない専任者にする。',
              'staffingには各人の名前と続投・異動・新規の判断理由、配置しない在籍者についてはそれぞれの休止理由を具体的に記す。',
            ].join(''),
        { 分析: analysis, 方針: flow.strategy, 業務設計: flow.design, ...team.data },
        team.schema,
        team.parse,
      )

      return {
        design: flow.design,
        strategy: flow.strategy,
        plans: proposals,
        staffing,
        placements: staffingChanges(current, proposals),
      }
    },
  })
  return rounds
}

type Motion<Plan> = {
  strategy: 'keep' | 'merge' | 'redesign'
  design: string
  staffing: string
  plans: Plan[]
}
export type PortfolioRound<Plan> = Motion<Plan> & {
  number: number
  at: string
  analysis: string
  connection: string
  votes: (BoardVote & { risk: string })[]
}
type ReviewOptions<Plan> = {
  prepare: (request: BoardAsk, analysis: string) => Promise<Motion<Plan> & { placements: object[] }>
  connections: string
  mandate: string
  onRound?: (record: PortfolioRound<Plan>) => void
  // The ordinary weekly review may continue after the trial. Keep the same
  // reviewer identities and the original redesign budget across both votes.
  afterApproval?: (request: BoardAsk) => Promise<object | undefined>
  onVoteFailure?: (role: BoardRole, round: number) => void
}

// The same analysis, design, consultation, independent ballots, corrective
// feedback and identity checks govern both live operations and lab rehearsals.
export async function reviewAcrossJobs<Plan extends { title: string; factCheck?: FactCheckPlan }>(
  ask: BoardAsk,
  signal: AbortSignal,
  options: ReviewOptions<Plan>,
) {
  const rounds: PortfolioRound<Plan>[] = []
  const identity = new Map<HostedPost, { employeeId: string; revision: number }>()
  let findings: object | undefined
  for (let number = 1; number <= maxRounds; number++) {
    const agenda = portfolioAgenda(rounds)
    const request: BoardAsk = async (role, mission, data, schema, parse) => {
      signal.throwIfAborted()
      const response = await ask(
        role,
        mission + ' 再審議では各指摘への対応内容と未解決点を日本語で示す。' + qualityRules,
        { ...agenda, ...(findings && { 前回試行の差戻し: findings }), ...data },
        schema,
        parse,
      )
      signal.throwIfAborted()
      const { employeeId, revision } = response
      const prior = identity.get(role)
      if (
        !employeeId ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        (prior
          ? prior.employeeId !== employeeId || prior.revision !== revision
          : [...identity.values()].some((p) => p.employeeId === employeeId))
      )
        throw new LabError('session')
      identity.set(role, { employeeId, revision })
      return response
    }
    const { value: analysis } = await analyzePortfolio(request)

    const { placements, ...proposal } = await options.prepare(request, analysis)
    const motion = {
      分析: analysis,
      方針: proposal.strategy,
      業務設計: proposal.design,
      組織設計: proposal.staffing,
      配置内訳: placements,
      決議案: proposal.plans,
      一業務一件ごとの固定品質検査: proposal.plans.map((p, i) => ({
        番号: i + 1,
        担当: qualityReviewersFor(p),
      })),
    }
    const { value: connection } = await request(
      '接続設計担当',
      options.connections,
      motion,
      shape({ connection: text }),
      narrative('connection'),
    )
    // Launch the five independent seats in board order. A failed response
    // invalidates the entire ballot, including any votes already returned.
    let failed = false
    const pending = seats.map(async (role) => {
      const { value, employeeId, revision } = await request(
        role,
        duties[role] +
          (role === 'CAIO'
            ? ' 配置内訳と各人の配置・休止理由を確認し、在籍者の続投・異動で対応できず新規採用が必要な根拠があるかも判断する。'
            : '') +
          options.mandate +
          qualityBallotRule +
          '維持の場合は現在の業務を続けるかを判断する。5名の今回の投票で決めるため事前の他の賛否や変更案の試行済み結果は求めない。全会一致までは変更案を実行しない。前回の改善が十分かを確認し、回数を理由に承認しない。自分の所管に限定して判断し、reasonに根拠を示す。承認ならapprove=trueでriskとdirectiveは空文字。保留ならfalseでriskに懸念と影響、directiveに設計担当が実行できる具体的な改善条件を記載。',
        { ...motion, 接続設計: connection },
        voteSchema,
        ballotParser(),
      ).catch((error) => {
        if (!failed && !signal.aborted) {
          failed = true
          options.onVoteFailure?.(role, number)
        }
        throw error
      })
      return { role, name: boardNames[role], employeeId, revision, ...value }
    })
    const votes = await Promise.all(pending).catch(async (error) => {
      // Consume outstanding work and let every MAF session finish releasing
      // before propagating the first failure. Never record a partial round.
      await Promise.allSettled(pending)
      signal.throwIfAborted()
      throw error
    })
    signal.throwIfAborted()
    const round = { number, at: new Date().toISOString(), analysis, connection, votes, ...proposal }
    rounds.push(round)
    options.onRound?.(structuredClone(round))
    if (votes.every((v) => v.approve)) {
      findings = await options.afterApproval?.(request)
      if (!findings) break
    }
  }
  return rounds
}

// This is a new ballot, with separate SDK sessions. Reviewers only receive
// the pre-trial conditions and the actual results, never other current votes.
export async function voteAfterComparison(request: BoardAsk, data: object, signal: AbortSignal) {
  const pending = seats.map(async (role) => {
    const { value, employeeId, revision } = await request(
      role,
      duties[role] +
        qualityBallotRule +
        ' 週次の試行後審議。前の全員賛成は試行の許可だけ。比較の実績を審査し、検証済みの案を人の最終決裁に進めてよいか、所管に絞って独立に判断する。' +
        '候補ごとに計画どおりの品質検査、事実照合を省いた場合はその妥当性、分析担当の独立検査を確認。不合格・必須の証拠不足・制約違反があれば保留する。未計測を合格扱いしない。将来の運用計画と実績を区別する。人の承認や社員の異動はまだ行っていない。' +
        'reasonに比較結果と判断根拠を示す。賛成時はapprove=true、riskとdirectiveは空文字。保留ならfalse、riskに懸念と影響、directiveに担当が直すべき点と再審議条件を記載。',
      data,
      voteSchema,
      ballotParser(),
    )
    return { role, name: boardNames[role], employeeId, revision, ...value }
  })
  const votes = await Promise.all(pending).catch(async (error) => {
    await Promise.allSettled(pending)
    signal.throwIfAborted()
    throw error
  })
  signal.throwIfAborted()
  return votes
}

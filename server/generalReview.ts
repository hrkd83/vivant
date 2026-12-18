import { proposeExecutionPlan } from './executionRouting.ts'
import { limits } from './limits.ts'
import type { BoardAsk } from './boardAgent.ts'
import { isEmployeeName, isNewEmployeeName } from './employeeNames.ts'
import { factCheckSchema, readFactCheck, reservedQualityLabel } from './boardPolicy.ts'
import { headquartersNames, requiresFactCheck } from './headquarters.ts'
import {
  explanation,
  fields,
  invalid,
  line,
  reviewAcrossJobs,
  roleKey,
  shape,
  text,
  type PortfolioRound,
} from './portfolio.ts'
import type { Assignment, Step } from './schema.ts'

export type CompanyPlan = {
  title: string
  executionPlan?: Assignment['executionPlan']
  factCheck?: Assignment['factCheck']
  originals: number[]
  steps: (Step & { name: string; person?: string })[]
}
export function carry(jobs: Assignment[], field: 'rules' | 'outcome') {
  if (jobs.every((j) => j[field] === jobs[0][field])) return jobs[0][field]
  return jobs.map((j, i) => '【' + (i + 1) + ' ' + j.brief + '】\n' + j[field]).join('\n')
}

export type CompanyRound = PortfolioRound<CompanyPlan>
type Person = { person: string; original: number; role: string; name: string }

// A display name may legitimately recur in separate teams. Only the index
// plus original role resolves an employee in the ledger, never a model UUID.
export function companyRoster(jobs: Assignment[]): Person[] {
  if (!jobs.length || new Set(jobs.map((j) => j.id)).size !== jobs.length)
    invalid('議案の対象業務に重複または不足があります。')
  const people: Person[] = []
  for (const [index, job] of jobs.entries()) {
    const team = new Map<string, string>()
    if (!job.steps.length) invalid('対象業務の担当者を確認してください。')
    for (const { role, name } of job.steps) {
      if (!isEmployeeName(name) || !role.trim()) invalid('在籍する担当者の職務と名前が必要です。')
      if (team.get(role) === name) continue
      if (team.has(role) || [...team.values()].includes(name))
        invalid('元の業務内で職務と社員名が一対一であることを確認してください。')
      team.set(role, name)
      people.push({ person: 'P' + (people.length + 1), original: index + 1, role, name })
    }
  }
  return people
}

const indices = { type: 'array', items: { type: 'integer' } }
const designSchema = shape({
  strategy: { type: 'string', enum: ['keep', 'merge', 'redesign'] },
  design: text,
  jobs: {
    type: 'array',
    items: shape({
      title: text,
      originals: indices,
      factCheck: factCheckSchema,
      instructions: { type: 'array', items: text },
      independent: indices,
    }),
  },
})

function indexes(raw: unknown, max: number, key: string) {
  if (
    !Array.isArray(raw) ||
    raw.length > max ||
    new Set(raw).size !== raw.length ||
    !raw.every((i) => Number.isSafeInteger(i) && i >= 1 && i <= max)
  )
    invalid(key + 'には1から' + max + 'までの番号を重複なく指定してください。')
  return raw as number[]
}

function parseDesign(value: unknown, count: number) {
  fields(value, ['strategy', 'design', 'jobs'])
  const { strategy, jobs } = value
  if (strategy !== 'keep' && strategy !== 'merge' && strategy !== 'redesign')
    invalid('strategyはkeep、merge、redesignのいずれかです。')
  if (
    !Array.isArray(jobs) ||
    jobs.length > count ||
    (strategy === 'keep'
      ? jobs.length !== 0
      : strategy === 'merge'
        ? !jobs.length || jobs.length >= count
        : jobs.length !== count)
  )
    invalid('keepならjobsは空配列、mergeなら1件以上で元の件数未満、redesignなら元の件数と同じにします。')
  const proposed = jobs.map((job: unknown) => {
    const withPlan = !!job && Object.hasOwn(job, 'factCheck')
    fields(job, ['title', 'originals', 'instructions', 'independent', ...(withPlan ? ['factCheck'] : [])])
    let factCheck: Assignment['factCheck']
    if (withPlan) {
      try {
        factCheck = readFactCheck(job.factCheck)
      } catch {
        invalid('factCheckには事実照合の要否と理由が必要です。')
      }
    }
    const originals = indexes(job.originals, count, 'originals')
    if (!originals.length) invalid('各業務に引き継ぐ元業務番号を1つ以上指定してください。')
    if (
      !Array.isArray(job.instructions) ||
      job.instructions.length > limits.workflow.steps ||
      (!job.instructions.length && originals.length !== 1)
    )
      invalid(
        '設計する業務は1〜' +
          limits.workflow.steps +
          '工程とし、元業務をそのまま残す場合のみ指示を空配列にしてください。',
      )
    if (!job.instructions.length && (!Array.isArray(job.independent) || job.independent.length))
      invalid('元業務をそのまま残す場合はindependentも空配列にしてください。')
    return {
      ...(factCheck && { factCheck }),
      title: explanation(job.title, 'title', !job.instructions.length),
      originals,
      instructions: job.instructions.map((s: unknown) => explanation(s, '工程指示')),
      independent: indexes(job.independent, job.instructions.length, 'independent'),
    }
  })
  const references = proposed.flatMap((p) => p.originals)
  if (strategy !== 'keep' && (references.length !== count || new Set(references).size !== count))
    invalid('元の全業務番号を1つずつ、漏れも重複もなくoriginalsに割り当ててください。')
  if (strategy !== 'keep' && !proposed.some((p) => p.instructions.length))
    invalid('全業務が変更なしの場合、strategyはkeepでjobsを空配列にしてください。')
  return { strategy, design: explanation(value.design, 'design'), jobs: proposed } as const
}

const reservedRoles = new Set(Object.keys(headquartersNames).map(roleKey))
type Placement = { job: number; role: string; name: string; independent: boolean; reason: string }

function teamAssignment(
  design: ReturnType<typeof parseDesign>,
  jobs: Assignment[],
  roster: Person[],
  reservedNames: Set<string>,
) {
  for (const plan of design.jobs) {
    if (
      plan.instructions.length &&
      !requiresFactCheck(plan.factCheck) &&
      plan.originals.some((n) => requiresFactCheck(jobs[n - 1].factCheck))
    )
      invalid('元業務の事実照合は引き継ぎ、factCheck.requiredをtrueにしてください。')
  }
  const unchanged = design.jobs.filter((p) => !p.instructions.length).map((p) => p.originals[0])
  const movable = roster.filter((p) => !unchanged.includes(p.original))
  const current = new Map(movable.map((p) => [p.person, p]))
  const slots = design.jobs
    .flatMap(({ title, originals, instructions, independent }, job) =>
      instructions.map((instruction, i) => ({
        job: job + 1,
        title,
        originals,
        instruction,
        independent: independent.includes(i + 1),
      })),
    )
    .map((slot, i) => ({ ...slot, id: 'step_' + (i + 1) }))
  const slot = shape({ role: text, person: text, name: text, reason: text })
  const keep = design.strategy === 'keep'
  const schema = keep
    ? shape({ staffing: text })
    : {
        ...shape({
          staffing: text,
          staff: shape(Object.fromEntries(slots.map((s) => [s.id, { $ref: '#/$defs/slot' }]))),
        }),
        $defs: { slot },
      }

  function parse(value: unknown) {
    fields(value, keep ? ['staffing'] : ['staffing', 'staff'])
    const staffing = explanation(value.staffing, 'staffing')
    if (keep)
      return {
        staffing,
        plans: [] as CompanyPlan[],
        placements: roster.map((p) => ({ ...p, 区分: '続投' })),
      }
    const { staff } = value
    fields(
      staff,
      slots.map((s) => s.id),
    )
    // Copy untouched jobs from the ledger instead of asking the model to
    // regenerate their instructions, names or temporary person keys verbatim.
    const plans = design.jobs.map<CompanyPlan>(({ title, originals, instructions, factCheck }) => {
      if (instructions.length) return { title, originals, steps: [], ...(factCheck && { factCheck }) }
      const original = originals[0]
      const source = jobs[original - 1]
      const steps = source.steps.map(({ role, instruction }) => {
        const owner = roster.find((p) => p.original === original && p.role === role)!
        return { role, instruction, name: owner.name, person: owner.person }
      })
      return {
        title: source.title ?? source.brief,
        originals,
        steps,
        ...(source.executionPlan && { executionPlan: source.executionPlan }),
        ...(source.factCheck && { factCheck: source.factCheck }),
      }
    })
    const assigned = new Map<string, Placement>()
    for (const { job, id, independent, instruction } of slots) {
      const entry = staff[id]
      fields(entry, ['role', 'person', 'name', 'reason'])
      const person = line(entry.person, 'person', 32)
      const employee = current.get(person)
      const supplied = line(entry.name, 'name', 10, true)
      const reason = explanation(entry.reason, 'reason', !!employee)
      if (employee) {
        if (supplied && supplied !== employee.name)
          invalid(id + 'のpersonと名前が一致しません。続投・異動時はnameを空文字にしてください。')
      } else if (person !== 'new' || !isNewEmployeeName(supplied) || reservedNames.has(supplied)) {
        invalid(
          id +
            'のpersonには在籍者の番号を指定します。必要な新規採用時だけnewと、未使用のAI＋全角カタカナ2〜8文字の名前、採用理由を指定してください。',
        )
      }

      const name = employee?.name ?? supplied
      const key = employee?.person ?? 'new:' + name
      const requested = line(entry.role, 'role', limits.workflow.roleLength)
      const normalized = roleKey(requested)
      if (
        !normalized ||
        reservedQualityLabel(requested) ||
        reservedRoles.has(normalized) ||
        normalized === roleKey(name) ||
        /[\p{Cc}\p{Cf}]/u.test(requested)
      )
        invalid(id + 'の職務は本人の名前や本部の役職と異なる一行の名称にしてください。')

      const previous = assigned.get(key)
      if (
        previous &&
        (previous.independent ||
          independent ||
          previous.job !== job ||
          roleKey(previous.role) !== normalized)
      )
        invalid(id + 'は他の業務・職務と兼任できません。独立工程は他工程を担当しない専任者にしてください。')
      if (
        !previous &&
        [...assigned.values()].some(
          (p) => p.job === job && (p.name === name || roleKey(p.role) === normalized),
        )
      )
        invalid(
          id +
            'は同一業務内で社員名か職務が重複しています。同じ責務を兼務する場合は同じ担当者番号と職務を使ってください。',
        )

      const role =
        previous?.role ?? (employee && roleKey(employee.role) === normalized ? employee.role : requested)
      if (!previous) assigned.set(key, { job, role, name, independent, reason })
      plans[job - 1].steps.push({ role, name, instruction, ...(employee && { person }) })
    }
    const placements = roster.map((p) => {
      if (unchanged.includes(p.original)) return { ...p, 区分: '続投' }
      const next = assigned.get(p.person)
      const retained = next && p.role === next.role && plans[next.job - 1].originals.includes(p.original)
      return { ...p, 区分: !next ? '休止' : retained ? '続投' : '異動', 提案: next }
    })
    const hires = [...assigned].filter(([key]) => !current.has(key)).map(([, p]) => p)
    return {
      staffing: [
        staffing,
        ...hires.map((h) => '新規採用　' + h.name + '（' + h.role + '）　' + h.reason),
      ].join('\n'),
      plans,
      placements: [...placements, ...hires.map((p) => ({ 区分: '新規', 提案: p }))],
    }
  }
  return { slots, schema, parse, movable, unchanged }
}

const conditions = [
  '各元業務の成果・利用先・完了条件・手順上の制約・独立検証・人の判断をすべて維持する。未確認の利用先を推測で廃止しない。',
  '各新業務は独立して実行する。割り当てた元業務の要件・ルール・情報源は基盤が引き継ぐ。業務間の自動受け渡し、権限の追加、外部操作、本人に代わる承認はできない。',
  '今回は試行前審議。全員の合意で直近の保存済み入力と資料を使った隔離比較を1度だけ許可する。原資料は試行の実行担当・固定品質検査担当・独立検査の分析担当だけに渡す。情報源の再取得や本番の更新、成果の送信は行わない。' +
    '比較試行の独立検査、試行後の全員再承認、人の最終承認を経て初めて変更する。人に残す検収は試行で代行しない。案には実施後に確かめる合格条件も示す。' +
    '前回試行の差戻しがある場合、検証結果と各指摘に沿って修正する。解決できない場合は現行維持を検討する。',
].join('')

export async function reviewCompany(
  ask: BoardAsk,
  jobs: Assignment[],
  signal: AbortSignal,
  reservedNames: Iterable<string> = [],
  onRound?: (round: CompanyRound) => void,
  afterApproval?: (request: BoardAsk) => Promise<object | undefined>,
): Promise<CompanyRound[]> {
  const roster = companyRoster(jobs)
  const reserved = new Set([
    ...reservedNames,
    ...Object.values(headquartersNames),
    ...roster.map((p) => p.name),
  ])
  return reviewAcrossJobs<CompanyPlan>(ask, signal, {
    onRound,
    afterApproval,
    connections:
      conditions +
      '決議案の各業務について、既存の情報源、実行時入力、工程の引き継ぎ、情報の分離と制限を点検する。不足・過剰なアクセスや未解決事項があればconnectionに明記する。接続・権限は変更しない。',
    mandate: conditions + '担当領域で要件違反や独立性の欠落、異なる利用先への情報混在があれば保留する。',
    async prepare(request, analysis) {
      const { value: flow } = await request(
        '業務デザイナー',
        [
          conditions,
          '会社の原則、運用実績と分析から維持・統合・再設計を自律判断する。削減自体を目標にしない。根拠が不足する場合や条件が両立しない場合は維持を検討する。designに代替案との比較・選択根拠・品質と各成果の検証方法を記載。',
          '全体を維持する場合はstrategy=keepでjobs=[]。一部または全体の統合はmergeで業務数を減らす。別々のまま再設計・担当変更ならredesignで件数を維持する。',
          '変更案は業務名title、引き継ぐ元業務番号の配列originals、実行順の指示instructions、独立工程の番号配列independentを業務ごとに記載。変更しない業務も含め、全元業務番号を漏れなく各1回だけ割り当てる。',
          '変更する業務名は対象と作業がわかる短い名詞句にします。6〜16字を目安とし、依頼文や説明文を転記しません。',
          '一部のみを見直すとき、配置も工程も変えない業務はoriginalsに元業務番号を1つだけ指定し、titleを空文字、instructionsとindependentを空配列とする。その担当は異動対象にしない。',
          '1業務1〜' +
            limits.workflow.steps +
            '工程。工程は元の入力・資料と同じ業務の直前工程の出力を使う。後続で必要な情報を渡し、最後に全成果を返す。各業務でfactCheckの要否と理由を再判定する。元業務の1件でも事実照合が必要または未指定なら必ずtrue。全て省略承認済みで再編後も純粋な創作の場合のみfalseにできる。変更なしの業務は元の計画を維持。固定担当の品質検査は自動実施のため、業務固有の専門検証や途中の独立照合が必要なときのみ別工程として残し、independentにその業務内の1始まりの工程番号を指定。不要なら空配列。',
        ].join(''),
        {
          分析: analysis,
          元業務番号: jobs.map((_, i) => i + 1),
          元の事実照合計画: jobs.map((j) => j.factCheck ?? { required: true, reason: '未指定のため実施' }),
        },
        designSchema,
        (value) => parseDesign(value, jobs.length),
      )
      const team = teamAssignment(flow, jobs, roster, reserved)
      const { value } = await request(
        '組織デザイナー',
        flow.strategy === 'keep'
          ? '現行配置で運用を続ける利点・懸念と対策をstaffingに記載する。担当は変更しない。'
          : [
              conditions,
              '各stepのroleに職務（' +
                limits.workflow.roleLength +
                '字以内）、personに在籍者番号P1等を指定。続投・異動を優先しnameとreasonは空文字とする。同じ人は同一業務の同じ職務だけを兼任できる。independent=trueは専任。1業務内で同じ名前や職務を異なる社員に使わない。',
              '在籍者で対応できない場合だけpersonをnewとし、nameに新しい固有名（AI＋全角カタカナ2〜8字）、reasonに既存社員では対応できない具体的な理由を記載。再審議で理由のない改名や担当の変更をしない。',
              'staffingに続投・異動の根拠と休止する社員ごとの理由を記載する。休止者の在籍者番号を他の人に使わない。',
            ].join(''),
        {
          分析: analysis,
          方針: flow.strategy,
          業務設計: flow.design,
          事実照合計画: flow.jobs.map((p) =>
            p.instructions.length ? p.factCheck : jobs[p.originals[0] - 1].factCheck,
          ),
          在籍者: team.movable,
          配置も工程も変えない元業務番号: team.unchanged,
          配置の対象: team.slots,
          本部の予約名: Object.values(headquartersNames),
        },
        team.schema,
        team.parse,
      )
      // Freeze the execution choices before the five seats see the motion.
      // A kept job retains its existing deployment and is not re-routed.
      for (const [i, plan] of value.plans.entries()) {
        if (!flow.jobs[i].instructions.length) continue
        const prior = plan.originals.map((n) => jobs[n - 1])
        const executionPlan = await proposeExecutionPlan(
          {
            id: '',
            brief: plan.title,
            rules: carry(prior, 'rules'),
            outcome: carry(prior, 'outcome'),
            steps: plan.steps,
            factCheck: plan.factCheck,
            model: prior[0].model,
            executionPlan: prior.length === 1 ? prior[0].executionPlan : undefined,
            approved: false,
            results: [],
            sources: prior.flatMap((j) => j.sources),
            discussion: [],
          },
          signal,
          JSON.stringify({
            週次再編: prior.map((j) => ({
              実行: j.results.length,
              失敗: j.failedRuns ?? 0,
              直近の確認: j.results[0]?.quality?.map((q) => [q.role, q.status]),
            })),
          }),
          async (mission, data, schema) =>
            (await request('業務デザイナー', mission, data, schema, (v) => v)).value,
        )
        if (executionPlan) plan.executionPlan = executionPlan
      }
      return { strategy: flow.strategy, design: flow.design, ...value }
    },
  })
}

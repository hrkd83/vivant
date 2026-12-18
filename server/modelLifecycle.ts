import { createHash, randomUUID } from 'node:crypto'
import {
  aiTextId,
  boardRoute,
  modelCatalog,
  modelPlugins,
  previousTextAnchor,
  roleCandidates,
  roleModel,
  setRoleBindings,
} from './ai-config.ts'
import { authorized, seats } from './boardPolicy.ts'
import { classifierId, routerId } from './decisionModels.ts'
import { businessDay } from './businessDay.ts'
import { definitions, versionedModel } from './modelCatalog.ts'
import { planModels, retirement } from './modelRegistry.ts'
import { modelBallot, probeModel } from './modelTrial.ts'
import {
  jobTitle,
  type BoardDecision,
  type ModelNotice,
  type ModelPlugin,
  type ModelReview,
  type ModelRole,
  type Session,
} from './schema.ts'
import type { openLedger } from './ledger.ts'
import { costScope } from './usage.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
const day = 86400000
const lead = 90
const uses: Record<ModelRole, string> = {
  board: '経営ボードの審議',
  text: 'ハヤトのテキスト・会話の記憶',
  voice: 'ハヤトの音声',
  decision: 'モデル・推論強度の選定',
  execution: '定例業務の共通実行',
  astra: '専門検討',
}
const needs: Record<string, string> = {
  board: '高い推論強度と構造化出力に対応する審議用モデル（Sol系）',
  astra: '深い推論と構造化出力に対応する専門検討用モデル（Astra系）',
  text: '日本語の対話と構造化出力に対応する低遅延のResponses APIモデル',
  voice: 'WebRTCとハヤトの音声に対応するリアルタイム音声モデル',
  execution: '構造化出力と中程度の推論に対応するResponses APIモデル',
  decision: '選択肢の判定に対応する分類モデルまたは構造化出力対応のResponses APIモデル',
  image: '同じ出力形式に対応する画像生成モデル',
  embedding: '再索引できる埋め込みモデル',
  'speech:tts': '音声合成サービス',
  'speech:stt': '音声認識サービス',
}
type Change = {
  role: ModelRole
  from: string
  to: string
  retirement: string
  binding: string
  key: string
}
type Finding = ModelNotice & { alternatives: Change[]; missing: Set<string> }

function fits(kind: string, plugin: ModelPlugin) {
  switch (kind) {
    case 'board':
      return plugin.kind === 'text' && plugin.id.endsWith('-sol')
    case 'astra':
      return plugin.kind === 'text' && plugin.id.endsWith('-astra')
    case 'execution':
      return plugin.kind === 'text'
    case 'decision':
      return plugin.kind === 'decision' || plugin.kind === 'text'
    default:
      return plugin.kind === kind
  }
}

function retirementInfo(state: Session, now: number) {
  const findings = new Map<string, Finding>()
  const permissions = new Map(
    state.modelGrants?.filter((g) => g.enabled && g.binding).map((g) => [g.id, g.binding!]),
  )
  const running = !state.setup || !!state.setup.completedAt
  const daily = state.assignments.find((j) => j.presetId === 'daily')
  const ready = !!(
    running &&
    state.narrative &&
    daily &&
    daily.approved &&
    !daily.candidate &&
    (!daily.lastReview || daily.lastReview.human) &&
    (daily.board ?? daily.presetApproval)?.charter === state.narrative.version &&
    boardRoute() &&
    authorized(daily)
  )
  function record(model: string, label: string, kind: string, candidates: () => string[]) {
    const date = retirement(model)
    if (!date || !Number.isFinite(Date.parse(date))) return
    const remaining = Math.ceil((Date.parse(date) - now) / day)
    if (remaining > lead) return
    const entry: Finding = findings.get(model) ?? {
      model,
      retirement: date,
      remaining,
      uses: [],
      candidates: [],
      missing: new Set(),
      status: 'pending',
      preparation: '',
      alternatives: [],
    }
    if (!entry.uses.includes(label)) entry.uses.push(label)
    const available = candidates().filter((id) => {
      const until = retirement(id)
      return id !== model && permissions.has(id) && (!until || Date.parse(until) > now + lead * day)
    })
    if (!available.length) entry.missing.add(kind)
    entry.candidates = [...new Set([...entry.candidates, ...available])]
    findings.set(model, entry)
    return { entry, available }
  }
  if (running)
    for (const role of Object.keys(uses) as ModelRole[]) {
      const from = roleModel(role)
      if (!from || !permissions.has(from)) continue
      const match = record(from, uses[role], role, () => roleCandidates(role))
      if (!match) continue
      const { entry, available } = match
      const attempts = state.modelAttempts?.[role]
      // Rejected configurations wait for a changed deployment or a new mandate.
      // Prefer an untried alternative to repeating a failed transport.
      for (const to of available) {
        const binding = permissions.get(to)!
        const key = createHash('sha256')
          .update(
            JSON.stringify([
              role,
              from,
              permissions.get(from),
              to,
              binding,
              entry.retirement,
              state.narrative?.version,
            ]),
          )
          .digest('hex')
        const past = state.modelReviews?.find((r) => r.key === key)
        if (past && past.status !== 'applied') entry.status = 'failed'
        if (
          past?.status === 'rejected' ||
          (attempts && businessDay(Date.parse(attempts.at)) >= businessDay(now))
        )
          continue
        entry.alternatives.push({ role, from, to, binding, retirement: entry.retirement, key })
      }
    }
  const pool = modelCatalog().filter((m) => m.status === 'ready')
  const classifiers = () => [...roleCandidates('decision'), roleModel('decision') ?? '']
  for (const job of state.assignments) {
    if (!job.approved || job.supersededBy?.length || (job.presetId && !running)) continue
    const defaultId =
      job.model === aiTextId ? (job.presetId && roleModel('execution')) || roleModel('text') : job.model
    const plan = job.executionPlan
    const choices = [...(plan?.steps ?? []), ...Object.values(plan?.quality ?? {})]
    for (const model of planModels(plan, defaultId)) {
      const kind = (versionedModel(model) ?? definitions.find((d) => d.id === model))?.kind ?? model
      const selecting = plan && routerId(plan.router) === model
      const classifying = choices.some((c) => c.decision && classifierId(c, plan?.router) === model)
      if (selecting || classifying) {
        record(
          model,
          jobTitle(job) +
            '（' +
            [selecting && '選定', classifying && '判定'].filter(Boolean).join('・') +
            '）',
          'decision',
          classifiers,
        )
      }
      if (!plan || choices.some((c) => c.model === model || c.tools?.some((t) => t.model === model))) {
        const role =
          !plan && job.model === aiTextId
            ? job.presetId && roleModel('execution')
              ? 'execution'
              : 'text'
            : undefined
        record(model, jobTitle(job), role ?? (kind === 'text' ? 'execution' : kind), () =>
          role ? roleCandidates(role) : pool.filter((m) => m.kind === kind).map((m) => m.id),
        )
      }
      const entry = findings.get(model)
      if (entry && (job.reviewError || job.lastReview?.status === 'held')) entry.status = 'failed'
    }
  }
  const list = [...findings.values()].sort((a, b) => a.remaining - b.remaining)
  let catalog: ModelPlugin[] | undefined
  for (const item of list) {
    if (item.missing.size || !ready || item.remaining <= 0) item.status = 'prepare'
    const steps = []
    if (item.remaining <= 0)
      steps.push('廃止日を過ぎています。対象の処理を再開する前に接続と承認を確認してください。')
    if (!ready) steps.push('日次会議の承認、ハヤトのテキストと審議・定例用の接続を確認してください。')
    if (item.missing.size) {
      catalog ??= modelPlugins(state.modelGrants ?? [])
      for (const kind of item.missing) {
        const possible = catalog.filter(
          (p) =>
            p.id !== item.model &&
            p.status !== 'enabled' &&
            !p.reason &&
            p.configurable &&
            fits(kind, p) &&
            (!p.retirement || Date.parse(p.retirement) > now + lead * day),
        )
        steps.push((needs[kind] ?? '同じ処理に対応するモデル') + 'を用意してください。')
        if (possible.length)
          steps.push(
            '台帳上の候補は' +
              possible
                .slice(0, 3)
                .map((p) => p.name)
                .join('、') +
              'です。配備可否を確認してください。',
          )
      }
      steps.push(
        '「外部接続」の「AIモデル」で候補を選び、配備先URLとデプロイメント名を登録し、Entra IDの権限またはAPIキーを設定して有効化してください。',
      )
    }
    if (item.status === 'failed') steps.push('試行結果と審議の指摘を確認してください。')
    if (item.remaining > 0) steps.push('共通設定は廃止90日前、業務ごとの計画は30日前から日次で見直します。')
    item.preparation = steps.join('')
  }
  return { list, daily, ready }
}

export function lifecycleView(state: Session, now = Date.now()) {
  const notices: ModelNotice[] = retirementInfo(state, now).list.map(
    ({ alternatives, missing, ...notice }) => notice,
  )
  const reviews = state.modelReviews?.map(({ key, ...r }) => r) ?? []
  return { notices, reviews }
}

function nextChange(state: Session, now: number) {
  if (state.active || state.concurrentChat || state.assignments.some((j) => j.boardQueue)) return
  const { list, ready, daily } = retirementInfo(state, now)
  if (!ready || !daily) return
  for (const item of list) {
    if (item.remaining <= 0 || !item.alternatives.length) continue
    const change =
      item.alternatives.find((c) => !state.modelReviews?.some((r) => r.key === c.key)) ??
      item.alternatives[0]
    return { change, target: daily.id }
  }
}

// One reservation per role and Japan business day. No inference is required
// to surface missing permissions, even when the incumbent board is offline.
export async function renewModel(db: DB, id: string, signal: AbortSignal, now = Date.now()) {
  const current = await db.read()
  const selected = current && nextChange(current.state, now)
  if (!current || !selected) return
  const { change, target } = selected
  const { role, from, to, binding, key } = change
  const at = new Date(now).toISOString()
  const title = uses[role] + '　' + from + ' → ' + to
  const reservation = await db.change(id, current.seq, (prev) => {
    const state = prev!
    state.modelAttempts = { ...state.modelAttempts, [role]: { key, at } }
    state.active = { action: 'modelRenewal', target, role: '経営ボード　' + title, id, since: at }
    return {
      state,
      event: { target, action: 'modelReview', actor: 'AI経営ボード', label: '廃止前の移行審議　' + title },
    }
  })
  const state = reservation.state
  const review: ModelReview = {
    role,
    from,
    to,
    at,
    key,
    status: 'failed',
    detail: '審議を完了できませんでした。審議用の接続と役員の稼働状況を確認してください。',
  }
  const rounds: BoardDecision[] = []
  let references: import('./schema.ts').BoardPolicy[] = []
  let anchor: string[] | undefined
  try {
    references = (await db.boardKnowledge()).policies.filter((p) => p.active)
    const ballot = async (stage: 'pre' | 'post') => {
      const result = await modelBallot({
        state,
        role,
        from,
        to,
        title,
        retirement: change.retirement,
        trial: review.trial,
        stage,
        signal,
        resolve: db.headquarters,
        references,
      })
      const yes =
        result.length === seats.length &&
        seats.every((seat) => result.some((x) => x.vote.role === seat && x.vote.approve))
      rounds.push({
        id: randomUUID(),
        at,
        stage,
        kind: 'improvement',
        fingerprint: key,
        status: yes ? 'approved' : 'held',
        votes: result.map((x) => x.vote),
        agents: result.map((x) => x.agent),
        charter: state.narrative!.version,
        connection: title,
        analysis: review.trial ?? '廃止予定 ' + change.retirement + '。合成データでの互換性確認を審議。',
        metrics: { runs: 0, failed: 0, turns: result.length, employees: result.length },
      })
      const votes = result.map(({ vote: v }) => ({
        seat: v.role,
        approve: v.approve,
        reason: v.reason,
        employeeId: v.employeeId,
        revision: v.revision,
      }))
      if (stage === 'pre') review.before = votes
      else review.after = votes
      if (!yes) {
        review.status = 'rejected'
        review.detail =
          (stage === 'pre' ? '試行前' : '試行後') +
          'に保留。' +
          votes
            .filter((v) => !v.approve)
            .map((v) => v.seat + '　' + v.reason)
            .join(' ／ ')
      }
      return yes
    }
    await costScope({ target, reference: id, phase: '日次審議' }, async () => {
      if (!(await ballot('pre'))) return
      review.detail = '候補の互換性を確認できません。配備名、認証、対応APIと応答形式を確認してください。'
      review.trial = await costScope({ phase: '試行' }, () => probeModel(role, to, signal))
      review.detail = '試行後の再審議を完了できませんでした。'
      if (!review.trial || !(await ballot('post'))) return
      for (const round of rounds)
        for (const vote of round.votes) {
          const actual = await db.headquarters(vote.role)
          if (actual.employeeId !== vote.employeeId || actual.agent.revision !== vote.revision)
            throw Error()
        }
      signal.throwIfAborted()
      if (role === 'text') {
        anchor = previousTextAnchor()
        if (!anchor) throw Error()
      }
      if (
        roleModel(role) !== from ||
        !roleCandidates(role).includes(to) ||
        retirement(from) !== change.retirement ||
        (retirement(to) && Date.parse(retirement(to)!) <= now + lead * day)
      )
        throw Error()
      review.status = 'applied'
      review.detail = '試行前後に役員5人が承認。' + review.trial
    })
  } catch {
    review.status = 'failed'
    if (signal.aborted) review.detail = '審議が中断されたため、現行の設定を維持しました。'
  }
  const result = await db.change(
    'finish:' + id,
    (s) => s.active?.id === id,
    (prev) => {
      const final = prev!
      delete final.active
      if (review.status === 'applied') {
        const grant = final.modelGrants?.find((g) => g.id === to && g.enabled)
        if (
          !grant ||
          grant.binding !== binding ||
          signal.aborted ||
          final.narrative?.version !== state.narrative?.version
        ) {
          review.status = 'failed'
          review.detail = '権限または審議条件が変わったため、変更を取りやめました。'
        } else
          final.roleBindings = {
            ...final.roleBindings,
            [role]: { model: to, binding, ...(anchor && { anchor }) },
          }
      }
      final.modelReviews = [review, ...(final.modelReviews ?? [])]
      const summary = title + '　' + review.detail
      return {
        state: final,
        event: { action: 'modelRenewal', actor: 'AI経営ボード', target, label: summary },
        ...(rounds.length && {
          minute: { id, target, title, at, kind: 'regular' as const, rounds, references, summary },
        }),
      }
    },
  )
  setRoleBindings(result.state.roleBindings)
  return result
}

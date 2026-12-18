import { aiTextId, boardRoute, organizationAccess } from './ai-config.ts'
import { check } from './platform.ts'
import { designDigest, reviewInterval, seats } from './boardPolicy.ts'
import { definitions, presetDesign, standardDesign } from './presetDesign.ts'
import type { Assignment, Command, Session } from './schema.ts'
import type { ResolveEmployee } from './agentTypes.ts'
import { generalId, linkAssignment } from './threads.ts'

const operations = {
  id: 'vivant-operations',
  title: 'Vivantの安定運用と継続改善',
  outcome: '最新の単価とモデル情報に基づき、業務の品質と費用を点検し、改善を継続する。',
}
const transparency = {
  id: 'vivant-transparency',
  title: '経営判断の背景と学びを社内に届ける',
  outcome: '経営ボードの考え方を共有し、一人ひとりが日々の仕事で判断の軸を持てるようにする。',
}

type Roster = NonNullable<Assignment['presetApproval']>['seats']

// Pin identities for authorship and independent advice. This is a roster,
// not a set of votes, a trial run or a decision by these employees.
export async function presetSeats(resolve: ResolveEmployee): Promise<Roster> {
  return Promise.all(
    seats.map(async (role) => {
      const { employeeId, agent } = await resolve(role)
      return { role, employeeId, revision: agent.revision }
    }),
  )
}

// Only an untouched factory draft from older installations can be upgraded.
// Any approval, pause, attempted review, customization or operational history
// must survive startup. Do not infer eligibility from approved=false alone.
function unsubmitted(job: Assignment) {
  if (job.approved || !job.presetId || job.results.length || (job.model && job.model !== aiTextId))
    return false
  const allowed = new Set([
    'id',
    'valueGroup',
    'approved',
    'model',
    'discussion',
    'results',
    ...Object.keys(presetDesign(job.presetId)),
  ])
  return Object.keys(job).every((k) => allowed.has(k))
}

export function ensurePresetAssignments(state: Session, roster: Roster = []): boolean {
  const model = organizationAccess().model
  const now = Date.now()
  let changed = false
  for (const { id } of definitions) {
    let job = state.assignments.find((item) => item.presetId === id)
    if (!job) {
      job = {
        id: crypto.randomUUID(),
        ...presetDesign(id),
        model: model ?? '',
        approved: false,
        discussion: [],
        results: [],
      }
      state.assignments.push(job)
      changed = true
    }
    if (unsubmitted(job)) {
      // One earlier version of the weekly design mentioned the number of
      // initial presets. Only update this exact variant of the factory draft.
      if (id === 'weekly') {
        const standard = presetDesign(id).sources[0]
        if (
          job.sources[0]?.scope === standard.scope.replace('定例業務は', '定例業務4件は') &&
          standardDesign({
            ...job,
            sources: job.sources.map((s, i) => (i === 0 ? { ...s, scope: standard.scope } : s)),
          })
        )
          job.sources[0].scope = standard.scope
      }
      if (standardDesign(job)) {
        job.model = model ?? ''
        job.approved = true
        job.presetApproval = {
          version: 1,
          at: new Date(now).toISOString(),
          fingerprint: designDigest(job),
          ...(state.narrative && { charter: state.narrative.version }),
          seats: structuredClone(roster),
        }
        job.nextReviewAt = new Date(now + reviewInterval).toISOString()
        changed = true
      }
    }
    // The very first operator permission may arrive after installation.
    // Never re-bind an existing approval if the organization endpoint changes.
    const grant = job.presetApproval
    if (
      grant &&
      job.approved &&
      !job.board &&
      !job.boardHistory?.length &&
      !job.boardQueue &&
      !job.candidate &&
      !job.lastReview &&
      !job.interruptedReview &&
      !job.boardError &&
      !job.reviewError &&
      !job.results.length &&
      standardDesign(job) &&
      grant.fingerprint === designDigest(job)
    ) {
      if (model && !job.model) {
        job.model = model
        grant.fingerprint = designDigest(job)
        job.nextReviewAt = new Date(now + reviewInterval).toISOString()
        changed = true
      }
      if (!grant.seats.length && roster.length) {
        grant.seats = structuredClone(roster)
        changed = true
      }
    }
    if (!job.valueGroup) {
      job.valueGroup = { ...(id === 'blog' ? transparency : operations) }
      changed = true
    }
    if (!state.threads?.some((t) => t.jobId === job.id)) {
      linkAssignment(state, { id: generalId, turns: state.chat }, job)
      changed = true
    }
  }
  return changed
}

export function guardPresetCommand(state: Session, cmd: Command) {
  if (!('target' in cmd) || typeof cmd.target !== 'string') return
  const target = cmd.target.trim()
  const linked = state.threads?.find((t) => t.id === target)?.jobId
  const job = state.assignments.find((j) => j.presetId && (j.id === target || j.id === linked))
  if (!job) return
  if (cmd.action !== 'chat' && cmd.action !== 'forget' && cmd.action !== 'archiveThread')
    check(!state.setup || state.setup.completedAt, '管理者の初期設定を完了してください。')
  switch (cmd.action) {
    case 'chat':
    case 'forget':
    case 'archiveThread':
    case 'reopen':
      return
    case 'humanDecision':
      check(!cmd.edit, '定例業務は設計を直接編集できません。再検討または見送りを選んでください。')
      return
    case 'approve':
    case 'reviewBoard':
    case 'trial':
    case 'run':
      check(
        job.model && job.model === organizationAccess().model && (!state.modelGrants || boardRoute()),
        '定例業務のテキストモデルと審議モデルの利用許可を確認してください。',
      )
      return
    default:
      check(false, '定例業務の削除や設計の直接変更はできません。業務改善の審議を利用してください。')
  }
}

import { isBoardRole } from './headquarters.ts'
import type { Assignment, BoardDecision, BoardMinute, BoardPolicy } from './schema.ts'

type Proposal = NonNullable<BoardDecision['policyProposal']>
export function proposedPolicy(value: unknown, policies: BoardPolicy[]): Proposal {
  const p = value as Proposal
  if (
    !p ||
    Object.keys(p).sort().join(' ') !== 'action principle role why' ||
    !isBoardRole(p.role) ||
    !['keep', 'adopt', 'revise', 'retire'].includes(p.action) ||
    typeof p.principle !== 'string' ||
    typeof p.why !== 'string' ||
    !p.why.trim() ||
    /https?:|@|[\u0000\p{Cs}]/iu.test(p.principle) ||
    /https?:|@|[\u0000\p{Cs}]/iu.test(p.why)
  )
    throw Error('方針案を確認できません。')
  const current = policies.find((x) => x.role === p.role && x.active)
  if (p.action === 'keep') return { ...p, principle: current?.principle ?? '' }
  if (
    (p.action === 'adopt') === !!current ||
    (p.action !== 'retire' && (!p.principle.trim() || p.principle === current?.principle))
  )
    throw Error('経営方針の版を確認してください。')
  return p.action === 'retire' ? { ...p, principle: current!.principle } : p
}

// Deliberations are preserved independently of a conversation's summaries.
// Human exceptions never become policy. Even unanimous approval of an
// assignment does not constitute approval of a reusable principle.
export function minutes(
  id: string,
  job: Assignment,
  rounds: BoardDecision[],
  references: BoardPolicy[],
  kind: BoardMinute['kind'],
): Omit<BoardMinute, 'seq'> {
  const last = rounds.at(-1)!
  const at = kind === 'human' ? last.human!.at : last.at
  const p = last.policyProposal
  const motion = last.stage !== 'pre' && kind === 'regular' && p && p.action !== 'keep'
  const previous = references.find((x) => x.role === p?.role)
  const policy: BoardPolicy | undefined =
    motion && p && last.status === 'approved' && last.votes.every((v) => v.supportPolicy === true)
      ? {
          role: p.role,
          version: (previous?.version ?? 0) + 1,
          principle: p.principle,
          why: p.why,
          active: p.action !== 'retire',
          meeting: id,
          at,
        }
      : undefined
  const decision =
    kind === 'human'
      ? last.stage
        ? last.human?.edit
          ? '人が設計の修正を選択。修正後の再申請待ち。切り替えなし'
          : last.human?.accept
            ? '人が再検討を依頼。切り替えなし'
            : '人が見送り。切り替えなし'
        : last.human?.accept
          ? '人間が例外として運用を許可'
          : '人間が運用を見送り'
      : kind === 'regular' && job.improvementFollowUp
        ? '現行版の継続を全員で承認。改善案は適用せず、次の品質確認済み実績で再点検'
        : last.status === 'held'
          ? 'リスクと対策を整理し、人間に判断を依頼'
          : last.stage === 'pre'
            ? '隔離試行のみ承認。運用は未変更'
            : last.stage === 'post'
              ? '隔離試行に合格し、全員が運用切り替えを承認'
              : last.kind === 'improvement'
                ? '改善案を全員で承認'
                : kind === 'regular'
                  ? '運用継続を全員で承認'
                  : '運用開始を全員で承認'
  const changes = rounds
    .map((r) => r.votes.filter((v) => v.approve).length + '/' + r.votes.length)
    .join(' → ')
  const result = policy
    ? policy.role + 'の方針を' + (!policy.active ? '撤回' : previous?.active ? '改定' : '採択') + '。'
    : motion
      ? '方針変更は未採択。'
      : ''
  const summary =
    (kind === 'human'
      ? ''
      : '賛成 ' +
        changes +
        '。' +
        (last.redesignStopped ? '再設計が審議済みの案と同じため再投票を停止。' : '')) +
    decision +
    '。' +
    result
  return {
    id,
    at,
    title: (job.title ?? job.brief).slice(0, 140),
    target: job.id,
    kind,
    rounds,
    references,
    summary,
    ...(policy && { policy }),
  }
}

// No transcript, employee identifier, raw artifact, or free-form human reason
// crosses into the next meeting. A redacted same-job history informs reviews.
export function precedents(prior: BoardMinute[]) {
  return prior.map((m) => {
    const last = m.rounds.at(-1)!
    return {
      時刻: m.at,
      結論: m.summary,
      実績: last.metrics,
      前回決議以降: last.period,
      論点: last.analysis,
      改善経緯: m.rounds.map((r) => ({
        種別: r.kind,
        段階: r.stage,
        試行合格: r.trial?.passed,
        指示: r.directives,
        保留: r.risks,
      })),
      例外: m.kind === 'human' ? 'この案件限りの人間判断。承認の前例にしない' : undefined,
    }
  })
}

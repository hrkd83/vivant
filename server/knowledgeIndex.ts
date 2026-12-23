import { createHash } from 'node:crypto'
import { boardNames } from './headquarters.ts'
import type { boardMemory } from './boardMemory.ts'
import type { BoardMinute } from './schema.ts'

export type KnowledgeIndexDocument = {
  id: string
  organization: string
  scope: string
  seq: string
  version: string
  title: string
  content: string
}

export function knowledgeHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

const seats = Object.keys(boardNames)
const validId = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const clean = (text: string, limit: number) =>
  typeof text === 'string' && text.trim() && text.length <= limit && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text)

// An initial vote grants permission to try a design only. Individual human
// overrides and cross-job decisions have different disclosure rules.
export function approvedKnowledgeDocument(
  organization: string,
  scope: string,
  minute: BoardMinute,
  titles?: ReadonlyMap<string, string | undefined>,
): KnowledgeIndexDocument | undefined {
  const last = minute.rounds?.at(-1)
  // Older minutes can use a private request as their title. Only publish a
  // title still matching the registered job name in automatic mode.
  const heading = titles && titles.get(scope) !== minute.title ? '業務の決裁記録' : minute.title
  if (
    !validId(organization) ||
    !validId(scope) ||
    minute.target !== scope ||
    !Number.isSafeInteger(minute.seq) ||
    minute.seq <= 0 ||
    !minute.id ||
    !clean(heading, 140) ||
    !clean(minute.summary, 1000) ||
    (minute.kind !== 'launch' && minute.kind !== 'regular') ||
    minute.portfolio ||
    minute.rounds.some((round) => round.portfolio || round.human) ||
    !last?.id ||
    last.status !== 'approved' ||
    !(
      (last.stage === 'post' && last.trial?.passed === true) ||
      (last.stage === 'monitor' && minute.kind === 'regular' && !last.trial)
    ) ||
    !Array.isArray(last.votes) ||
    last.votes.length !== seats.length ||
    !seats.every((role) => last.votes.some((vote) => vote?.role === role && vote.approve === true))
  )
    return
  const seq = String(minute.seq)
  const id = knowledgeHash(['vivant.board.v1', organization, seq])
  const title = heading.trim()
  const content = minute.summary.trim()
  const version = knowledgeHash([
    id,
    scope,
    minute.id,
    last.id,
    last.fingerprint,
    last.charter,
    title,
    content,
  ])
  return { id, organization, scope, seq, version, title, content }
}

type Selection = {
  organization: string
  scopes: string[]
  allow?: number[]
  through?: number
  titles?: ReadonlyMap<string, string | undefined>
  completeSnapshot?: boolean
}

// Explicit lists skip gaps. The managed index can instead walk every visible
// page through a ledger revision, using the same visibility rules as the board.
export async function approvedKnowledgeDocuments(
  db: Pick<ReturnType<typeof boardMemory>, 'boardKnowledge'>,
  { organization, scopes, allow, through = 2 ** 31 - 1, titles, completeSnapshot }: Selection,
) {
  if (
    !validId(organization) ||
    !scopes.every(validId) ||
    !Number.isSafeInteger(through) ||
    through < 0 ||
    through >= 2 ** 31 ||
    (allow !== undefined &&
      (!Array.isArray(allow) || !allow.every((n) => Number.isSafeInteger(n) && n > 0 && n < 2 ** 31)))
  )
    throw Error('索引化する業務と記録番号を確認してください。')
  const permitted = allow && new Set(allow.filter((n) => n <= through))
  const targets = new Set(scopes)
  const pending = permitted && [...permitted].sort((a, b) => a - b)
  const result: KnowledgeIndexDocument[] = []
  let expected: number | undefined
  let scanned = 0
  let before = through + 1
  while (targets.size && before > 1 && (!pending || pending.length)) {
    if (pending) before = pending.at(-1)! + 1
    const { minutes, total } = await db.boardKnowledge(before)
    if (!Array.isArray(minutes) || !Number.isSafeInteger(total) || total < minutes.length)
      throw Error('議事録の件数を確認できません。')
    // Only the sync job pins a complete, immutable snapshot. Ordinary lookups
    // can have a lower historical cutoff or a sparse set of approved numbers.
    if (completeSnapshot && !permitted) {
      expected ??= total
      scanned += minutes.length
      if (total !== expected || scanned > expected) throw Error('議事録の件数が一致しません。')
    }
    if (!minutes.length) break
    for (const item of minutes) {
      if (!Number.isSafeInteger(item.seq) || item.seq <= 0 || item.seq >= before)
        throw Error('議事録の並び順を確認できません。')
      before = item.seq
      if ((permitted && !permitted.has(item.seq)) || !targets.has(item.target)) continue
      const doc = approvedKnowledgeDocument(organization, item.target, item, titles)
      if (doc) result.push(doc)
    }
    while (pending?.length && pending.at(-1)! >= before) pending.pop()
    if (scanned === expected) break
  }
  if (expected !== undefined && scanned !== expected) throw Error('議事録の一部が欠けています。')
  return result
}

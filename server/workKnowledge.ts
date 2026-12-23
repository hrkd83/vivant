import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { completeBoard, qualityPassed } from './boardPolicy.ts'
import { knowledgeHash, type KnowledgeIndexDocument } from './knowledgeIndex.ts'
import { limits } from './limits.ts'
import type { Assignment, Result, Step } from './schema.ts'

const identifier = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const resultKey = /^result-[1-9]\d{12}$/
const historyLimit = 3
const excerptLength = 240

export function workKnowledgeId(organization: string, scope: string, seq: string): string | undefined {
  if (
    !identifier(organization) ||
    !identifier(scope) ||
    typeof seq !== 'string' ||
    (seq !== 'procedure' && !resultKey.test(seq))
  )
    return
  return knowledgeHash(['vivant.work.v1', organization, scope, seq])
}

// Normal operation stores UTC ISO strings. Reject normalized invalid dates
// and timestamps that cannot be represented by a canonical result key.
function timestamp(at: string) {
  if (typeof at !== 'string') return
  const value = Date.parse(at)
  if (!resultKey.test('result-' + value)) return
  const iso = new Date(value).toISOString()
  return iso === at || iso.replace('.000Z', 'Z') === at ? value : undefined
}

export function workKnowledgeSource(doc: KnowledgeIndexDocument): string {
  if (doc.seq === 'procedure') return 'Foundry IQ・業務手順'
  if (!resultKey.test(doc.seq)) throw Error('成果物の記録時刻を確認できません。')
  const jst = new Date(Number(doc.seq.slice(7)) + 9 * 60 * 60 * 1000).toISOString()
  return 'Foundry IQ・成果物 ' + jst.slice(0, 10).replaceAll('-', '/') + ' ' + jst.slice(11, 23) + ' JST'
}

// A conservative second line of defence after field selection. Never turn a
// URL, serialized object, contact detail or credentials into search text.
function safeLine(text: string) {
  const normalized = text.normalize('NFKC')
  return (
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>@{}\\]|:\/\/|www\.|data:|file:/iu.test(normalized) &&
    !/機密|社外秘|非公開|秘密|パス(?:ワード|コード)|暗証番号|認証情報|トークン|アクセスキー|api[ _-]?key|bearer|password|secret|token|private[ _-]?key/iu.test(
      normalized,
    ) &&
    !/(?:\d[ .()-]*){9,}|[\w+/=-]{32,}/u.test(normalized)
  )
}

function label(value: string | undefined, limit: number) {
  if (typeof value !== 'string' || value.length > limit || !safeLine(value)) return
  return value.trim() || undefined
}

function procedure(steps: Step[]) {
  if (!Array.isArray(steps) || !steps.length || steps.length > limits.workflow.steps) return
  const lines = []
  for (const [i, step] of steps.entries()) {
    const role = label(step?.role, limits.workflow.roleLength)
    if (!role || typeof step.instruction !== 'string' || !step.instruction.trim()) return
    // compileSteps stores the task heading before the duty. Step.name is
    // a person's name. For unstructured instructions expose just the role.
    const [first, duty] = step.instruction.split(/\r?\n/, 2)
    const heading = duty?.startsWith('責務　') && label(first, 48)
    lines.push(String(i + 1) + '．' + (heading && heading !== role ? heading + '（' + role + '）' : role))
  }
  return lines.join(' → ')
}

const segmenter = new Intl.Segmenter('ja', { granularity: 'word' })
function excerpt(output: string) {
  // Inspect at most 24 lines. A line is checked before cutting it so that a
  // truncated token is not accidentally exposed.
  const text = output.trim()
  for (const raw of text.split(/\r?\n/, 24)) {
    const line = raw.trim()
    if (!line || line.length > 4096 || !safeLine(line)) continue
    const sentence = line.split(/(?<=[。！？!?])/u, 1)[0]
    const characters = Array.from(sentence)
    if (characters.length > excerptLength) return characters.slice(0, excerptLength - 1).join('') + '…'
    if (sentence !== text) return sentence
    // A short single sentence would otherwise disclose the entire original.
    const words = new Set<string>()
    for (const { segment, isWordLike } of segmenter.segment(sentence)) {
      if (isWordLike && segment !== sentence && /^[\p{Letter}ー]{2,20}$/u.test(segment)) words.add(segment)
      if (words.size === 8) break
    }
    if (words.size) return 'キーワード　' + [...words].join('、')
  }
}

function reviewed(result: Result) {
  const history = result.qualityHistory
  if (
    !Array.isArray(result.steps) ||
    !Array.isArray(result.agents) ||
    !Array.isArray(history?.rounds) ||
    !Array.isArray(history.revisions)
  )
    return
  const final = result.steps.at(-1)
  const last = history.rounds.at(-1)
  const quality = result.quality
  if (
    typeof result.reference !== 'string' ||
    !result.reference.trim() ||
    result.priceReview ||
    result.blogAuthor ||
    result.advisory ||
    !final?.id ||
    final.assets?.length ||
    final.transcript !== undefined ||
    typeof final.output !== 'string' ||
    final.output.length > limits.messageBytes ||
    !Array.isArray(quality) ||
    !quality.length ||
    !quality.every((check) => check?.agent && !check.agent.trialPosting) ||
    history.stop !== 'passed' ||
    !last ||
    !isDeepStrictEqual(quality, last.checks) ||
    last.digest !== createHash('sha256').update(final.output).digest('hex') ||
    !qualityPassed(
      {
        quality,
        agents: quality.map((check) => check.agent),
        factCheck: result.factCheck,
        executionPlan: result.executionPlan,
      },
      [result],
    )
  )
    return
  const actors = [...result.agents, ...history.revisions]
  const author = actors.find((actor) => actor.id === final.id)
  if (
    !author?.employeeId ||
    author.role !== final.role ||
    !author.runtime?.sessionId ||
    author.state !== 'released' ||
    author.outcome !== 'completed' ||
    actors.some((actor) => actor.trialPosting) ||
    quality.some(
      ({ agent }) =>
        agent.employeeId === author.employeeId || agent.runtime?.sessionId === author.runtime?.sessionId,
    )
  )
    return
  const content = excerpt(final.output)
  if (content)
    return {
      content,
      revision: [
        result.reference,
        final.id,
        last.digest,
        quality.map(({ role, agent }) => [role, agent.id, agent.agent?.revision]),
      ],
    }
}

// Callers select the live assignment from state.assignments, excluding
// trashed threads. No trial, draft, prior design, or input is projected here.
export function workKnowledgeDocuments(organization: string, job: Assignment): KnowledgeIndexDocument[] {
  const scope = job?.id
  const id = workKnowledgeId(organization, scope, 'procedure')
  const board = job?.board
  if (
    !id ||
    job.approved !== true ||
    job.presetId ||
    job.presetApproval ||
    job.supersededBy ||
    job.predecessors ||
    job.portfolioMeeting ||
    job.boardError ||
    !board?.id ||
    !board.fingerprint ||
    board.status !== 'approved' ||
    board.human ||
    board.portfolio ||
    board.trial?.portfolioChecks ||
    !board.proposal ||
    !isDeepStrictEqual(board.proposal.steps, job.steps) ||
    !isDeepStrictEqual(board.proposal.factCheck, job.factCheck) ||
    !isDeepStrictEqual(board.proposal.executionPlan, job.executionPlan) ||
    (board.stage === 'post'
      ? board.trial?.passed !== true
      : !!board.trial || (board.stage !== undefined && board.stage !== 'monitor')) ||
    !Array.isArray(board.votes) ||
    !board.votes.every((vote) => vote?.approve === true && typeof vote.reason === 'string') ||
    !completeBoard(board)
  )
    return []
  const content = procedure(job.steps)
  if (!content) return []
  const title = label(job.title, limits.workflow.titleLength) ?? '委託業務'
  const version = knowledgeHash([
    id,
    board.id,
    board.fingerprint,
    board.charter,
    title,
    content,
    board.votes.map(({ role, revision }) => [role, revision]),
    job.steps.map(({ role, instruction }) => [role, instruction]),
  ])
  const docs: KnowledgeIndexDocument[] = [
    { id, organization, scope, seq: 'procedure', version, title: title + 'の業務手順', content },
  ]
  // Keys are stable across reorderings. Never choose one of multiple
  // committed editions with the same timestamp.
  if (!Array.isArray(job.results)) return docs
  const editions = new Map<number, Result | undefined>()
  for (const result of job.results) {
    const at = timestamp(result?.at)
    if (at === undefined) continue
    editions.set(at, editions.has(at) ? undefined : result)
    if (editions.size > historyLimit) editions.delete(Math.min(...editions.keys()))
  }
  for (const at of [...editions.keys()].sort((a, b) => b - a)) {
    const result = editions.get(at)
    const edition = result && reviewed(result)
    if (!edition) continue
    const seq = 'result-' + at
    const key = workKnowledgeId(organization, scope, seq)!
    docs.push({
      id: key,
      organization,
      scope,
      seq,
      version: knowledgeHash([key, version, edition.revision, edition.content]),
      title: title + 'の成果物（抜粋）',
      content: edition.content,
    })
  }
  return docs
}

import {
  indexMinute,
  initializeDecisionKnowledge,
  recallDecisions,
  type Recall,
} from './decisionKnowledge.ts'
import { Conflict } from './conflict.ts'
import { boardNames, isBoardRole } from './headquarters.ts'
import { registeredPost } from './hostedRegistry.ts'
import type { Database, Query } from './ledger.ts'
import type { BoardKnowledge, BoardMinute, BoardPolicy, Session } from './schema.ts'

type Minute = Omit<BoardMinute, 'seq'>
const roles = Object.keys(boardNames)

// A policy version is part of its originating minute. It therefore cannot be
// committed without the votes or drift from the meeting that approved it.
export async function initializeBoardMemory(query: Query) {
  const consent = roles.map((role) => ({ role, approve: true, supportPolicy: true }))
  await query(`CREATE TABLE IF NOT EXISTS vivant_board_minutes (
    seq integer PRIMARY KEY REFERENCES vivant_platform_events(seq),
    minute jsonb NOT NULL CHECK (jsonb_typeof(minute) = 'object'),
    meeting text GENERATED ALWAYS AS (minute->>'id') STORED NOT NULL UNIQUE,
    target text GENERATED ALWAYS AS (minute->>'target') STORED NOT NULL,
    seat text GENERATED ALWAYS AS (minute#>>'{policy,role}') STORED,
    version integer GENERATED ALWAYS AS ((minute#>>'{policy,version}')::integer) STORED,
    predecessor integer GENERATED ALWAYS AS (
      CASE WHEN (minute#>>'{policy,version}')::integer > 1
      THEN (minute#>>'{policy,version}')::integer - 1 END
    ) STORED,
    UNIQUE (seat, version),
    FOREIGN KEY (seat, predecessor) REFERENCES vivant_board_minutes(seat, version),
    CHECK (NOT (minute ? 'policy') OR (
      seat IS NOT NULL AND version > 0 AND minute->>'kind' = 'regular'
      AND minute#>>'{policy,meeting}' = meeting
      AND minute#>>'{rounds,-1,status}' = 'approved'
      AND jsonb_array_length(minute#>'{rounds,-1,votes}') = ${roles.length}
      AND minute#>'{rounds,-1,votes}' @> '${JSON.stringify(consent)}'::jsonb
    ) IS TRUE)
  )`)
  await query(`CREATE INDEX IF NOT EXISTS vivant_board_by_job ON vivant_board_minutes(target,seq DESC)`)
  await initializeDecisionKnowledge(query)
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('議事録と役員の承認、方針の版を確認してください。')
}

// Called inside the ledger's snapshot lock, after the event was appended.
// Check identity and version again here, including after a concurrent change.
export async function appendMinute(query: Query, seq: number, target: string, minute: Minute) {
  check(minute.target === target && target && minute.id && minute.rounds.length)
  const policy = minute.policy
  if (policy) {
    const final = minute.rounds.at(-1)!
    const proposal = final.policyProposal
    check(
      minute.kind === 'regular' &&
        final.status === 'approved' &&
        final.votes.length === roles.length &&
        isBoardRole(policy.role) &&
        policy.meeting === minute.id &&
        proposal?.role === policy.role &&
        proposal.principle === policy.principle &&
        proposal.why === policy.why &&
        policy.principle.trim() &&
        policy.why.trim() &&
        ['adopt', 'revise', 'retire'].includes(proposal.action) &&
        policy.active === (proposal.action !== 'retire'),
    )
    for (const role of roles) {
      const voter = final.votes.find((v) => v.role === role)
      const post = await registeredPost(query, 'platform', role)
      check(
        voter?.approve === true &&
          voter.supportPolicy === true &&
          voter.employeeId === post.id &&
          voter.revision === post.agent.revision &&
          voter.name === post.name,
      )
    }
    const { rows } = await query<{ policy: BoardPolicy }>(
      "SELECT minute->'policy' AS policy FROM vivant_board_minutes WHERE seat=$1 ORDER BY version DESC LIMIT 1",
      [policy.role],
    )
    const previous = rows[0]?.policy
    check(policy.version === (previous?.version ?? 0) + 1)
    check((proposal.action === 'adopt') === !previous?.active)
    if (proposal.action === 'retire') check(previous?.principle === policy.principle)
    if (proposal.action === 'revise') check(previous?.principle !== policy.principle)
  }
  await query('INSERT INTO vivant_board_minutes(seq,minute) VALUES ($1,$2::jsonb)', [
    seq,
    JSON.stringify(minute),
  ])
  await indexMinute(query, seq, minute)
}

// Only fixed SQL fragments appear here; user-provided IDs are bound as $1.
const jobRef = (column: '$1::text' | 't.assignment_id') =>
  `jsonb_build_array(jsonb_build_object('id',${column}))`
const hiddenJob = jobRef('t.assignment_id')
// A joint minute can quote a peer or an alternate plan throughout the votes.
// Hide the whole minute (including its use as precedent) if any of those jobs
// is trashed. A rejected or held successor may share an ID with a later adoption.
// Independently adopted policies still survive their originating job.
const visible = `NOT EXISTS (
  SELECT 1 FROM vivant_threads t WHERE t.trashed AND t.assignment_id IS NOT NULL AND (
    t.assignment_id=m.target OR (m.minute ? 'portfolio' AND (
      m.minute#>'{portfolio,before}' @> ${hiddenJob}
      OR m.minute#>'{portfolio,after}' @> ${hiddenJob}
      OR m.minute->'rounds' @> jsonb_build_array(jsonb_build_object('portfolio',
        jsonb_build_object('plans',${hiddenJob})))
    ))
  )
)`

export function boardMemory(db: Database) {
  return {
    organizationKnowledge(state: Session, options: Recall = {}) {
      return db.transaction((query) => recallDecisions(query, visible, state, options))
    },
    // A short vocabulary sample before retrieval, or exact hits afterwards.
    // Avoid counting all minutes and joining history/navigation per page.
    // The same visibility predicate applies to both reads. Eligibility is
    // checked again by approvedKnowledgeDocument before any projection.
    async knowledgeMinutes(options: { scopes: string[]; through: number; allow?: number[] }) {
      const { scopes, through, allow } = options
      if (!scopes.length || allow?.length === 0) return []
      check(Number.isSafeInteger(through) && through >= 0 && through < 2 ** 31)
      return db.transaction(async (query) => {
        const { rows } = await query<{ seq: number; minute: Minute }>(
          `SELECT m.seq, m.minute FROM vivant_board_minutes m
           WHERE m.seq <= $1 AND m.target = ANY($2::text[])
             ${allow ? 'AND m.seq = ANY($3::integer[])' : ''}
             AND m.minute->>'kind' IN ('launch','regular')
             AND NOT (m.minute ? 'portfolio')
             AND m.minute#>>'{rounds,-1,status}' = 'approved'
             AND m.minute#>>'{rounds,-1,stage}' IN ('post','monitor')
             AND ${visible}
           ORDER BY m.seq DESC LIMIT 24`,
          allow ? [through, scopes, allow] : [through, scopes],
        )
        return rows.map(({ seq, minute }) => ({ ...minute, seq }))
      })
    },
    async boardKnowledge(before?: number): Promise<BoardKnowledge> {
      if (before !== undefined) check(Number.isSafeInteger(before) && before > 0)
      return db.transaction(async (query) => {
        // One statement gives the count, page and latest versions from one
        // committed snapshot. Read the current policy even for older pages.
        const { rows } = await query<BoardKnowledge>(
          `
          WITH page AS (
            SELECT seq, minute FROM vivant_board_minutes m
            WHERE ${visible} AND ($1::bigint IS NULL OR seq < $1)
            ORDER BY seq DESC LIMIT 20
          ), navigation AS (
            SELECT DISTINCT p.seq, m.seq AS related_seq, left(m.minute->>'title', 60) AS title,
              CASE WHEN m.seq < p.seq THEN
                CASE WHEN a.relation='resolves' THEN 'proposal' ELSE 'prior' END
              ELSE
                CASE WHEN b.relation='resolves' THEN 'decision' ELSE 'review' END
              END AS relation
            FROM page p
            JOIN vivant_knowledge_links a ON a.seq=p.seq AND a.kind='decision'
            JOIN vivant_knowledge_links b ON b.kind='decision' AND a.node=b.node
            JOIN vivant_board_minutes m ON m.seq=b.seq
            WHERE ${visible} AND (
              (m.seq<p.seq AND ((a.relation='resolves' AND b.relation='records')
                OR (a.relation='evaluates' AND b.relation IN ('records','resolves'))))
              OR (m.seq>p.seq AND ((b.relation='resolves' AND a.relation='records')
                OR (b.relation='evaluates' AND a.relation IN ('records','resolves'))))
            )
          ), links AS (
            SELECT seq, jsonb_agg(jsonb_build_object('seq',related_seq,'relation',relation,'title',title)
              ORDER BY related_seq) AS related FROM navigation GROUP BY seq
          ), current_policies AS (
            SELECT seat_order, p.policy
            FROM unnest($2::text[]) WITH ORDINALITY AS s(role,seat_order)
            JOIN LATERAL (
              SELECT minute->'policy' AS policy FROM vivant_board_minutes
              WHERE seat=s.role ORDER BY version DESC LIMIT 1
            ) p ON true
          )
          SELECT (SELECT count(*)::integer FROM vivant_board_minutes m WHERE ${visible}) AS total,
            COALESCE((SELECT jsonb_agg(minute || jsonb_strip_nulls(jsonb_build_object('seq',seq,'related',related))
              ORDER BY seq DESC) FROM page LEFT JOIN links USING(seq)), '[]'::jsonb) AS minutes,
            COALESCE((SELECT jsonb_agg(policy ORDER BY seat_order) FROM current_policies), '[]'::jsonb) AS policies`,
          [before ?? null, roles],
        )
        return rows[0]
      })
    },
    priorMinutes(target: string): Promise<BoardMinute[]> {
      return db.transaction(async (query) => {
        const { rows } = await query<{ seq: number; minute: Minute }>(
          `
          SELECT seq,minute FROM vivant_board_minutes m
          WHERE (m.target=$1 OR m.minute#>'{portfolio,before}' @> ${jobRef('$1::text')}
            OR (m.minute#>>'{portfolio,status}'='applied' AND m.minute#>'{portfolio,after}' @> ${jobRef('$1::text')}))
            AND ${visible} ORDER BY seq DESC LIMIT 3`,
          [target],
        )
        return rows.map(({ minute, seq }) => ({ ...minute, seq }))
      })
    },
  }
}

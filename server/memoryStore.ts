import { linkStream, lockOpenThread } from './threadStore.ts'
import type { Database, Query } from './ledger.ts'
import type { ThreadActivity } from './schema.ts'
import { interrupted } from './agentRuntime.ts'
import type {
  Handoff,
  HandoffCursor,
  MemoryEntry,
  MemoryRecord,
  MemorySummary,
  TeamDesign,
} from './memoryTypes.ts'

import { Conflict } from './conflict.ts'
export { Conflict }

export async function initializeMemory(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_platform_memory (
    scope text PRIMARY KEY,
    epoch integer NOT NULL DEFAULT 0 CHECK (epoch >= 0),
    summary jsonb
  )`)
  await query('ALTER TABLE vivant_platform_memory ADD COLUMN IF NOT EXISTS handoff jsonb')
  await query(`CREATE TABLE IF NOT EXISTS vivant_platform_messages (
    scope text NOT NULL REFERENCES vivant_platform_memory(scope),
    id bigint GENERATED ALWAYS AS IDENTITY (MAXVALUE 9007199254740991),
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    source text NOT NULL CHECK (source IN ('voice','text')),
    session_id text NOT NULL, position integer NOT NULL CHECK (position >= 0),
    role text NOT NULL CHECK (role IN ('user','assistant')), body text NOT NULL,
    PRIMARY KEY (scope, id), UNIQUE (scope, session_id, position)
  )`)
  await query(`ALTER TABLE vivant_platform_messages ADD COLUMN IF NOT EXISTS advice text
    CHECK (advice IS NULL OR (source = 'text' AND role = 'assistant'))`)
  await query(`CREATE INDEX IF NOT EXISTS vivant_messages_first_text
    ON vivant_platform_messages (scope, id) WHERE source = 'text' AND role = 'user'`)
}

// Keep the generation row even after clearing. Its lock serializes writers only within this scope.
async function head(query: Query, scope: string, epoch?: number, write = false) {
  if (write)
    await query('INSERT INTO vivant_platform_memory (scope) VALUES ($1) ON CONFLICT DO NOTHING', [scope])
  const { rows } = await query<{
    epoch: number
    summary: MemorySummary | null
    handoff: HandoffCursor | null
  }>(
    `SELECT epoch, summary, handoff FROM vivant_platform_memory WHERE scope = $1 FOR ${write ? 'UPDATE' : 'SHARE'}`,
    [scope],
  )
  if (epoch !== undefined && (rows[0]?.epoch ?? 0) !== epoch)
    throw new Conflict('会話履歴が消去されました。最新の状態を確認してください。')
  return rows[0]
}

export async function appendInTx(query: Query, scope: string, epoch: number, entries: MemoryEntry[]) {
  await lockOpenThread(query, scope)
  const state = await head(query, scope, epoch, true)
  await linkStream(query, scope)
  for (const entry of entries) {
    const args = [
      scope,
      entry.session,
      entry.index,
      entry.source,
      entry.role,
      entry.text,
      entry.advice ?? null,
    ]
    const saved = await query<{ id: number }>(
      `INSERT INTO vivant_platform_messages (scope, session_id, position, source, role, body, advice)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (scope, session_id, position) DO NOTHING RETURNING id::float8 AS id`,
      args,
    )
    if (saved.rows.length && entry.role === 'user' && !state.handoff) {
      // An upgrade must not start a job based on old conversations. Begin with
      // the first newly committed user message, even on an existing installation.
      state.handoff = { through: saved.rows[0].id - 1 }
      await writeHandoff(query, scope, state.handoff)
    } else if (!saved.rows.length) {
      const existing = await query(
        `SELECT 1 FROM vivant_platform_messages WHERE scope = $1 AND session_id = $2 AND position = $3
         AND source = $4 AND role = $5 AND body = $6 AND advice IS NOT DISTINCT FROM $7`,
        args,
      )
      if (!existing.rows.length) throw new Conflict('同じ発言番号に異なる内容が届きました。')
    }
  }
}

export async function clearInTx(query: Query, scope: string, epoch: number) {
  await head(query, scope, epoch, true)
  await query('DELETE FROM vivant_platform_messages WHERE scope = $1', [scope])
  await query(
    'UPDATE vivant_platform_memory SET epoch = epoch + 1, summary = NULL, handoff = NULL WHERE scope = $1',
    [scope],
  )
  return epoch + 1
}

// pg returns bigint as strings. The identity is capped at Number.MAX_SAFE_INTEGER.
const messages = `SELECT m.id::float8 AS id,
  to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
  source, session_id AS session, position AS "index", role, body AS text, advice
  FROM vivant_platform_messages m WHERE scope = $1`

async function messageRows(query: Query, clause: string, args: unknown[]): Promise<MemoryRecord[]> {
  const { rows } = await query<Omit<MemoryRecord, 'advice'> & { advice: string | null }>(
    messages + ' ' + clause,
    args,
  )
  return rows.map(({ advice, ...row }) => (advice ? { ...row, advice } : row))
}

type Page = {
  epoch: number
  entries: MemoryRecord[]
  summary?: MemorySummary
  hasMore: boolean
  handoff?: Handoff
  design?: TeamDesign
  updatedBy?: number
  pendingHandoff?: boolean
}

async function writeHandoff(query: Query, scope: string, value: HandoffCursor) {
  await query('UPDATE vivant_platform_memory SET handoff = $2::jsonb WHERE scope = $1', [
    scope,
    JSON.stringify(value),
  ])
}

// Voice messages do not increment the dashboard revision. Lock and check their
// cursor as part of the same transaction that writes the unapproved assignment.
export async function consumeHandoffInTx(
  query: Query,
  scope: string,
  epoch: number,
  through: number,
  designRevision?: number,
) {
  const state = await head(query, scope, epoch, true)
  const design = state.handoff?.design
  if (
    !state.handoff?.draft ||
    state.handoff.through !== through ||
    (design?.stage === 'ready'
      ? design.revision !== designRevision
      : designRevision !== undefined || (design && design.stage !== 'failed')) ||
    (
      await query(
        `SELECT 1 FROM vivant_platform_messages WHERE scope = $1 AND id > $2 AND role = 'user' LIMIT 1`,
        [scope, through],
      )
    ).rows.length
  )
    throw new Conflict('引き継ぎ要件が更新されました。最新の内容を確認してください。')
  await writeHandoff(query, scope, { through, boundary: through })
}

export function createMemoryStore(db: Database) {
  return {
    // Two indexed lookups per scope. Only a short title from a user's text
    // message can appear in navigation, never a transcript or an answer.
    threadActivity() {
      return db.transaction(async (query) => {
        const { rows } = await query<{
          thread_id: string
          model_id: string
          at: string
          draft: string | null
          first_id: number | null
          title: string | null
        }>(
          `SELECT r.thread_id,r.model_id, to_char(last.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
                  COALESCE(s.handoff #>> '{design,process,title}', s.handoff #>> '{draft,brief}') AS draft,
                  opening.first_id, opening.title
           FROM vivant_thread_streams r
           JOIN vivant_threads t ON t.thread_id = r.thread_id
           JOIN vivant_platform_memory s ON s.scope = r.scope
           CROSS JOIN LATERAL (SELECT id, at FROM vivant_platform_messages m
             WHERE m.scope=s.scope ORDER BY m.id DESC LIMIT 1) last
           LEFT JOIN LATERAL (
             SELECT m.id::float8 AS first_id,
                    left(btrim(regexp_replace(m.body, '[[:space:]　]+', ' ', 'g')), 40) AS title
             FROM vivant_platform_messages m
             WHERE m.scope=s.scope AND source = 'text' AND role = 'user' ORDER BY m.id LIMIT 1
           ) opening ON true
           WHERE NOT t.trashed
           ORDER BY last.at ASC, last.id ASC`,
        )
        const activity: Record<string, ThreadActivity> = Object.create(null)
        const first = new Map<string, number>()
        for (const row of rows) {
          const { thread_id: key, model_id: model } = row
          let firstText = activity[key]?.firstText
          if (
            key !== 'general' &&
            row.title &&
            row.first_id !== null &&
            row.first_id < (first.get(key) ?? Infinity)
          ) {
            first.set(key, row.first_id)
            firstText = row.title
          }
          activity[key] = {
            at: row.at,
            model,
            ...(row.draft && { draft: row.draft }),
            ...(firstText && { firstText }),
          }
        }
        return activity
      })
    },
    // Single-server recovery. Keep a completed process for an explicit retry,
    // but never replay an external request just because the server restarted.
    recoverDesigns() {
      return db.transaction(async (query) => {
        const { rows } = await query<{
          scope: string
          handoff: HandoffCursor
        }>(`SELECT scope, handoff FROM vivant_platform_memory
          WHERE handoff #>> '{design,stage}' IN ('process','team') FOR UPDATE`)
        for (const { scope, handoff } of rows) {
          const design = handoff.design!
          design.stage = 'failed'
          if (design.agents) design.agents = interrupted(design.agents)
          await writeHandoff(query, scope, handoff)
        }
      })
    },
    read(scope: string, limit = 50, before?: number): Promise<Page> {
      return db.transaction(async (query) => {
        const state = await head(query, scope)
        if (!state) return { epoch: 0, entries: [], hasMore: false }
        const rows = await messageRows(
          query,
          'AND ($2::bigint IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3',
          [scope, before ?? null, limit + 1],
        )
        const cursor = state.handoff
        return {
          epoch: state.epoch,
          entries: rows.slice(0, limit).reverse(),
          ...(state.summary && { summary: state.summary }),
          ...(cursor?.draft && {
            handoff: { ...cursor.draft, through: cursor.through },
            updatedBy: cursor.updatedBy,
            ...(cursor.design && { design: cursor.design }),
          }),
          ...(cursor &&
            rows.some((e) => e.role === 'user' && e.id > cursor.through) && { pendingHandoff: true }),
          hasMore: rows.length > limit,
        }
      })
    },

    handoffBatch(scope: string, epoch: number) {
      return db.transaction(async (query) => {
        const previous = (await head(query, scope, epoch))?.handoff
        if (!previous) return
        const recent = await messageRows(
          query,
          'AND m.id > $2 AND m.id <= $3 ORDER BY m.id DESC LIMIT 16',
          [scope, previous.boundary ?? 0, previous.through],
        )
        const entries = await messageRows(query, 'AND m.id > $2 ORDER BY m.id LIMIT 80', [
          scope,
          previous.through,
        ])
        if (!entries.length) return
        return { previous, recent: recent.reverse(), entries }
      })
    },

    saveHandoff(scope: string, epoch: number, previous: HandoffCursor, next: HandoffCursor) {
      return db.transaction(async (query) => {
        const state = await head(query, scope, epoch, true)
        if (
          state.handoff?.through !== previous.through ||
          state.handoff.boundary !== previous.boundary ||
          next.through <= previous.through
        )
          return false
        // A conversational aside can finish after either designer. Advancing
        // its message cursor must not rewind the independent design stages.
        if (next.design && next.design.revision === previous.design?.revision)
          next = { ...next, design: state.handoff.design }
        await writeHandoff(query, scope, next)
        return true
      })
    },

    saveDesign(scope: string, epoch: number, expected: TeamDesign['stage'], design: TeamDesign) {
      return db.transaction(async (query) => {
        const cursor = (await head(query, scope, epoch, true)).handoff
        if (
          !cursor?.draft ||
          cursor.design?.revision !== design.revision ||
          cursor.design.stage !== expected
        )
          return false
        await writeHandoff(query, scope, { ...cursor, design })
        return true
      })
    },

    after(scope: string, epoch: number, after: number, limit: number): Promise<MemoryRecord[]> {
      return db.transaction(async (query) => {
        if (!(await head(query, scope, epoch))) return []
        return messageRows(query, 'AND m.id > $2 ORDER BY m.id LIMIT $3', [scope, after, limit])
      })
    },

    append(scope: string, epoch: number, entries: MemoryEntry[]) {
      return db.transaction((query) => appendInTx(query, scope, epoch, entries))
    },

    saveSummary(scope: string, epoch: number, previousThrough: number, summary: MemorySummary) {
      return db.transaction(async (query) => {
        const state = await head(query, scope, epoch, true)
        if ((state.summary?.through ?? 0) !== previousThrough || summary.through <= previousThrough)
          return false
        const saved = await query(
          `UPDATE vivant_platform_memory SET summary = $2::jsonb WHERE scope = $1
           AND EXISTS (SELECT 1 FROM vivant_platform_messages WHERE scope = $1 AND id = $3)
           RETURNING epoch`,
          [scope, JSON.stringify(summary), summary.through],
        )
        return saved.rows.length === 1
      })
    },

    clear(scope: string, epoch: number) {
      return db.transaction((query) => clearInTx(query, scope, epoch))
    },
  }
}

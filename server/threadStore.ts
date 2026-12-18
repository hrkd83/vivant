import { isDeepStrictEqual } from 'node:util'
import { generalId, type Thread } from './threads.ts'
import type { Session } from './schema.ts'
import type { Query } from './ledger.ts'
import { Conflict } from './conflict.ts'

// The API still accepts a Session. Only the original, implicit general/job threads
// have no position. A linked job never acquires a second thread under its own ID.
function session(value: unknown): value is Session {
  return (
    !!value &&
    typeof value === 'object' &&
    'assignments' in value &&
    Array.isArray(value.assignments) &&
    'chat' in value &&
    Array.isArray(value.chat)
  )
}

function records(state: Session) {
  const meta = state.threads ?? []
  const closed = new Set(state.assignments.filter((job) => job.supersededBy).map((job) => job.id))
  const hidden = new Set(state.trash?.map(({ job }) => job.id))
  const linked = new Set(meta.map((t) => t.jobId))
  const explicit = new Set(meta.map((t) => t.id))
  const rows = meta.map((t, position) => ({
    thread_id: t.id,
    assignment_id: t.jobId,
    title: t.title,
    created_at: t.createdAt,
    archived: t.jobId && closed.has(t.jobId) ? true : t.archived,
    position: position as number | null,
    trashed: !!t.jobId && hidden.has(t.jobId),
    legacy_turns: t.discussion,
  }))
  const implicit = [generalId, ...state.assignments.map((j) => j.id), ...hidden]
  for (const id of implicit) {
    if (!explicit.has(id) && !linked.has(id))
      rows.push({
        thread_id: id,
        assignment_id: id === generalId ? undefined : id,
        title: undefined,
        created_at: undefined,
        archived: closed.has(id) ? true : undefined,
        position: null,
        trashed: hidden.has(id),
        legacy_turns: undefined,
      })
  }
  return rows
}

export async function syncThreads(query: Query, state: unknown, previous?: unknown) {
  if (!session(state)) return
  const before = new Map(session(previous) ? records(previous).map((r) => [r.thread_id, r]) : [])
  const rows = records(state).filter((row) => !isDeepStrictEqual(before.get(row.thread_id), row))
  if (!rows.length) return
  await query(
    `INSERT INTO vivant_threads(thread_id,assignment_id,title,created_at,archived,position,trashed,legacy_turns)
    SELECT thread_id,assignment_id,title,created_at,archived,position,trashed,legacy_turns
    FROM jsonb_to_recordset($1::jsonb) AS t(thread_id text,assignment_id text,title text,created_at timestamptz,
      archived boolean,position integer,trashed boolean,legacy_turns jsonb)
    ON CONFLICT (thread_id) DO UPDATE SET assignment_id=excluded.assignment_id,title=excluded.title,
      created_at=excluded.created_at, archived=excluded.archived,position=excluded.position,
      trashed=excluded.trashed,legacy_turns=excluded.legacy_turns`,
    [JSON.stringify(rows)],
  )
}

export function withoutThreads<T>(state: T) {
  if (!session(state) || !state.threads?.length) return state
  const { threads: _, ...rest } = state
  return rest
}

// Call under the snapshot row lock, including on replay, so metadata and
// assignment links come from the same committed revision.
export async function restoreThreads(query: Query, state: unknown) {
  if (!session(state)) return
  const { rows } = await query<{ thread: Thread }>(`SELECT jsonb_strip_nulls(jsonb_build_object(
    'id',thread_id,'title',title,'archived',archived,
    'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'jobId',assignment_id,'discussion',legacy_turns)) AS thread
    FROM vivant_threads WHERE position IS NOT NULL ORDER BY position`)
  if (rows.length) state.threads = rows.map((r) => r.thread)
}

function stream(scope: string) {
  if (!scope.startsWith('["liaison",')) return
  const [, target, model] = JSON.parse(scope)
  return { id: target ?? generalId, model }
}

// A voice batch can race an archive or move-to-trash after the API's read.
// Serialize against that one thread, not every other voice session.
export async function lockOpenThread(query: Query, scope: string) {
  const key = stream(scope)
  if (!key) return
  const { rows } = await query<{ trashed: boolean; archived: boolean }>(
    'SELECT trashed,archived FROM vivant_threads WHERE thread_id=$1 FOR SHARE',
    [key.id],
  )
  if (!rows.length || rows[0].trashed || rows[0].archived)
    throw new Conflict('会話の状態が変わりました。最新のスレッドを確認してください。')
}

export async function linkStream(query: Query, scope: string) {
  const key = stream(scope)
  if (!key) return
  await query(
    `INSERT INTO vivant_thread_streams(scope,thread_id,model_id)
    SELECT $1,thread_id,$3 FROM vivant_threads WHERE thread_id=$2
    ON CONFLICT (scope) DO NOTHING`,
    [scope, key.id, key.model],
  )
}

export async function initializeThreads(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_threads(
    thread_id text PRIMARY KEY, assignment_id text UNIQUE, title text,
    created_at timestamptz, archived boolean, position integer, trashed boolean NOT NULL,
    legacy_turns jsonb CHECK (jsonb_typeof(legacy_turns)='array')
  )`)
  await query(
    `CREATE INDEX IF NOT EXISTS vivant_threads_order ON vivant_threads(position) WHERE position IS NOT NULL`,
  )
  await query(`CREATE TABLE IF NOT EXISTS vivant_thread_streams(
    scope text PRIMARY KEY REFERENCES vivant_platform_memory(scope),
    thread_id text NOT NULL REFERENCES vivant_threads(thread_id), model_id text NOT NULL,
    UNIQUE(thread_id,model_id)
  )`)
  // The general row and legacy migration commit together. A normal restart
  // must not rewrite the entire thread directory or its legacy transcripts.
  const general = await query(
    `INSERT INTO vivant_threads(thread_id,trashed) VALUES ('general',false)
     ON CONFLICT DO NOTHING RETURNING thread_id`,
  )
  const { rows } = await query<{ state: unknown }>(
    `SELECT state FROM vivant_platform_snapshot WHERE seq > 0 AND ($1::boolean OR state ? 'threads') FOR UPDATE`,
    [general.rows.length > 0],
  )
  const state = rows[0]?.state
  if (session(state)) {
    await syncThreads(query, state)
    await query(`UPDATE vivant_platform_snapshot SET state = state - 'threads' WHERE state ? 'threads'`)
  }
  const old = await query<{
    scope: string
  }>(`SELECT scope FROM vivant_platform_memory m WHERE scope LIKE '["liaison",%'
    AND NOT EXISTS(SELECT 1 FROM vivant_thread_streams a WHERE a.scope=m.scope)`)
  for (const { scope } of old.rows) await linkStream(query, scope)
}

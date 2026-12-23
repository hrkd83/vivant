import { setTimeout as delay } from 'node:timers/promises'
import { approvedKnowledgeDocuments } from './knowledgeIndex.ts'
import {
  provisionManagedKnowledge,
  syncManagedKnowledgeIndex,
  type ManagedKnowledge,
  type SearchTransport,
} from './knowledgeIndexSync.ts'
import type { KnowledgeSettings } from './knowledgeSettings.ts'
import type { Query } from './ledger.ts'
import type { Assignment } from './schema.ts'
import { workKnowledgeDocuments } from './workKnowledge.ts'

type Restrictions = Pick<KnowledgeSettings, 'scopes' | 'allow'>

type Runtime = {
  pinned: Query
  live: Query
  board: Parameters<typeof approvedKnowledgeDocuments>[0]
  transport: SearchTransport
  prepareLedger?: () => Promise<void>
  pause?: () => Promise<void>
}

type Job = { id: string; approved: boolean; closed: boolean; title: string | null }
type Snapshot = { seq: number; jobs: Job[] }

// The application initializes these tables under its schema lock. A scheduled
// job can start first. Never interpret a missing snapshot as an empty ledger.
async function ready(query: Query) {
  const tables = await query(`SELECT 1 WHERE to_regclass('vivant_platform_snapshot') IS NOT NULL
    AND to_regclass('vivant_knowledge_sync') IS NOT NULL
    AND to_regclass('vivant_board_minutes') IS NOT NULL
    AND to_regclass('vivant_threads') IS NOT NULL
    AND to_regclass('vivant_knowledge_links') IS NOT NULL`)
  if (!tables.rows.length) return false
  const snapshot = await query(`SELECT 1 FROM vivant_platform_snapshot WHERE singleton AND seq > 0
    AND jsonb_typeof(state->'assignments')='array'`)
  return snapshot.rows.length === 1
}

async function selection(query: Query, restrictions?: Restrictions) {
  // Read only the metadata used by the disclosure rules. A malformed list is
  // an error, since filtering it silently could withdraw valid documents.
  const { rows } = await query<Snapshot>(`SELECT seq,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', item->'id', 'approved', item->'approved',
        'closed', item ? 'supersededBy', 'title', item->'title')), '[]'::jsonb)
     FROM jsonb_array_elements(state->'assignments') AS item) AS jobs
    FROM vivant_platform_snapshot WHERE singleton AND seq > 0 AND jsonb_typeof(state->'assignments')='array'`)
  const current = rows[0]
  if (!current || !Array.isArray(current.jobs) || !Number.isSafeInteger(current.seq) || current.seq <= 0)
    throw Error('初期台帳がありません。')
  const seen = new Set<string>()
  const titles = new Map<string, string | undefined>()
  for (const job of current.jobs) {
    if (
      !job ||
      typeof job.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(job.id) ||
      seen.has(job.id) ||
      typeof job.approved !== 'boolean' ||
      typeof job.closed !== 'boolean' ||
      (job.title !== null && typeof job.title !== 'string')
    )
      throw Error('業務の状態が不明です。')
    seen.add(job.id)
    if (job.approved && !job.closed && (!restrictions || restrictions.scopes.includes(job.id)))
      titles.set(job.id, job.title ?? undefined)
  }
  return { scopes: [...titles.keys()], titles, allow: restrictions?.allow, through: current.seq }
}

export async function runManagedKnowledgeJob(
  target: ManagedKnowledge,
  restrictions: Restrictions | undefined,
  { pinned, live, board, transport, prepareLedger, pause = () => delay(3000) }: Runtime,
) {
  // This session is destroyed by the CLI on exit. The same lock also excludes
  // a concurrent manual apply. Only the lock holder can update the status.
  for (let attempt = 0; ; attempt++) {
    const lock = await pinned("SELECT pg_try_advisory_lock(hashtext('vivant.knowledge-index')) AS held")
    if (lock.rows[0]?.held === true) break
    if (attempt >= 20) throw Error('別の索引処理が実行中です。')
    await pause()
  }
  let initialized = await ready(pinned)
  if (!initialized && prepareLedger) {
    await prepareLedger()
    initialized = await ready(pinned)
  }
  for (let attempt = 0; !initialized && attempt < 5; attempt++) {
    await pause()
    initialized = await ready(pinned)
  }
  if (!initialized) {
    const status = await pinned("SELECT 1 WHERE to_regclass('vivant_knowledge_sync') IS NOT NULL")
    if (!status.rows.length) throw Error('台帳の初期設定を確認してください。')
  }
  const { organization } = target
  // Commit progress independently of the read-only ledger transaction. Keep
  // the last successful counts visible even after a failed run.
  const start = await live<{ stamp: string }>(
    `INSERT INTO vivant_knowledge_sync (organization, state, started_at) VALUES ($1, 'running', clock_timestamp())
     ON CONFLICT (organization) DO UPDATE
     SET state='running', started_at=EXCLUDED.started_at, finished_at=NULL, error=NULL
     RETURNING started_at::text AS stamp`,
    [organization],
  )
  const stamp = start.rows[0]?.stamp
  if (!stamp) throw Error('同期状態を記録できません。')
  let message = '台帳の初期設定と決裁記録を確認してください。'
  try {
    if (!initialized) throw Error(message)
    await pinned('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const selected = await selection(pinned, restrictions)
    const documents = await approvedKnowledgeDocuments(board, {
      ...selected,
      organization,
      completeSnapshot: true,
    })
    // A policy listing specific minutes never grants access to procedures
    // or deliverables. Both queries run in the same repeatable read snapshot.
    if (!restrictions && selected.scopes.length) {
      const { rows } = await pinned<{ job: Assignment }>(
        `SELECT item - ARRAY['brief','discussion','sources','intakeQuestions'] AS job
         FROM vivant_platform_snapshot s,
              jsonb_array_elements(s.state->'assignments') AS item
         WHERE s.singleton AND item->>'id' = ANY($1::text[])
           AND NOT (item ? 'presetId') AND NOT (item ? 'supersededBy')
           AND NOT EXISTS (SELECT 1 FROM vivant_threads t WHERE t.trashed AND t.assignment_id=item->>'id')`,
        [selected.scopes],
      )
      for (const { job } of rows) documents.push(...workKnowledgeDocuments(organization, job))
    }
    const confirm = async () => {
      const latest = await live(
        `SELECT seq FROM vivant_platform_snapshot WHERE singleton AND EXISTS
         (SELECT 1 FROM vivant_knowledge_sync WHERE organization=$1 AND state='running' AND started_at=$2)`,
        [organization, stamp],
      )
      if (latest.rows[0]?.seq !== selected.through) {
        message = '同期中に台帳が更新されました。次回の同期で再確認します。'
        throw Error(message)
      }
    }
    const authorized: SearchTransport = {
      ...transport,
      authorize: async (signal) => {
        const token = await transport.authorize(signal)
        await confirm()
        return token
      },
    }
    message = '検索先の初期設定と同期用 ID の権限を確認してください。'
    await provisionManagedKnowledge(target, authorized)
    message = '検索への反映を完了できませんでした。次回の同期で差分を再確認します。'
    const result = await syncManagedKnowledgeIndex(target, selected, documents, authorized)
    await confirm()
    const recorded = await live(
      `UPDATE vivant_knowledge_sync SET state='succeeded', finished_at=now(), last_succeeded_at=now(),
       total=$3, uploaded=$4, deleted=$5, error=NULL WHERE organization=$1 AND started_at=$2 RETURNING 1`,
      [organization, stamp, result.total, result.uploaded, result.deleted],
    )
    if (!recorded.rows.length) throw Error(message)
    return result
  } catch {
    await live(
      `UPDATE vivant_knowledge_sync SET state='failed', finished_at=now(), error=$3
       WHERE organization=$1 AND started_at=$2 AND state='running'`,
      [organization, stamp, message],
    )
    throw Error(message)
  }
}

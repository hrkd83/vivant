import type { Database, Query } from './ledger.ts'

// Only the last attempt and the last successful sync time belong on the
// operations screen. There is no document, endpoint or credential in this row.
export type KnowledgeSyncStatus = {
  state: 'running' | 'succeeded' | 'failed'
  startedAt: string
  finishedAt: string | null
  lastSucceededAt: string | null
  total: number | null
  uploaded: number | null
  deleted: number | null
  error: string | null
}

export async function initializeKnowledgeSync(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_knowledge_sync (
    organization text PRIMARY KEY,
    state text NOT NULL CHECK (state IN ('running','succeeded','failed')),
    started_at timestamptz NOT NULL, finished_at timestamptz,
    last_succeeded_at timestamptz,
    total integer CHECK (total >= 0), uploaded integer CHECK (uploaded >= 0),
    deleted integer CHECK (deleted >= 0), error text
  )`)
}

export function readKnowledgeSyncStatus(
  db: Pick<Database, 'transaction'>,
  organization: string,
): Promise<KnowledgeSyncStatus | null> {
  return db.transaction(async (query) => {
    const { rows } = await query<{
      state: KnowledgeSyncStatus['state']
      started_at: Date
      finished_at: Date | null
      last_succeeded_at: Date | null
      total: number | null
      uploaded: number | null
      deleted: number | null
    }>(
      `SELECT state,started_at,finished_at,last_succeeded_at,total,uploaded,deleted
       FROM vivant_knowledge_sync WHERE organization=$1`,
      [organization],
    )
    const row = rows[0]
    if (!row) return null
    const success = row.state === 'succeeded'
    return {
      state: row.state,
      startedAt: row.started_at.toISOString(),
      finishedAt: row.finished_at?.toISOString() ?? null,
      lastSucceededAt: row.last_succeeded_at?.toISOString() ?? null,
      total: success ? row.total : null,
      uploaded: success ? row.uploaded : null,
      deleted: success ? row.deleted : null,
      error: row.state === 'failed' ? '同期ジョブの実行履歴とアクセス権を確認してください。' : null,
    }
  })
}

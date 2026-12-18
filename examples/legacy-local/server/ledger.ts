import { mkdir } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { Pool } from 'pg'

export type LogEvent = {
  seq: number
  at: string
  action: string
  target: string
  label: string
  actor: string
}

export type LedgerRecord<T> = { state: T; seq: number; events: LogEvent[] }
export class Conflict extends Error {}

type Snapshot<T> = { seq: number; state: T }
type Change<T> = (previous: T | null) => { state: T; event: Omit<LogEvent, 'seq' | 'at'> }
type Query = <Row extends Record<string, unknown>>(
  sql: string,
  args?: unknown[],
) => Promise<{ rows: Row[] }>
type Database = {
  transaction<R>(run: (query: Query) => Promise<R>): Promise<R>
  close(): Promise<void>
}

async function connect(dir: string, url?: string): Promise<Database> {
  if (!url) {
    if (dir !== 'memory://') await mkdir(dir, { recursive: true, mode: 0o700 })
    const db = new PGlite(dir)
    return {
      transaction: (run) => db.transaction((tx) => run((sql, args) => tx.query(sql, args))),
      close: () => db.close(),
    }
  }

  const pool = new Pool({ connectionString: url })
  return {
    async transaction(run) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
        const result = await run((sql, args) => client.query(sql, args))
        await client.query('COMMIT')
        return result
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    },
    close: () => pool.end(),
  }
}

// Table names are constants. Keep the original pair exclusively for the earlier exercise data.
const localTables = { snapshot: 'vivant_local_snapshot', events: 'vivant_local_events' } as const
const demoTables = { snapshot: 'vivant_snapshot', events: 'vivant_events' } as const
type Tables = typeof localTables | typeof demoTables

async function initialize(query: Query, tables: Tables) {
  await query(`CREATE TABLE IF NOT EXISTS ${tables.snapshot} (
    singleton boolean PRIMARY KEY CHECK (singleton),
    seq integer NOT NULL DEFAULT 0 CHECK (seq >= 0),
    state jsonb,
    CHECK ((seq = 0) = (state IS NULL))
  )`)
  await query(`CREATE TABLE IF NOT EXISTS ${tables.events} (
    seq integer PRIMARY KEY CHECK (seq > 0),
    request_id text UNIQUE NOT NULL,
    at timestamptz NOT NULL DEFAULT clock_timestamp(),
    action text NOT NULL, target text NOT NULL, label text NOT NULL, actor text NOT NULL
  )`)
  // 最初の更新も同じ行をロックできるよう、未作成の状態を連番 0 として用意する。
  await query(`INSERT INTO ${tables.snapshot} (singleton) VALUES (true) ON CONFLICT DO NOTHING`)
}

async function withEvents<T>(
  query: Query,
  tables: Tables,
  snapshot: Snapshot<T>,
): Promise<LedgerRecord<T>> {
  // 読み取り中に別の更新が確定しても、この版までの履歴だけを返す。
  const { rows } = await query<LogEvent>(
    `
    SELECT seq, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
           action, target, label, actor
    FROM ${tables.events} WHERE seq <= $1 ORDER BY seq DESC LIMIT 80`,
    [snapshot.seq],
  )
  return { ...snapshot, events: rows }
}

export async function openLedger<T>({ dir, url }: { dir: string; url?: string }) {
  const db = await connect(dir, url)
  try {
    await db.transaction(async (query) => {
      if (url) await query("SELECT pg_advisory_xact_lock(hashtext('vivant.schema'))")
      await initialize(query, localTables)
      await initialize(query, demoTables)
    })
  } catch (error) {
    await db.close()
    throw error
  }

  return { ...ledgerFor<T>(db, localTables), demo: ledgerFor<T>(db, demoTables), close: db.close }
}

function ledgerFor<T>(db: Database, tables: Tables) {
  function read(): Promise<LedgerRecord<T> | null> {
    return db.transaction(async (query) => {
      const { rows } = await query<Snapshot<T>>(`SELECT seq, state FROM ${tables.snapshot} WHERE seq > 0`)
      return rows[0] ? withEvents(query, tables, rows[0]) : null
    })
  }

  function change(requestId: string, expectedSeq: number, fn: Change<T>): Promise<LedgerRecord<T>> {
    return db.transaction(async (query) => {
      const { rows } = await query<Snapshot<T | null>>(
        `SELECT seq, state FROM ${tables.snapshot} FOR UPDATE`,
      )
      const current = rows[0]!
      // ロック待ち中に確定した再送も検出するため、取得後の別クエリで判定する。
      const prior = await query(`SELECT 1 FROM ${tables.events} WHERE request_id = $1`, [requestId])
      if (prior.rows.length) return withEvents(query, tables, current as Snapshot<T>)
      if (current.seq !== expectedSeq) {
        throw new Conflict('別の操作で更新されました。最新の状態を確認してください。')
      }

      const { state, event } = fn(current.state)
      const updated = await query<Snapshot<T>>(
        `
        UPDATE ${tables.snapshot} SET seq = seq + 1, state = $1::jsonb
        WHERE singleton RETURNING seq, state`,
        [JSON.stringify(state)],
      )
      const next = updated.rows[0]!
      await query(
        `
        INSERT INTO ${tables.events} (seq, request_id, action, target, label, actor)
        VALUES ($1, $2, $3, $4, $5, $6)`,
        [next.seq, requestId, event.action, event.target, event.label, event.actor],
      )
      return withEvents(query, tables, next)
    })
  }

  return { read, change }
}

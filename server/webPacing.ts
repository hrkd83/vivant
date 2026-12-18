import { createHash, randomUUID } from 'node:crypto'
import type { Database, Query } from './ledger.ts'

export async function initializeWebPacing(query: Query) {
  await query(`CREATE TABLE IF NOT EXISTS vivant_web_pacing (
    origin_hash text PRIMARY KEY,
    next_at timestamptz NOT NULL DEFAULT 'epoch',
    owner uuid,
    expires_at timestamptz NOT NULL DEFAULT '-infinity'
  )`)
}

// One owner per read, including robots and child pages. No transaction remains
// open over a network request. A crashed owner expires after the 60 s read
// budget plus a safety margin. Only the DB clock arbitrates between readers.
export function webPacing(db: Database) {
  return (url: URL) => {
    const key = createHash('sha256').update(url.origin).digest('hex')
    const owner = randomUUID()
    let held = false
    return {
      async claim() {
        const { rows } = await db.transaction((query) =>
          query<{ wait_ms: number }>(
            `INSERT INTO vivant_web_pacing AS p (origin_hash, owner, expires_at)
             VALUES ($1, $2, clock_timestamp() + interval '90 seconds')
             ON CONFLICT (origin_hash) DO UPDATE
             SET owner = EXCLUDED.owner, expires_at = clock_timestamp() + interval '90 seconds'
             WHERE p.owner IS NULL OR p.owner = EXCLUDED.owner OR p.expires_at <= clock_timestamp()
             RETURNING LEAST(60001, GREATEST(0,
               ceil(extract(epoch FROM (next_at - clock_timestamp())) * 1000)))::int AS wait_ms`,
            [key, owner],
          ),
        )
        held = !!rows.length
        return rows[0]?.wait_ms
      },
      async record(delay: number) {
        // Untrusted Retry-After / Crawl-delay values can exceed the timestamp range.
        const ms = Math.min(8_640_000_000_000_000, Math.ceil(delay))
        // If the write fails, leave the lease in place until its timeout.
        held = false
        const { rows } = await db.transaction((query) =>
          query(
            `UPDATE vivant_web_pacing SET next_at = GREATEST(next_at,
               clock_timestamp() + $3::double precision * interval '1 millisecond')
             WHERE origin_hash = $1 AND owner = $2 RETURNING 1`,
            [key, owner, ms],
          ),
        )
        if (!rows.length) throw Error('Web取得権の有効期限を確認してください。')
        held = true
      },
      async release() {
        if (held)
          await db.transaction((query) =>
            query('UPDATE vivant_web_pacing SET owner = NULL WHERE origin_hash = $1 AND owner = $2', [
              key,
              owner,
            ]),
          )
      },
    }
  }
}

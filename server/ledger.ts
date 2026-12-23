import { initializePresets, presetStore, recordBlog, recordMeeting, writeFeed } from './presets.ts'
import { isListedModel } from './foundryCatalog.ts'
import { publishedPost, postedToday } from './blog.ts'
import { validAdvisory } from './advisory.ts'
import type { Publication } from './presetWork.ts'
import { initializeUsage, usageStore } from './usage.ts'
import { initializeWebPacing, webPacing } from './webPacing.ts'
import { mkdir } from 'node:fs/promises'
import { PGlite, type PGliteInterface } from '@electric-sql/pglite'
import { Pool, type PoolConfig, type PoolClient } from 'pg'
import { initializeThreads, restoreThreads, syncThreads, withoutThreads } from './threadStore.ts'
import { createHayato } from './hayatoRuntime.ts'
import { createHostedHayato, hostedTarget, runtimeFor } from './hostedHayato.ts'
import {
  bootstrap,
  createDirectory,
  initializeDirectory,
  retainNames,
  syncEmployees,
  transferEmployees,
  syncNames,
} from './directory.ts'
import { appendMinute, boardMemory, initializeBoardMemory } from './boardMemory.ts'
import { initializeKnowledgeSync, readKnowledgeSyncStatus } from './knowledgeSyncStatus.ts'
import { portfolioRoster, type PortfolioPreview } from './portfolioRoster.ts'
import type { Assignment, BoardMinute, Session } from './schema.ts'
import {
  appendInTx,
  clearInTx,
  consumeHandoffInTx,
  Conflict,
  createMemoryStore,
  initializeMemory,
} from './memoryStore.ts'
import type { MemoryEntry } from './memoryTypes.ts'

export { Conflict }
export class RuntimeBusy extends Error {}

export type LogEvent = {
  seq: number
  at: string
  action: string
  target: string
  label: string
  actor: string
}

export type LedgerRecord<T> = { state: T; seq: number; events: LogEvent[] }

type Snapshot<T> = { seq: number; state: T }
type Change<T> = (previous: T | null) => {
  serviceDiscovery?: Awaited<ReturnType<typeof import('./azureServiceCatalog.ts').fetchAzureServices>>
  pluginKey?: { id: string; cipher?: string }
  discovery?: Extract<Publication['feed'], { id: 'catalog' }>
  publication?: Publication
  teamChange?: Assignment
  teamChanges?: Assignment[]
  transfers?: import('./directory.ts').Transfer[]
  portfolioPreview?: PortfolioPreview
  minute?: Omit<BoardMinute, 'seq'>
  state: T
  event: Omit<LogEvent, 'seq' | 'at'>
  memory?: { scope: string; epoch: number; entry: MemoryEntry[] }
  clearMemory?: { scope: string; epoch: number }
  consumeHandoff?: { scope: string; epoch: number; through: number; designRevision?: number }
}
export type Query = <Row extends Record<string, unknown>>(
  sql: string,
  args?: unknown[],
) => Promise<{ rows: Row[] }>
export type Database = {
  transaction<R>(run: (query: Query) => Promise<R>): Promise<R>
  close(): Promise<void>
  fork?: () => Promise<Database>
}

function embedded(db: PGliteInterface): Database {
  return {
    transaction: (run) => db.transaction((tx) => run((sql, args) => tx.query(sql, args))),
    close: () => db.close(),
  }
}

async function connect(dir: string, url?: string, dedicatedPg?: PoolConfig): Promise<Database> {
  if (!url && !dedicatedPg) {
    if (dir !== 'memory://') await mkdir(dir, { recursive: true, mode: 0o700 })
    const db = new PGlite(dir)
    return {
      ...embedded(db),
      ...(dir === 'memory://' && { fork: async () => embedded(await db.clone()) }),
    }
  }

  const pool = new Pool(dedicatedPg ?? { connectionString: url })
  pool.on('error', () => console.error('台帳の待機接続が切れました。'))
  // Even a single-replica Container App can overlap revisions. Guard startup
  // recovery with a session lock. This prototype requires a stopped upgrade.
  let owner: PoolClient | undefined
  if (dedicatedPg) {
    try {
      owner = await pool.connect()
      owner.on('error', () => {
        console.error('実行管理用の接続が失われたため再起動します。')
        process.exit(1)
      })
      const guard = await owner.query("SELECT pg_try_advisory_lock(hashtext('vivant.runtime')) AS acquired")
      if (guard.rows[0]?.acquired !== true) throw new RuntimeBusy('別のVIVANTがこのDBを使用しています。')
    } catch (error) {
      owner?.release(true)
      await pool.end()
      throw error
    }
  }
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
    async close() {
      owner?.release(true)
      await pool.end()
    },
  }
}

// The prototype's local and exercise tables stay untouched.
const platformTables = { snapshot: 'vivant_platform_snapshot', events: 'vivant_platform_events' } as const
type Tables = typeof platformTables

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

export async function openLedger<T>({
  dir,
  url,
  dedicatedPg,
  hosted,
}: {
  dir: string
  url?: string
  dedicatedPg?: PoolConfig
  hosted?: ReturnType<typeof hostedTarget>
}) {
  const db = await connect(dir, url, dedicatedPg)
  let remote: Awaited<ReturnType<typeof runtimeFor>> | undefined
  try {
    await db.transaction(async (query) => {
      if (dedicatedPg) {
        const result = await query(`SELECT 1 WHERE current_database()='vivant' AND current_user='vivant_app'
          AND current_schema()='vivant' AND has_schema_privilege('vivant','CREATE')`)
        if (!result.rows.length) throw Error('専用DBの初期設定を確認してください。')
      }
      if (url || dedicatedPg) await query("SELECT pg_advisory_xact_lock(hashtext('vivant.schema'))")
      await initialize(query, platformTables)
      await initializeDirectory(query)
      await initializeMemory(query)
      await initializeThreads(query)
      await initializeBoardMemory(query)
      await initializeKnowledgeSync(query)
      await initializePresets(query)
      await query(
        'CREATE TABLE IF NOT EXISTS vivant_model_keys(model_id text PRIMARY KEY, cipher text NOT NULL)',
      )
      await query(`CREATE TABLE IF NOT EXISTS vivant_model_checks(
        model_id text PRIMARY KEY, ok boolean NOT NULL, checked_at timestamptz NOT NULL)`)
      await initializeUsage(query)
      await initializeWebPacing(query)
    })
    if (hosted) {
      if (!dedicatedPg) throw Error('Hosted Agent は専用の台帳が必要です。')
      remote = await runtimeFor(hosted, db)
    }
  } catch (error) {
    await db.close()
    throw error
  }

  const directory = createDirectory(db)
  const headquarters = Object.assign((role: string) => directory.binding('platform', role), {
    headquarters: true,
    specialists: remote?.specialists,
    workers: remote?.workers,
  })
  const memory = createMemoryStore(db)
  const resolve = () => directory.binding('platform', 'AIハヤト')
  const valid = async ({ scope, epoch }: { scope: string; epoch: number }) =>
    (await memory.read(scope, 1)).epoch === epoch
  const hayato = remote ? createHostedHayato(remote, resolve, valid) : createHayato(resolve, valid)
  return {
    ...ledgerFor<T>(db, platformTables),
    ...boardMemory(db),
    knowledgeSyncStatus: (organization: string) => readKnowledgeSyncStatus(db, organization),
    presets: presetStore(db),
    // Probes never change permission or workflow state. Store no provider
    // responses, request data, credentials or diagnostic strings.
    modelChecks: () =>
      db.transaction(async (q) => {
        const results = await q<{ model_id: string; ok: boolean; checked_at: Date }>(
          'SELECT model_id,ok,checked_at FROM vivant_model_checks',
        )
        return new Map(
          results.rows.map((r) => [r.model_id, { ok: r.ok, at: new Date(r.checked_at).toISOString() }]),
        )
      }),
    recordModelCheck: (id: string, ok: boolean, startedAtSeq: number) =>
      db.transaction(async (q) => {
        // Serialize against savePlugin, including a key rotation at the same URL.
        await q(`SELECT seq FROM ${platformTables.snapshot} FOR UPDATE`)
        const changed = await q(
          `SELECT 1 FROM ${platformTables.events} WHERE seq > $1 AND action='modelPlugin' AND target=$2 LIMIT 1`,
          [startedAtSeq, id],
        )
        if (changed.rows.length) return
        await q(
          `INSERT INTO vivant_model_checks(model_id,ok,checked_at) VALUES($1,$2,clock_timestamp())
         ON CONFLICT(model_id) DO UPDATE SET ok=excluded.ok, checked_at=excluded.checked_at`,
          [id, ok],
        )
      }),
    readPluginKey: (id: string) =>
      db.transaction(
        async (q) =>
          (await q<{ cipher: string }>('SELECT cipher FROM vivant_model_keys WHERE model_id=$1', [id]))
            .rows[0]?.cipher,
      ),
    usage: usageStore(db),
    webPacing: webPacing(db),
    directory,
    // Only the in-memory experiment can stage a roster on a private database
    // copy. No persistent connection or Hosted Agent capability is duplicated.
    async forkTrial() {
      if (!db.fork || remote) throw new Conflict('一時台帳だけが比較試行を作成できます。')
      const copy = await db.fork()
      return {
        ...ledgerFor<T>(copy, platformTables, true),
        directory: createDirectory(copy),
        close: () => copy.close(),
      }
    },
    headquarters,
    workers: remote?.workers,
    memory,
    hayato,
    async close() {
      await hayato.close()
      if (remote)
        await Promise.all([...remote.specialists.values(), ...remote.workers.values()].map((s) => s.manager.close()))
      await db.close()
    },
  }
}

function ledgerFor<T>(db: Database, tables: Tables, trial = false) {
  const roster = portfolioRoster(db)
  function read(): Promise<LedgerRecord<T> | null> {
    return db.transaction(async (query) => {
      const { rows } = await query<Snapshot<T>>(
        `SELECT seq, state FROM ${tables.snapshot} WHERE seq > 0 FOR SHARE`,
      )
      if (rows[0]) await restoreThreads(query, rows[0].state)
      return rows[0] ? withEvents(query, tables, rows[0]) : null
    })
  }

  // User actions require an exact version. A reserved operation can advance under
  // the same row lock as long as it still owns its slot, even if chat interleaves.
  function change(
    requestId: string,
    expectedSeq: number | ((state: T) => boolean),
    fn: Change<T>,
  ): Promise<LedgerRecord<T>> {
    return db.transaction(async (query) => {
      const { rows } = await query<Snapshot<T | null>>(
        `SELECT seq, state FROM ${tables.snapshot} FOR UPDATE`,
      )
      const current = rows[0]!
      await restoreThreads(query, current.state)
      // ロック待ち中に確定した再送も検出するため、取得後の別クエリで判定する。
      const prior = await query(`SELECT 1 FROM ${tables.events} WHERE request_id = $1`, [requestId])
      if (prior.rows.length) return withEvents(query, tables, current as Snapshot<T>)
      if (
        typeof expectedSeq === 'number'
          ? current.seq !== expectedSeq
          : !current.state || !expectedSeq(current.state)
      ) {
        throw new Conflict('別の操作で更新されました。最新の状態を確認してください。')
      }

      const previousBootstrap = (current.state as Session | null)?.assignments?.find?.(
        (j) => j.presetId === 'catalog',
      )?.presetBootstrapAt
      const {
        state,
        event,
        discovery,
        serviceDiscovery,
        pluginKey,
        publication,
        memory,
        clearMemory,
        consumeHandoff,
        teamChange,
        teamChanges,
        transfers,
        portfolioPreview,
        minute,
      } = fn(current.state)
      if (!current.seq) await bootstrap(query, state)
      if (event.action === 'plan' || event.action === 'design')
        await retainNames(query, state, event.target)
      if (event.action === 'portfolioApplied' || portfolioPreview) {
        if (
          trial ||
          event.action !== 'portfolioApplied' ||
          !portfolioPreview ||
          !minute ||
          teamChange ||
          !teamChanges ||
          !transfers
        )
          throw new Conflict('再編の決議と比較試行を確認してください。')
        await roster.apply(
          query,
          current.state as Session,
          state as Session,
          { teamChanges, transfers },
          portfolioPreview,
          event.target,
          minute,
        )
      } else {
        if (teamChange) {
          if (event.action === 'nameTeam') await syncNames(query, teamChange)
          else await syncEmployees(query, teamChange)
        }
        if (transfers?.length) {
          if (!trial || event.action !== 'portfolioTrial' || !teamChanges || teamChange)
            throw new Conflict('配置先を確認してください。')
          await transferEmployees(query, teamChanges, transfers)
        }
        for (const job of teamChanges ?? []) await syncEmployees(query, job)
      }
      await syncThreads(query, state, current.state)
      if (memory && clearMemory) throw new Conflict('会話履歴の保存と消去は同時に行えません。')
      if (memory) {
        await appendInTx(query, memory.scope, memory.epoch, memory.entry)
      }
      if (clearMemory) await clearInTx(query, clearMemory.scope, clearMemory.epoch)
      if (consumeHandoff)
        await consumeHandoffInTx(
          query,
          consumeHandoff.scope,
          consumeHandoff.epoch,
          consumeHandoff.through,
          consumeHandoff.designRevision,
        )
      const updated = await query<Snapshot<T>>(
        `
        UPDATE ${tables.snapshot} SET seq = seq + 1, state = $1::jsonb
        WHERE singleton RETURNING seq, state`,
        [JSON.stringify(withoutThreads(state))],
      )
      const next = updated.rows[0]!
      await restoreThreads(query, next.state)
      await query(
        `
        INSERT INTO ${tables.events} (seq, request_id, action, target, label, actor)
        VALUES ($1, $2, $3, $4, $5, $6)`,
        [next.seq, requestId, event.action, event.target, event.label, event.actor],
      )
      const was = (current.state as Session | null)?.active?.action
      if (event.action === 'run') {
        const job = (state as Session).assignments?.find((a) => a.id === event.target)
        if (job?.presetId === 'advisory') {
          const result = job.results[0]
          const before = (current.state as Session).assignments.find((a) => a.id === job.id)
          if (
            !before?.approved ||
            before.presetId !== 'advisory' ||
            !job.approved ||
            trial ||
            was !== 'run' ||
            !result?.reference ||
            requestId !== 'finish:' + result.reference ||
            !validAdvisory(job, result)
          )
            throw new Conflict('接続改善の審議、担当者と品質確認を確認してください。')
          await recordMeeting(query, 'advisory', event.label, false, next.seq)
        }
        if (job?.presetId === 'blog') {
          const result = job.results[0]
          const post = result && publishedPost(job, result)
          const before = (current.state as Session).assignments.find((a) => a.id === job.id)
          const author = result?.blogAuthor
          const seat = (before?.board?.votes ?? before?.presetApproval?.seats)?.find(
            (vote) => vote.role === author?.role,
          )
          if (
            !post ||
            !before?.approved ||
            before.presetId !== 'blog' ||
            !job.approved ||
            trial ||
            was !== 'run' ||
            requestId !== 'finish:' + post.id ||
            !seat ||
            seat.employeeId !== author?.agent.employeeId ||
            seat.revision !== author.agent.agent?.revision ||
            postedToday(before, Date.parse(post.publishedAt))
          )
            throw new Conflict('本日の掲載状況、執筆者、承認と品質確認を確認してください。')
          await recordBlog(query, event.label, next.seq)
        }
      }
      if (pluginKey) {
        if (trial || event.action !== 'modelPlugin' || pluginKey.id !== event.target)
          throw new Conflict('接続定義と鍵を確認してください。')
        await query('DELETE FROM vivant_model_checks WHERE model_id=$1', [pluginKey.id])
        if (pluginKey.cipher) {
          await query(
            'INSERT INTO vivant_model_keys(model_id,cipher) VALUES($1,$2) ON CONFLICT(model_id) DO UPDATE SET cipher=excluded.cipher',
            [pluginKey.id, pluginKey.cipher],
          )
        } else await query('DELETE FROM vivant_model_keys WHERE model_id=$1', [pluginKey.id])
      }
      if (serviceDiscovery) {
        // Only backfill the independent, previously missing service feed.
        // No refresh of the reviewed models, prices, schedules or permissions.
        const job = (state as Session).assignments.find((j) => j.id === event.target)
        if (
          trial ||
          publication ||
          discovery ||
          event.action !== 'serviceDiscovery' ||
          job?.presetId !== 'catalog' ||
          !job.approved ||
          !serviceDiscovery.services.length
        )
          throw new Conflict('サービス一覧を取得できません。')
        const result = await query(
          `UPDATE vivant_official_sources
          SET data = (data - 'servicesWarning') || $1::jsonb
          WHERE id='catalog' AND (NOT (data ? 'services') OR data->'services'='[]'::jsonb OR data ? 'servicesWarning')
          RETURNING id`,
          [JSON.stringify(serviceDiscovery)],
        )
        if (!result.rows.length) throw new Conflict('サービス一覧の取得状態が変わりました。')
      }
      if (discovery) {
        const job = (state as Session).assignments.find((j) => j.id === event.target)
        const exists = await query("SELECT id FROM vivant_official_sources WHERE id='catalog'")
        if (
          trial ||
          publication ||
          (exists.rows.length && !previousBootstrap) ||
          job?.presetAttemptAt ||
          job?.results.length ||
          job?.board ||
          event.action !== 'catalogDiscovery' ||
          !job?.approved ||
          !job.presetApproval ||
          !job.presetBootstrapAt ||
          job.presetId !== 'catalog' ||
          discovery.id !== 'catalog' ||
          !discovery.data.models.some(isListedModel)
        )
          throw new Conflict('初回取得の状態が変わりました。')
        await writeFeed(query, discovery, event.label, next.seq)
      }
      if (publication) {
        const job = (state as Session).assignments.find((a) => a.id === event.target)
        const result = job?.results[0]
        if (
          trial ||
          event.action !== 'run' ||
          was !== 'run' ||
          !job?.approved ||
          job.presetId !== publication.feed.id ||
          !result?.reference ||
          requestId !== 'finish:' + result.reference ||
          !job.factCheck?.required ||
          result.quality?.length !== 2 ||
          result.quality.some((c) => c.status !== 'pass')
        )
          throw new Conflict('定例業務の承認と品質確認を確認してください。')
        await writeFeed(query, publication.feed, publication.summary, next.seq)
      }
      if (minute?.kind === 'regular')
        await recordMeeting(query, minute.portfolio ? 'weekly' : 'daily', event.label, false, next.seq)
      else if (event.action === 'failed' && (was === 'reviewPortfolio' || was === 'reviewBoard'))
        await recordMeeting(
          query,
          was === 'reviewPortfolio' ? 'weekly' : 'daily',
          event.label,
          true,
          next.seq,
        )
      if (minute) {
        // Resolve the actual assigned employee identities in the same transaction.
        // Draft names in a ballot are never sufficient proof of a real assignment.
        if (teamChange?.id === minute.target && !minute.portfolio && teamChange.approved) {
          const { rows } = await query<{ employeeId: string; role: string; name?: string }>(
            `SELECT id AS "employeeId",role,name FROM vivant_ai_employees WHERE scope=$1 AND status='active' ORDER BY role`,
            [minute.target],
          )
          await appendMinute(query, next.seq, event.target, { ...minute, staff: rows })
        } else await appendMinute(query, next.seq, event.target, minute)
      }
      return withEvents(query, tables, next)
    })
  }

  // The UI shows 80 events. For historical questions, search earlier operations at
  // the same ledger revision, retaining recent examples per job and action.
  function earlierOperations(before: number, day: string) {
    const start = day ? Date.parse(day + 'T00:00:00+09:00') : null
    if (day && (!Number.isFinite(start) || !/^\d{4}-\d\d-\d\d$/.test(day))) return Promise.resolve([])
    return db.transaction(async (query) => {
      const { rows } = await query<LogEvent>(
        `
        SELECT seq, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
               action, target, label, actor
        FROM (
          SELECT *, row_number() OVER (PARTITION BY target,action ORDER BY seq DESC) AS priority
          FROM ${tables.events}
          WHERE seq < $1 AND action IN ('approve','reopen','commission','outcome','rules','source','remove','plan','design','nameTeam','nameJob','agent','run','failed','interrupted')
          AND ($2::timestamptz IS NULL OR (at >= $2 AND at < $2::timestamptz + interval '24 hours'))
        ) AS history WHERE priority <= 8 ORDER BY seq DESC`,
        [before, start === null ? null : new Date(start).toISOString()],
      )
      return rows
    })
  }

  // Read the durable completion marker. Looking up a receipt never calls the
  // model, and remains correct even if other events have filled the UI history.
  function completion(id: string) {
    return db.transaction(async (query) => {
      const { rows } = await query<{ action: string }>(
        `SELECT action FROM ${tables.events} WHERE request_id=$1`,
        ['finish:' + id],
      )
      return rows[0]?.action
    })
  }
  return { read, change, earlierOperations, completion, previewPortfolio: roster.previewPortfolio }
}

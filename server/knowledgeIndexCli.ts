import { knowledgeIndexSchema, syncKnowledgeIndex } from './knowledgeIndexSync.ts'
import { approvedKnowledgeDocuments } from './knowledgeIndex.ts'
import { runManagedKnowledgeJob } from './knowledgeIndexJob.ts'
import type { Database, Query } from './ledger.ts'
import type { ModelGrant, Session } from './schema.ts'

// Only this command writes to Search. The application can use a read-only ID.
export async function runKnowledgeIndex(args: string[]) {
  if (args.length === 1 && args[0] === '--schema') return knowledgeIndexSchema()
  const preview = args.length === 1 && args[0] === '--plan'
  const apply = args.length === 2 && args[0] === '--apply' && /^[a-f0-9]{64}$/.test(args[1])
  const scheduled = args.length === 1 && args[0] === '--sync'
  if (!preview && !apply && !scheduled) throw Error('索引の操作を指定してください。')
  const { azureRuntime, managedToken, searchResource } = await import('./azure.ts')
  const {
    knowledgeSettings,
    knowledgeService,
    requireKnowledgeBinding,
    managedKnowledgeSettings,
    managedKnowledgePolicy,
    knowledgeRetrievalDisabled,
  } = await import('./knowledgeSettings.ts')
  if (scheduled && knowledgeRetrievalDisabled()) return { mode: 'off' as const }
  const target = managedKnowledgeSettings()
  if (!scheduled && target) throw Error('標準環境では同期ジョブを使用してください。')
  if (scheduled && !target) throw Error('組織専用の検索先が必要です。')
  const writer = process.env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID
  if (target && (!writer || writer.toLowerCase() === process.env.AZURE_CLIENT_ID?.toLowerCase()))
    throw Error('同期専用のマネージド ID が必要です。')
  const { setBindings } = await import('./pluginBindings.ts')
  const { boardMemory } = await import('./boardMemory.ts')
  const azure = azureRuntime()
  const settings = target ? undefined : knowledgeSettings()
  const policy = target ? managedKnowledgePolicy() : undefined
  if (!azure || (!settings && !target)) throw Error('Azure環境と有効な索引設定が必要です。')
  const { Pool } = await import('pg')
  const pool = new Pool({ ...azure.database, max: 2, statement_timeout: 20000 })
  pool.on('error', () => console.error('台帳の待機接続が切れました。'))
  const connection = await pool.connect().catch(async () => {
    await pool.end()
    throw Error('台帳に接続できません。')
  })
  const cancelled = new AbortController()
  connection.on('error', () => cancelled.abort())
  let reset: (() => void) | undefined
  try {
    const query: Query = (sql, params) => connection.query(sql, params)
    const db: Database = { transaction: (run) => run(query), close: async () => {} }
    if (target) {
      return await runManagedKnowledgeJob(target, policy, {
        pinned: query,
        live: (sql, params) => pool.query(sql, params),
        board: boardMemory(db),
        async prepareLedger() {
          // The HTTP app may still be scaled to zero on first deployment.
          // Use its startup locks and idempotent init event, without starting
          // any model calls, business tasks or recovery operations.
          const { openLedger, RuntimeBusy } = await import('./ledger.ts')
          const { initial } = await import('./platform.ts')
          const ledger = await openLedger<Session>({ dir: '', dedicatedPg: azure.database }).catch(
            (error) => {
              if (!(error instanceof RuntimeBusy)) throw error
            },
          )
          if (!ledger) return
          try {
            if (!(await ledger.read())) await ledger.change('init', 0, initial)
          } finally {
            await ledger.close()
          }
        },
        transport: {
          signal: cancelled.signal,
          authorize: async (signal) => {
            if (
              writer !== process.env.VIVANT_KNOWLEDGE_SYNC_CLIENT_ID ||
              JSON.stringify(managedKnowledgeSettings()) !== JSON.stringify(target) ||
              JSON.stringify(managedKnowledgePolicy()) !== JSON.stringify(policy)
            )
              throw Error('検索設定が変わりました。')
            return managedToken(searchResource, signal)
          },
        },
      })
    }
    if (!settings) throw Error('索引の許可設定が必要です。')
    // Share one consistent snapshot across all pages. This transaction does
    // not lock the running app. A second connection detects concurrent edits.
    await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const lock = await connection.query(
      "SELECT pg_try_advisory_xact_lock(hashtext('vivant.knowledge-index')) AS held",
    )
    if (lock.rows[0]?.held !== true) throw Error('別の索引処理が実行中です。')
    type Snapshot = { seq: number; grants: ModelGrant[]; active: string[] }
    const { rows } = await connection.query<Snapshot>(
      `SELECT seq,state->'modelGrants' AS grants,
       ARRAY(SELECT item->>'id' FROM jsonb_array_elements(state->'assignments') AS item
             WHERE NOT (item ? 'supersededBy')) AS active
       FROM vivant_platform_snapshot WHERE singleton AND seq > 0 AND jsonb_typeof(state->'assignments')='array'`,
    )
    const current = rows[0]
    if (!current || !Array.isArray(current.grants)) throw Error('接続の利用許可を確認してください。')
    const grants = current.grants.filter((g) => g.id === knowledgeService)
    reset = setBindings(grants)
    requireKnowledgeBinding(settings, grants)
    const route = grants[0]?.connection
    if (grants.length !== 1 || !route || route.auth !== 'entra' || route.gateway)
      throw Error('許可されたFoundry IQの直接接続を確認してください。')
    const docs = await approvedKnowledgeDocuments(boardMemory(db), {
      ...settings,
      scopes: settings.scopes.filter((id) => current.active.includes(id)),
    })
    const authorize = async (signal: AbortSignal) => {
      const token = await managedToken(searchResource, signal)
      const latest = await pool.query('SELECT seq FROM vivant_platform_snapshot WHERE singleton')
      if (latest.rows[0]?.seq !== current.seq) throw Error('台帳が変わりました。再確認してください。')
      requireKnowledgeBinding(settings, grants)
      return token
    }
    return await syncKnowledgeIndex(
      route.endpoint,
      settings,
      docs,
      { signal: cancelled.signal, authorize },
      apply ? args[1] : undefined,
    )
  } finally {
    reset?.()
    // A destroyed connection rolls back and releases the advisory lock,
    // including after an interrupted or partial batch.
    connection.release(true)
    await pool.end()
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await runKnowledgeIndex(process.argv.slice(2)), null, 2))
  } catch {
    console.error(
      '索引処理を完了できません。台帳の初期化、検索先の設定・権限と反映状況を確認してください。',
    )
    process.exitCode = 1
  }
}

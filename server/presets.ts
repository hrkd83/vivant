import type { Database, Query } from './ledger.ts'
import type {
  OfficialCatalog,
  OfficialRate,
  PresetJob,
  PresetId,
  Session,
  ModelAvailability,
} from './schema.ts'
import { feedDueAt, type Feed } from './presetWork.ts'
import { assignmentMigrationNotices } from './executionRouting.ts'
import { currentRates, environmentView, publishCatalog, publishRates } from './modelRegistry.ts'
import { boardRoute, organizationAccess, serviceBindings } from './ai-config.ts'
import { authorized } from './boardPolicy.ts'
import { isListedModel, modelKey } from './foundryCatalog.ts'

import { definitions } from './presetDesign.ts'
export { definitions } from './presetDesign.ts'
type Row = { id: PresetId; lastAt?: string; nextAt?: string; summary: string; status: PresetJob['status'] }
const day = 86400000
export async function initializePresets(q: Query) {
  await q(`CREATE TABLE IF NOT EXISTS vivant_preset_jobs (
    id text PRIMARY KEY,definition jsonb NOT NULL, status text NOT NULL DEFAULT 'scheduled',
    summary text NOT NULL DEFAULT '',last_at timestamptz,next_at timestamptz)`)
  await q(
    `INSERT INTO vivant_preset_jobs(id,definition)
    SELECT obj->>'id',obj FROM jsonb_array_elements($1::jsonb) AS obj
    ON CONFLICT(id) DO UPDATE SET definition=excluded.definition`,
    [JSON.stringify(definitions)],
  )
  await q(`CREATE TABLE IF NOT EXISTS vivant_preset_runs(
    id text NOT NULL REFERENCES vivant_preset_jobs(id), at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL, summary text NOT NULL, seq bigint)`)
  await q(`CREATE TABLE IF NOT EXISTS vivant_official_sources(
    id text PRIMARY KEY REFERENCES vivant_preset_jobs(id),as_of text NOT NULL,data jsonb NOT NULL)`)
  await q(`CREATE TABLE IF NOT EXISTS vivant_model_definitions(
    model_key text PRIMARY KEY, definition jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp())`)
  await q(`CREATE TABLE IF NOT EXISTS vivant_model_availability(
    model_key text PRIMARY KEY, available boolean NOT NULL,environment jsonb NOT NULL)`)
}
async function finish(
  q: Query,
  id: PresetId,
  status: string,
  summary: string,
  nextAt?: string,
  seq?: number,
) {
  await q('INSERT INTO vivant_preset_runs(id,status,summary,seq) VALUES ($1,$2,$3,$4)', [
    id,
    status,
    summary,
    seq ?? null,
  ])
  await q(
    'UPDATE vivant_preset_jobs SET last_at=clock_timestamp(),status=$2,summary=$3,next_at=$4 WHERE id=$1',
    [id, status, summary, nextAt ?? null],
  )
}
// The existing board scheduler owns these meetings. Record the outcome in the
// same transaction as the minutes, including meetings initiated from the UI.
export async function recordMeeting(
  q: Query,
  id: 'daily' | 'weekly' | 'advisory',
  summary: string,
  failed: boolean,
  seq: number,
) {
  await finish(q, id, failed ? 'error' : 'done', summary, undefined, seq)
}
// Keep the publication, run history and assignment result in one transaction.
export async function recordBlog(q: Query, summary: string, seq: number) {
  await finish(q, 'blog', 'done', summary, undefined, seq)
}
export async function writeFeed(q: Query, feed: Feed, summary?: string, seq?: number) {
  await q(
    `INSERT INTO vivant_official_sources(id,as_of,data) VALUES($1,$2,$3::jsonb)
            ON CONFLICT(id) DO UPDATE SET as_of=excluded.as_of,data=excluded.data`,
    [feed.id, feed.asOf, JSON.stringify(feed.data)],
  )
  if (feed.id === 'catalog') {
    const models = (feed.data as OfficialCatalog).models.filter(
      (m) => isListedModel(m) || m.retirement || m.retirements?.length,
    )
    await q(
      `UPDATE vivant_model_definitions SET definition=definition - 'globalStandard' - 'offerings'
        WHERE definition ? 'globalStandard' OR definition ? 'offerings'`,
    )
    const records = models.map(({ regions, deployed, ...definition }) => ({
      key: modelKey(definition.id),
      definition,
    }))
    await q(
      `INSERT INTO vivant_model_definitions(model_key,definition)
          SELECT obj->>'key',obj->'definition' FROM jsonb_array_elements($1::jsonb) AS obj
          ON CONFLICT(model_key) DO UPDATE SET definition=excluded.definition,updated_at=clock_timestamp()`,
      [JSON.stringify(records)],
    )
  }
  if (summary) await finish(q, feed.id, 'done', summary, new Date(Date.now() + day).toISOString(), seq)
}
export function publishFeed(feed: Feed) {
  if (feed.id === 'catalog') publishCatalog(feed.data)
  else publishRates(feed.data, feed.asOf)
}
export function presetStore(db: Database) {
  async function read() {
    return db.transaction(async (q) => {
      const feeds = await q<Feed>('SELECT id,as_of AS "asOf",data FROM vivant_official_sources')
      const jobs = await q<Row>(`SELECT id,status,summary,
        to_char(last_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "lastAt",
        to_char(next_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "nextAt"
        FROM vivant_preset_jobs`)
      return { feeds: feeds.rows, jobs: jobs.rows }
    })
  }
  async function availability(rows: ModelAvailability[]) {
    await db.transaction(async (q) => {
      const updates = rows.map((r) => ({ key: modelKey(r.model), value: r }))
      await q('DELETE FROM vivant_model_availability')
      await q(
        `INSERT INTO vivant_model_availability(model_key,available,environment)
          SELECT obj->>'key',(obj->'value'->>'available')::boolean,obj->'value'
          FROM jsonb_array_elements($1::jsonb) AS obj`,
        [JSON.stringify(updates)],
      )
    })
  }
  async function priorPermissions() {
    return db.transaction(async (q) => {
      const { rows } = await q<{ id: string }>(
        "SELECT environment->>'model' AS id FROM vivant_model_availability WHERE available=true",
      )
      return new Set(rows.map((r) => r.id))
    })
  }
  return {
    read,
    availability,
    priorPermissions,
    seed: (feed: Feed) => db.transaction((q) => writeFeed(q, feed)),
  }
}

export function createPresets(store: ReturnType<typeof presetStore>) {
  let bound = false
  let view = environmentView(serviceBindings())
  async function bind() {
    const next = environmentView(serviceBindings())
    if (JSON.stringify(next.availability) !== JSON.stringify(view.availability) || !bound)
      await store.availability(next.availability)
    bound = true
    view = next
  }
  async function init(deferBinding = false) {
    const { feeds } = await store.read()
    // A new installation has no approved model definitions or historic price
    // records yet. Never seed authoritative tables from development snapshots.
    publishCatalog({ asOf: '', region: 'global', source: '', models: [] })
    publishRates([], '')
    for (const feed of feeds) publishFeed(feed)
    if (!deferBinding) await bind()
  }
  async function dashboard(state: Session, weekly?: string) {
    await bind()
    const { jobs } = await store.read()
    const tasks = state.assignments.filter((a) => a.approved && !a.supersededBy)
    const next = tasks
      .filter((j) => !j.candidate && (!j.lastReview || j.lastReview.human))
      .map((j) => j.nextReviewAt)
      .filter((d): d is string => !!d)
      .sort()[0]
    const retiring = new Set(
      tasks.flatMap((j) => assignmentMigrationNotices(j, state.setup).map((m) => m.model)),
    )
    const presets: PresetJob[] = definitions.map((d) => {
      const j = jobs.find((j) => j.id === d.id)!
      const daily = d.id === 'daily',
        board = daily || d.id === 'weekly'
      const job = state.assignments.find((a) => a.presetId === d.id)
      const active =
        (!!job && state.active?.target === job.id && state.active.action === 'run') ||
        (board && state.active?.action === (daily ? 'reviewBoard' : 'reviewPortfolio'))
      const lastAt = job ? (job.results[0]?.at ?? job.presetBootstrapAt) : j.lastAt
      if (job && !job.approved)
        return {
          ...d,
          status: 'waiting',
          ...(lastAt && { lastAt }),
          summary:
            job.lastReview && !job.lastReview.human
              ? '人の判断待ち。自動実行は停止中です。'
              : '自動実行は停止中です。再開には再審議が必要です。',
        }
      if (job && !active && (state.modelGrants || (job.presetApproval && !job.board))) {
        if (
          job.presetId === 'catalog' &&
          job.presetApproval &&
          !job.board &&
          !job.presetBootstrapAt &&
          !job.results.length &&
          !view.officialCatalog.models.length &&
          state.modelGrants
        )
          return {
            ...d,
            status: state.catalogIssue ? 'error' : 'waiting',
            summary:
              state.catalogIssue ??
              '標準承認済み。初回に公式表から接続候補を取得します。モデルの利用許可は不要です。',
          }
        const pending =
          state.setup && !state.setup.completedAt
            ? '管理者の初期設定と運用開始を待っています。'
            : !state.narrative
              ? '会社情報の登録待ちです。'
              : !organizationAccess().model || !boardRoute()
                ? '組織用のテキストモデルと審議モデルの利用許可を待っています。'
                : !authorized(job) || (job.board ?? job.presetApproval)?.charter !== state.narrative.version
                  ? '承認時の条件が変わりました。接続と担当者を確認してください。'
                  : ''
        if (pending)
          return {
            ...d,
            status: 'waiting',
            ...(lastAt && { lastAt }),
            summary:
              (job.presetBootstrapAt && !job.results.length
                ? (j.summary || '初回の公式情報を取得済みです。') + ' 次回は'
                : job.board
                  ? '経営ボード承認済み。'
                  : '標準設計で承認済み。') + pending,
          }
      }
      const nextAt = board ? (daily ? next : weekly) : job ? feedDueAt(job) : undefined
      const report = d.id === 'blog' || d.id === 'advisory'
      if (report && active)
        return {
          ...d,
          status: 'running',
          ...(lastAt && { lastAt }),
          summary:
            state.active?.role ||
            (d.id === 'blog' ? '記事を準備しています。' : '外部接続を検討しています。'),
        }
      if (report && !nextAt)
        return {
          ...d,
          status: 'waiting',
          ...(lastAt && { lastAt }),
          summary: d.title + 'は停止中です。承認や再審議の状況を確認してください。',
        }
      const failed =
        job?.presetAttemptAt && !active && (!lastAt || Date.parse(lastAt) < Date.parse(job.presetAttemptAt))
      if (failed)
        return {
          ...d,
          status: 'error',
          ...(lastAt && { lastAt }),
          ...(nextAt && { nextAt }),
          summary:
            d.id === 'blog'
              ? '直近の記事は掲載されていません。実行履歴や品質確認の結果を確認し、再実行できます。'
              : '前回の実行を完了できませんでした。前回の成果を維持しています。',
        }
      const waiting = daily
        ? '点検対象の業務を待っています。'
        : state.pendingPortfolio
          ? '再編案の人間承認を待っています。'
          : '比較できる業務が2件揃うと日程が決まります。'
      const summary =
        (board && !nextAt
          ? waiting
          : (job && !lastAt ? '初回の自動実行を予定しています。' : j.summary) ||
            (board ? '初回の定例会議を予定しています。' : '公式情報の取得を待っています。')) +
        (daily && retiring.size ? ' 廃止予定の利用モデル ' + retiring.size + '件。' : '')
      return {
        ...d,
        summary,
        ...(lastAt && { lastAt }),
        ...(nextAt && { nextAt }),
        status: active ? 'running' : !nextAt ? 'waiting' : job && !lastAt ? 'scheduled' : j.status,
      }
    })
    return { ...view, rates: currentRates(), presets }
  }
  return { init, bind, dashboard }
}

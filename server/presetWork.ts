// The adapters read public evidence only. No credential, arbitrary URL, or
// LLM-generated number ever reaches the authoritative catalog/price tables.
import type {
  Assignment,
  Session,
  OfficialCatalog,
  OfficialRate,
  CostGroup,
  ExecutionChoice,
} from './schema.ts'
import { authorized, portfolioInterval, reviewInterval } from './boardPolicy.ts'
import { assignmentMigrationNotices } from './executionRouting.ts'
import { modelKey } from './foundryCatalog.ts'
import { currentRates, currentCatalog, mergeCatalog } from './modelRegistry.ts'
import { fetchOfficialRates } from './officialRates.ts'
import { catalogEvidence, fetchOfficialCatalog } from './officialCatalog.ts'
import { jobTitle } from './schema.ts'
import { japanDate, nextBusinessDay } from './businessDay.ts'
import { writeBoardDraft } from './blogAuthor.ts'
import { conveneAdvisory, type AdvisoryRecord } from './advisory.ts'

export type Feed =
  | { id: 'prices'; asOf: string; data: OfficialRate[] }
  | { id: 'catalog'; asOf: string; data: OfficialCatalog }
export type Publication = { feed: Feed; summary: string }
export type Prepared = {
  text: string
  publication?: Publication
  author?: import('./schema.ts').Result['blogAuthor']
  advisory?: AdvisoryRecord
}

export function feedDueAt(job: Assignment) {
  if (
    (job.presetId !== 'prices' &&
      job.presetId !== 'catalog' &&
      job.presetId !== 'blog' &&
      job.presetId !== 'advisory') ||
    !authorized(job) ||
    job.candidate ||
    (job.lastReview && !job.lastReview.human)
  )
    return
  if (job.presetId === 'blog' || job.presetId === 'advisory') {
    const last = [job.presetAttemptAt, job.results[0]?.at]
      .filter((v): v is string => !!v)
      .sort()
      .at(-1)
    if (!last) return (job.board ?? job.presetApproval)!.at
    return job.presetId === 'blog'
      ? nextBusinessDay(Date.parse(last))
      : new Date(Date.parse(last) + portfolioInterval).toISOString()
  }
  const last = job.presetAttemptAt ?? job.results[0]?.at ?? job.presetBootstrapAt
  return last
    ? new Date(Date.parse(last) + reviewInterval).toISOString()
    : (job.board ?? job.presetApproval)!.at
}

function prices(rows: OfficialRate[], asOf: string): Prepared {
  if (!rows.length) throw Error('公式単価が空です。')
  const before = new Map(currentRates().map((r) => [r.meterId, r]))
  const after = new Set(rows.map((r) => r.meterId))
  if (after.size !== rows.length) throw Error('公式単価IDの重複があります。')
  const missing = [...before.values()].filter((r) => !after.has(r.meterId))
  // Disappearance of a meter is not evidence that its price is zero.
  if (missing.length) throw Error('前回取得した課金項目に欠落があります。前回値を維持します。')
  const added = rows.filter((r) => !before.has(r.meterId))
  const changed = rows.filter((r) => {
    const old = before.get(r.meterId)
    if (!old) return false
    if (
      r.unit !== old.unit ||
      r.model !== old.model ||
      r.kind !== old.kind ||
      Date.parse(r.effective) < Date.parse(old.effective)
    )
      throw Error('単価の対応や適用日に矛盾があります。')
    return old.yen !== r.yen
  })
  const byModel = new Map<string, OfficialRate[]>()
  for (const r of rows) {
    const list = byModel.get(r.model) ?? []
    list.push(r)
    byModel.set(r.model, list)
  }
  const models = byModel.size
  // A billing quantity such as 1M has no meaning without its dimension.
  // Cross-check totals independently by meter type and by model.
  const units = new Map<string, Map<string, number>>()
  for (const row of rows) {
    const unit =
      row.model === 'speech:tts'
        ? '1M（100万文字）'
        : row.model === 'web-iq:search'
          ? '1K（1,000件の検索取引）'
          : row.unit === '1 Hour'
            ? '1 Hour（1時間）'
            : row.meter.endsWith(' Tokens')
              ? row.unit === '1M'
                ? '1M（100万トークン）'
                : '1K（1,000トークン）'
              : row.unit
    const counts = units.get(unit) ?? new Map<string, number>()
    counts.set(row.model, (counts.get(row.model) ?? 0) + 1)
    units.set(unit, counts)
  }
  const breakdown = Array.from(units, ([単位, counts]) => ({
    単位,
    課金項目数: [...counts.values()].reduce((sum, count) => sum + count, 0),
    モデル別件数: Object.fromEntries(counts),
  }))
  // Pair the source rows by immutable meter ID, never by the spelling of the
  // SKU. Keep the independent review reproducible, including unchanged prices.
  const detail = (r: OfficialRate) => [r.meter, r.unit, r.yen, r.region, r.effective.slice(0, 10)]
  const evidence = Array.from(byModel, ([model, items], index) => ({
    連番: index + 1,
    モデル: model,
    課金項目数: items.length,
    短文用: items.filter((r) => / (?:ShortCo|ShCo) /.test(r.meter)).length,
    長文用: items.filter((r) => / (?:LongCo|LoCo) /.test(r.meter)).length,
    明細: items.map((r) => {
      const prior = before.get(r.meterId)
      return [r.meterId, prior ? detail(prior) : null, detail(r)]
    }),
  }))
  const summary =
    models +
    'モデル・サービス、計' +
    rows.length +
    '件の公式単価（追加' +
    added.length +
    '件・価格変更' +
    changed.length +
    '件）'
  return {
    text: JSON.stringify({
      出典: 'Azure Retail Prices API https://prices.azure.com/api/retail/prices',
      取得日時: asOf,
      対象: 'JPY・従量課金・global または eastus2。税・契約割引を含まない概算用',
      集計: summary,
      モデル別の照合索引: evidence.map((r) => [r.連番, r.モデル, r.課金項目数]),
      単位別内訳: breakdown,
      課金項目の検算: breakdown.map((u) => u.課金項目数).join(' + ') + ' = ' + after.size,
      比較基準: before.size
        ? '前回反映した台帳と今回のAPI取得結果をmeterIdで照合'
        : '初回取得。前回値がないため価格変動の比較はできない',
      前回比: {
        前回件数: before.size,
        同額: before.size - changed.length,
        新規: added.map((x) => [x.model, ...detail(x)]),
        価格変更: changed.map((r) => [r.model, detail(before.get(r.meterId)!), detail(r)]),
        欠落: 0,
      },
      明細順: ['meterId', '前回（新規ならnull）', '今回'],
      前回と今回の項目順: ['課金項目', '単位', '円', '地域', '適用日'],
      取込時の対応規則:
        '公式APIの販売SKUと課金項目名を照合し、VivantのモデルIDに対応付けた。61 terraはgpt-6.1-terra、ShortCoとShCoは短文用、LongCoとLoCoは長文用、Stdとstdは同じ標準区分。Web Transactionsは検索サービス。長文用単価は短文用試算とは別に保存。',
      公式単価: evidence,
    }),
    publication: { feed: { id: 'prices', asOf, data: rows }, summary },
  }
}

function catalog(data: OfficialCatalog): Prepared {
  const prior = currentCatalog()
  const refs = catalogEvidence(data)
  function snapshot(c: OfficialCatalog) {
    const listed = new Map<string, string>()
    const dates = new Map<string, { id: string; version: string; date: string }>()
    for (const m of c.models) {
      const id = modelKey(m.id)
      if (m.globalStandard) listed.set(id, m.id)
      for (const { version, date } of m.retirements ?? []) {
        const key = JSON.stringify([id, version])
        if (dates.has(key) && dates.get(key)!.date !== date)
          throw Error('同じモデル版に複数の廃止日があります。前回の情報を維持します。')
        dates.set(key, { id: m.id, version, date })
      }
    }
    return { listed, dates }
  }
  const before = snapshot(prior),
    after = snapshot(data)
  if (!after.listed.size) throw Error('グローバル標準の一覧が空です。')
  const added = [...after.listed].filter(([k]) => !before.listed.has(k)).map(([, id]) => id)
  const removed = [...before.listed].filter(([k]) => !after.listed.has(k)).map(([, id]) => id)
  const absent = [...before.dates]
    .filter(([k]) => !after.dates.has(k))
    .map(([, d]) => [d.id, d.version, d.date])
  const changed: string[][] = [],
    fresh: string[][] = []
  const byYear: Record<string, number> = {},
    bySource: Record<string, number> = {}
  const dates = [...after.dates].map(([key, { id, version, date }]) => {
    const old = before.dates.get(key)
    if (!old) fresh.push([id, version, date])
    else if (old.date !== date) changed.push([id, version, old.date, date])
    const [pos, raw, originalId, originalVersion] = refs?.retirement.get(JSON.stringify([id, version])) ?? [
      '?',
      '',
      '',
      '',
    ]
    const year = date.slice(0, 4)
    byYear[year] = (byYear[year] ?? 0) + 1
    bySource[pos[0]] = (bySource[pos[0]] ?? 0) + 1
    return [
      id,
      version,
      date,
      pos,
      originalId,
      originalVersion,
      raw,
      old?.id ?? '',
      old?.version ?? '',
      old?.date ?? '',
    ]
  })
  const global = [...after.listed].map(([key, id]) => [
    id,
    ...(refs?.availability.get(id) ?? ['?', '', '', '', '']),
    before.listed.get(key) ?? '',
  ])
  function blocks(rows: string[][]) {
    return Array.from({ length: Math.ceil(rows.length / 10) }, (_, i) => {
      const part = rows.slice(i * 10, i * 10 + 10)
      return { 先頭番号: i * 10 + 1, 件数: part.length, 行: part }
    })
  }
  const history = { ...prior, models: prior.models.map((m) => ({ ...m, globalStandard: undefined })) }
  const merged = mergeCatalog(history, data)
  if (!data.services && prior.services) {
    merged.services = prior.services
    merged.servicesAsOf = prior.servicesAsOf
    merged.serviceSource = prior.serviceSource
  }
  const services = data.services
  const available = services?.filter((s) => s.state === 'available').length
  const retiring = services?.filter((s) => s.state === 'retiring').length
  const retired = services?.filter((s) => s.state === 'retired').length
  const previousServices = new Map(prior.services?.map((s) => [s.id, s.state]))
  const serviceSummary = services
    ? `・Foundry Tools 提供中 ${available}件／廃止予定 ${retiring}件／廃止済み ${retired}件`
    : data.servicesWarning
      ? '・Foundry Tools 更新見送り'
      : ''
  const total = snapshot(merged).dates.size
  const summary =
    'グローバル標準 ' +
    global.length +
    '件（新規 ' +
    added.length +
    '件）・廃止日 ' +
    dates.length +
    '件を確認' +
    serviceSummary
  return {
    text: JSON.stringify({
      集計: summary,
      出典: Object.fromEntries(data.source.split('\n').map((url, i) => ['ABC'[i], url])),
      ...(services && {
        サービス出典: data.serviceSource,
        サービス取得日: data.servicesAsOf,
        サービス一覧: {
          対象: 'Foundry Tools のサービス表と廃止予定表。提供中は公式一覧での掲載状況を指し、配備や利用許可を意味しない。',
          提供中: available,
          廃止予定: retiring,
          廃止済み: retired,
          掲載根拠: services.map(({ id, name, state, url }) => ({
            名称: name,
            前回: previousServices.get(id) ?? null,
            状態: state,
            公式資料: url,
          })),
          今回未掲載:
            prior.services?.filter((old) => !services.some((s) => s.id === old.id)).map((s) => s.name) ??
            [],
        },
      }),
      ...(data.servicesWarning && {
        サービス取得警告: data.servicesWarning,
        サービス前回取得日: prior.servicesAsOf ?? null,
      }),
      取得日: data.asOf,
      前回公開台帳日: prior.asOf || null,
      対象: 'AのGlobal Standardで✅があるモデル。掲載終了と廃止は別。配備・利用許可は変更しない。廃止日はB予定表・C履歴で日付確定の基盤モデル全版（掲載外含む）。',
      照合方法:
        'IDは空白とハイフンを除き小文字化。掲載はID、廃止日はIDと版で重複排除。両表とも10件ずつ分割。参照は資料記号・HTML表番号・見出しを除く行番号（各1始まり）。掲載は代表の✅セル、廃止日は該当行のRetirement date。版なしは—。',
      掲載照合: {
        前回: before.listed.size,
        継続: global.length - added.length,
        新規: added.length,
        掲載終了: removed.length,
        今回: global.length,
      },
      廃止日照合: {
        前回台帳: before.dates.size,
        同日継続: dates.length - fresh.length - changed.length,
        新規: fresh.length,
        日付変更: changed.length,
        今回表になく履歴保持: absent.length,
        今回公式: dates.length,
        反映後台帳: total,
        今回公式の年別: byYear,
        今回公式の出典別: bySource,
      },
      新規掲載: added,
      掲載終了: removed,
      廃止日新規_モデル版日付: fresh,
      廃止日変更_モデル版旧日新日: changed,
      今回未掲載の履歴_モデル版日付: absent,
      原本抜粋の範囲:
        '公式HTML表から対象セルの文字列を抽出し、今回候補と前回の保存値を行単位で併記。掲載はモデルごとに提供を示す1セルを抜粋。前回欄の空文字は該当なし。前回のみの行は掲載終了と今回未掲載の履歴を参照。',
      掲載原表の区分と列見出し: Object.fromEntries(refs?.tables ?? []),
      掲載列: [
        '今回ID',
        '原表位置',
        '原表Model',
        '原表Version',
        '原表の地域列',
        '原表セル',
        '前回台帳の掲載ID',
      ],
      掲載根拠: blocks(global),
      廃止日列: [
        '今回ID',
        '版',
        '日付',
        '原表位置',
        '原表Model',
        '原表Version',
        '原表Retirement date',
        '前回台帳ID',
        '前回版',
        '前回廃止日',
      ],
      廃止日根拠: blocks(dates),
    }),
    publication: { feed: { id: 'catalog', asOf: data.asOf, data: merged }, summary },
  }
}

export async function preparePreset(
  state: Session,
  job: Assignment,
  signal: AbortSignal,
  sources = { prices: fetchOfficialRates, catalog: fetchOfficialCatalog },
  costs?: () => Promise<CostGroup[]>,
  writer?: Pick<Parameters<typeof writeBoardDraft>[0], 'resolve' | 'update'> & {
    presetChoice?: ExecutionChoice
  },
): Promise<Prepared> {
  signal.throwIfAborted()
  const id = job.presetId
  if (id === 'advisory') {
    if (!writer) throw Error('外部接続の改善提案会議を招集できません。')
    return conveneAdvisory({ state, model: job.model, signal, costs: (await costs?.()) ?? [], ...writer })
  }
  if (id === 'blog') {
    if (!writer) throw Error('経営ブログの執筆者を確認してください。')
    const day = japanDate(Date.now())
    const { text, role, name, agent } = await writeBoardDraft({
      state,
      day,
      model: job.model,
      signal,
      ...writer,
    })
    signal.throwIfAborted()
    return { text, author: { day, role, name, agent } }
  }
  if (id === 'prices' || id === 'catalog') {
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)])
    const result =
      id === 'prices'
        ? prices(await sources.prices(fetchSignal), new Date().toISOString())
        : catalog(await sources.catalog(fetchSignal))
    fetchSignal.throwIfAborted()
    return result
  }
  if (id !== 'daily' && id !== 'weekly') throw Error('定例業務を確認してください。')
  const eligible =
    id === 'weekly'
      ? new Set((await import('./portfolioOperations.ts')).portfolioTargets(state))
      : undefined
  const jobs = state.assignments.filter((j) =>
    eligible ? !j.presetId && eligible.has(j.id) : j.approved && !j.supersededBy,
  )
  const amounts = new Map(((await costs?.()) ?? []).map((c) => [c.key, c]))
  // Only operating metrics. Never embed prior agendas or meeting transcripts recursively.
  return {
    text: JSON.stringify({
      出典: 'Vivant業務台帳',
      取得日時: new Date().toISOString(),
      範囲: eligible
        ? '横断改善が可能な通常業務のみ。定例業務は対象外'
        : '運用中の全業務。定例業務も日次改善の対象',
      対象件数: jobs.length,
      業務: jobs.map((j) => ({
        業務名: jobTitle(j),
        職務: j.steps.map((s) => s.role),
        実績: j.results.length,
        失敗: j.failedRuns ?? 0,
        直近の実績日時: j.results[0]?.at,
        直近の品質保留: j.lastQualityHold?.at,
        計測開始からの概算円: amounts.get(j.id)?.yen,
        未算出件数: amounts.get(j.id)?.unpriced,
        モデル移行候補: assignmentMigrationNotices(j, state.setup),
        次の点検: j.nextReviewAt,
      })),
      注記: '対象なし・実績なしの場合はその事実を報告。実際の投票・配置替えはこの資料作成では行わない。',
    }),
  }
}

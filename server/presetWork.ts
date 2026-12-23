// The adapters read public evidence only. No credential, arbitrary URL, or
// LLM-generated number ever reaches the authoritative catalog/price tables.
import type {
  Assignment,
  Session,
  OfficialCatalog,
  OfficialRate,
  PriceReview,
  CostGroup,
  ExecutionChoice,
} from './schema.ts'
import { authorized, portfolioInterval, reviewInterval } from './boardPolicy.ts'
import { assignmentMigrationNotices } from './executionRouting.ts'
import { isListedModel, modelKey } from './foundryCatalog.ts'
import { currentRates, currentCatalog, mergeCatalog } from './modelRegistry.ts'
import { reviewPrices } from './priceReview.ts'
import { fetchOfficialRates } from './officialRates.ts'
import type { MatchOptions, PriceInference } from './priceMatching.ts'
import { catalogEvidence, fetchOfficialCatalog, offeringKey } from './officialCatalog.ts'
import { dailyRetirements, meetingFacts, meetingLabel, meetingScope } from './meetingReport.ts'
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
  priceReview?: PriceReview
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

function prices(rows: OfficialRate[], asOf: string, matching: PriceReview['matching']): Prepared {
  const { priceReview, text, summary } = reviewPrices(rows, currentRates(), asOf)
  if (matching && (matching.accepted || matching.reused || matching.pending.length))
    priceReview.matching = matching
  return {
    text,
    priceReview,
    publication: { feed: { id: 'prices', asOf, data: rows }, summary },
  }
}

function catalog(data: OfficialCatalog): Prepared {
  const prior = currentCatalog()
  const refs = catalogEvidence(data)
  const validDay = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  if (!validDay(data.asOf)) throw Error('モデル台帳の取得日を確認できません。')
  function snapshot(c: OfficialCatalog) {
    const listed = new Map<string, string>()
    const dates = new Map<string, { id: string; version: string; date: string }>()
    for (const m of c.models) {
      const id = modelKey(m.id)
      if (!id) throw Error('モデル台帳のモデル名を確認できません。')
      if (isListedModel(m)) listed.set(id, m.id)
      for (const { version, date } of m.retirements ?? []) {
        if (!version.trim() || !validDay(date))
          throw Error('モデルの版と廃止日を確認できません。前回の情報を維持します。')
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
  if (!after.listed.size) throw Error('提供中のモデル一覧が空です。')
  // Compare the parsed retirement dates with the captured source cells before
  // replacing dates and version names with relative labels for the model.
  if (refs) {
    for (const [, raw, name, version] of refs.retirement.values()) {
      const key = JSON.stringify([modelKey(name), version || '—'])
      const normalized = raw.replace(/\s+/g, ' ')
      const sourceDate = Date.parse(normalized.includes(',') ? normalized + ' UTC' : normalized)
      const current = after.dates.get(key)
      if (!current || !Number.isFinite(sourceDate) || Date.parse(current.date) !== sourceDate)
        throw Error('廃止日の原表と台帳のモデル版・日付が一致しません。')
    }
  }
  const initial = !before.listed.size && !before.dates.size
  // Version labels can be dates. Compare the original version on the server
  // and use a stable reference within the report for each model/version pair.
  const versions = new Map<string, string>()
  function versionRef(id: string, version: string) {
    if (!version || version === '—') return '版指定なし'
    const key = JSON.stringify([modelKey(id), version])
    if (!versions.has(key)) versions.set(key, '版' + (versions.size + 1))
    return versions.get(key)!
  }
  const added = [...after.listed].filter(([k]) => !before.listed.has(k)).map(([, id]) => id)
  const removed = [...before.listed].filter(([k]) => !after.listed.has(k)).map(([, id]) => id)
  const absent = [...before.dates]
    .filter(([k]) => !after.dates.has(k))
    .map(([, d]) => [d.id, versionRef(d.id, d.version)])
  const changed: string[][] = [],
    fresh: string[][] = []
  const byYear: Record<string, number> = {},
    bySource: Record<string, number> = {}
  const dates = [...after.dates].map(([key, { id, version, date }]) => {
    const old = before.dates.get(key)
    const label = versionRef(id, version)
    const change = !old
      ? initial
        ? '初回'
        : '新規'
      : old.date === date
        ? '同日継続'
        : date < old.date
          ? '前倒し'
          : '延期'
    if (!old) fresh.push([id, label])
    else if (old.date !== date) changed.push([id, label, change])
    const ref = refs?.retirement.get(JSON.stringify([id, version]))
    if (refs && (!ref || modelKey(ref[2]) !== modelKey(id) || (ref[3] || '—') !== version))
      throw Error('廃止日の原表とモデル版の対応を確認できません。')
    const pos = ref?.[0] ?? '?'
    const year = date.slice(0, 4)
    byYear[year] = (byYear[year] ?? 0) + 1
    bySource[pos[0]] = (bySource[pos[0]] ?? 0) + 1
    return [id, label, change, date <= data.asOf ? '取得日までに到来' : '取得日より後', pos]
  })
  // Validate each offering against the source cell. Report each distinct model
  // only once, even when it occurs in several deployment types and regions.
  const byType = new Map<string, Set<string>>()
  let verifiedCells = 0
  for (const m of data.models) {
    const proof = refs?.availability.get(m.id)
    const cells = new Set<string>()
    for (const { type, version, regions } of m.offerings ?? []) {
      if (!type.trim() || !version.trim() || !regions.length)
        throw Error('モデルの提供形態、版、地域を確認できません。')
      for (const region of regions) {
        const key = offeringKey(type, version, region)
        const ref = proof?.get(key)
        if (
          refs &&
          (!ref ||
            modelKey(ref[1]) !== modelKey(m.id) ||
            ref[2] !== version ||
            ref[3] !== region ||
            ref[4] !== '✅' ||
            refs.tables.get(ref[0].split('.')[0])?.heading !== type)
        )
          throw Error('提供形態別の原表とモデル版・地域の対応を確認できません。')
        cells.add(key)
      }
      const ids = byType.get(type) ?? new Set<string>()
      ids.add(modelKey(m.id))
      byType.set(type, ids)
    }
    if (proof && cells.size !== proof.size)
      throw Error('提供形態別の原表とモデル版・地域の件数が一致しません。')
    verifiedCells += cells.size
  }
  if (refs && [...refs.availability.values()].reduce((n, rows) => n + rows.size, 0) !== verifiedCells)
    throw Error('提供形態別の原表にある掲載行が台帳にありません。')
  const listings = [...after.listed].map(([key, id]) => {
    const ref = refs?.availability.get(id)?.values().next().value
    if (refs && (!ref || modelKey(ref[1]) !== key || !ref[2] || ref[4] !== '✅'))
      throw Error('提供状況の原表と掲載モデルの対応を確認できません。')
    return [
      id,
      ref?.[0] ?? '?',
      ref ? versionRef(id, ref[2]) : '代表版未確認',
      ref?.[3] ?? '',
      before.listed.get(key) ?? '',
    ]
  })
  function blocks(rows: string[][]) {
    return Array.from({ length: Math.ceil(rows.length / 10) }, (_, i) => {
      const part = rows.slice(i * 10, i * 10 + 10)
      return { 先頭番号: i * 10 + 1, 件数: part.length, 行: part }
    })
  }
  const merged = mergeCatalog(prior, data)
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
  const combined = snapshot(merged)
  const total = combined.dates.size
  const reached = [...after.dates.values()].filter(({ date }) => date <= data.asOf).length
  const future = dates.filter((row) => row[3] === '取得日より後').length
  if (
    combined.listed.size !== after.listed.size ||
    [...after.listed.keys()].some((id) => !combined.listed.has(id)) ||
    before.listed.size + added.length !== listings.length + removed.length ||
    before.dates.size + fresh.length !== total ||
    total !== dates.length + absent.length ||
    reached + future !== dates.length ||
    [...before.dates, ...after.dates].some(
      ([key, entry]) => combined.dates.get(key)?.date !== (after.dates.get(key) ?? entry).date,
    )
  )
    throw Error('モデル台帳の掲載状況・廃止日と履歴に矛盾があります。')
  const summary =
    '掲載モデル ' +
    listings.length +
    (initial ? '件（初回）' : '件（新規 ' + added.length + '件）') +
    '・廃止日 ' +
    dates.length +
    '件を確認' +
    serviceSummary
  return {
    text: JSON.stringify({
      集計: summary,
      比較区分: initial ? '初回取得。前回比較はできない' : '前回台帳との比較',
      原本照合: {
        掲載基準: '提供形態・版・地域の組み合わせが一つでもあれば掲載。同じモデルは1件と数える。',
        ...(refs
          ? {
              提供を確認した組合せ数: verifiedCells,
              組合せの単位: 'モデル・提供形態・版・地域',
              廃止日を照合したモデル版数: refs.retirement.size,
            }
          : { 原表位置: '記録なし。入力された台帳の範囲で集計。' }),
        廃止日基準:
          '今回の公式表に廃止日がある各版について、取得日（UTC）以前を到来、取得日より後を未到来とする。前回のみの履歴は含めない。',
        取得日までに到来: reached,
        取得日より後: future,
        比較条件:
          '同じモデル・同じ版の前回廃止日より早ければ前倒し、遅ければ延期。掲載終了や日付の到来だけで個別配備の稼働状況は判定しない。',
      },
      出典: Object.fromEntries(data.source.split('\n').map((url, i) => ['ABC'[i], url])),
      ...(services && {
        サービス出典: data.serviceSource,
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
        サービス一覧の扱い: prior.services ? '前回一覧を維持' : '前回一覧なし',
      }),
      対象: 'Aのいずれかの提供形態・地域で✅があるモデル。掲載終了と廃止は別。配備・利用許可は変更しない。廃止日はB予定表・C履歴で日付確定の基盤モデル全版（掲載外含む）。',
      提供形態別の掲載数_重複あり: Object.fromEntries([...byType].map(([type, ids]) => [type, ids.size])),
      照合方法:
        'VIVANTがモデルIDの空白とハイフンを除き小文字化し、掲載はID、廃止日はIDと版で照合。実在する日付で、今回の表内に同じ版の廃止日が複数あれば一致することを確認済み。' +
        '版番号は資料内の参照で、新旧順や実際の版名を表さない。原表位置は資料記号・HTML表番号・行番号。掲載は提供を確認した版と地域の一例を示す。',
      掲載照合: {
        前回: before.listed.size,
        継続: listings.length - added.length,
        [initial ? '初回' : '新規']: added.length,
        掲載終了: removed.length,
        今回: listings.length,
      },
      廃止日照合: {
        前回台帳: before.dates.size,
        同日継続: dates.length - fresh.length - changed.length,
        [initial ? '初回' : '新規']: fresh.length,
        日付変更: changed.length,
        前倒し: changed.filter((row) => row[2] === '前倒し').length,
        延期: changed.filter((row) => row[2] === '延期').length,
        今回表になく履歴保持: absent.length,
        今回公式: dates.length,
        反映後台帳: total,
        今回公式の年別: byYear,
        今回公式の出典別: bySource,
      },
      [initial ? '初回掲載' : '新規掲載']: added,
      掲載終了: removed,
      [initial ? '廃止日初回_モデル版' : '廃止日新規_モデル版']: fresh,
      廃止日変更_モデル版方向: changed,
      今回未掲載の履歴保持_モデル版: absent,
      掲載原表の区分と列見出し: Object.fromEntries(refs?.tables ?? []),
      掲載列: ['今回ID', '原表位置', '代表版参照', '代表地域', '前回台帳の掲載ID（空欄は掲載なし）'],
      掲載根拠: blocks(listings),
      廃止日列: ['今回ID', '版参照', '比較区分', '取得日との関係', '原表位置'],
      廃止日根拠: blocks(dates),
    }),
    publication: { feed: { id: 'catalog', asOf: data.asOf, data: merged }, summary },
  }
}

export function presetSources(catalog = currentCatalog()) {
  return {
    prices: (signal: AbortSignal, options?: MatchOptions) => fetchOfficialRates(signal, catalog, options),
    catalog: fetchOfficialCatalog,
  }
}

export async function preparePreset(
  state: Session,
  job: Assignment,
  signal: AbortSignal,
  sources = presetSources(),
  costs?: () => Promise<CostGroup[]>,
  writer?: Pick<Parameters<typeof writeBoardDraft>[0], 'resolve' | 'update'> & {
    presetChoice?: ExecutionChoice
    priceMatch?: PriceInference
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
  if (id === 'prices') {
    const report = { accepted: 0, reused: 0, pending: [] }
    const rows = await sources.prices(AbortSignal.any([signal, AbortSignal.timeout(120000)]), {
      prior: currentRates(),
      infer: writer?.priceMatch,
      report,
      owner: signal,
    })
    signal.throwIfAborted()
    return prices(rows, new Date().toISOString(), report)
  }
  if (id === 'catalog') {
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)])
    const result = catalog(await sources.catalog(fetchSignal))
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
  const facts = meetingFacts(jobs, (await costs?.()) ?? [])
  // Compare role labels before any model call. Masked names neither prove
  // nor disprove overlapping responsibilities.
  const roleNumbers = new Map<string, number>()
  for (const j of jobs) {
    for (const { role } of j.steps) {
      if (!roleNumbers.has(role)) roleNumbers.set(role, roleNumbers.size + 1)
    }
  }
  const now = Date.now()
  const daily = id === 'daily' ? dailyRetirements(jobs, state.setup, now) : undefined
  function timing(at?: string) {
    if (!at) return '記録なし'
    const time = Date.parse(at)
    if (!Number.isFinite(time)) return '未確認'
    return time <= now ? '点検時刻に到達' : '点検時刻の前'
  }
  // Only operating metrics. Never embed prior agendas or meeting transcripts recursively.
  return {
    text: JSON.stringify({
      出典: 'VIVANT業務台帳',
      計測範囲: meetingScope,
      範囲: eligible
        ? '横断改善が可能な通常業務のみ。定例業務は対象外'
        : '運用中の全業務。定例業務も日次改善の対象',
      対象件数: jobs.length,
      対象区分: !jobs.length
        ? '対象なし'
        : eligible && jobs.length < 2
          ? '業務間比較の対象不足'
          : '対象あり',
      ...(eligible && {
        職務の照合: '職務番号の一致は名称の一致のみ。作業の重複、同一担当、業務統合の根拠は別途確認する。',
      }),
      ...(daily && {
        職務の照合:
          '業務は「番号」で、各工程は業務番号と工程順（1から）で参照。職務と職務番号は工程順。名称が伏字でも業務番号と職務番号で示せる。職務番号の一致は名称の一致だけを表し、同一人物や作業の重複は示さない。',
        廃止予定の点検: daily.summary,
      }),
      業務: jobs.map((j, i) => {
        const notices = assignmentMigrationNotices(j, state.setup)
        return {
          ...facts[i],
          職務: j.steps.map((s) => meetingLabel(s.role)),
          職務番号: j.steps.map((s) => roleNumbers.get(s.role)),
          ...(daily && { 廃止日点検: daily.rows[i] }),
          モデル移行: notices.length
            ? daily
              ? '移行検討対象あり'
              : '廃止予定の候補あり'
            : '候補の記録なし',
          モデル移行候補: notices,
          次の点検: timing(j.nextReviewAt),
        }
      }),
      注記: '対象なし・実績なしの場合はその事実を報告。実際の投票・配置替えはこの資料作成では行わない。',
    }),
  }
}

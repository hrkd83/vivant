import type { OfficialRate, PriceReview } from './schema.ts'
import { serviceMeter } from './serviceRates.ts'
import { meterKey } from './foundryCatalog.ts'

type Row = PriceReview['rows'][number]
const labels = {
  initial: '初回・比較不可',
  added: '新規・比較不可',
  increase: '値上げ',
  decrease: '値下げ',
  unchanged: '同額',
} as const

// Compare the same basket of usage, never the actual bills for two periods.
export function priceImpact({ initial, rows }: PriceReview): string {
  if (initial) return '初回取得のため、前回との差額は比較できません。'
  const changes = new Set(rows.map((row) => row.change))
  if (!rows.length || changes.has('initial')) return '比較に必要な前回の単価がありません。'
  if (changes.size === 1 && changes.has('unchanged')) {
    if (!rows.every((row) => row.previous?.yen === row.current.yen))
      return '前回と今回の単価を再確認してください。'
    return '全件同額です。各課金項目の利用量が同じなら、単価変更による差額は0円です。'
  }

  const up = changes.has('increase')
  const down = changes.has('decrease')
  const impact = []
  if (up && down) impact.push('値上げと値下げがあり、合計の増減は項目ごとの利用量で決まります。')
  else if (up || down)
    impact.push(
      (up
        ? '値上げ対象を同じ量だけ使うと費用が増えます。'
        : '値下げ対象を同じ量だけ使うと費用が減ります。') +
        '差額の試算には変更項目ごとの利用量が必要です。',
    )
  else if (changes.has('unchanged')) impact.push('既存項目はすべて同額です。')
  if (changes.has('added')) impact.push('新規項目は前回の単価がなく、比較対象外です。')
  return impact.join('')
}

// A billing quantity such as 1M has no meaning without its dimension.
function unitLabel(r: OfficialRate) {
  const service = serviceMeter(r)
  if (service) return r.unit + '（' + service.quantity + '）'
  if (r.unit === '1 Hour') return '1 Hour（1時間）'
  if (r.meter.endsWith(' Tokens')) return r.unit === '1M' ? '1M（100万トークン）' : '1K（1,000トークン）'
  return r.unit
}

// The adapter has already matched product, SKU and meter. Check both
// snapshots here, including historical rates loaded from persistent storage.
function index(rates: OfficialRate[], at: number) {
  const entries = new Map<string, OfficialRate>()
  for (const rate of rates) {
    if (entries.has(rate.meterId)) throw Error('公式単価IDの重複があります。')
    if (
      !rate.meterId?.trim() ||
      !rate.model?.trim() ||
      !rate.meter?.trim() ||
      !['global', 'eastus2'].includes(rate.region) ||
      !['1M', '1K', '1 Hour'].includes(rate.unit) ||
      !Number.isFinite(rate.yen) ||
      rate.yen <= 0 ||
      !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(rate.effective) ||
      !(Date.parse(rate.effective) <= at) ||
      new Date(rate.effective.slice(0, 10)).toISOString().slice(0, 10) !== rate.effective.slice(0, 10)
    )
      throw Error('公式単価の必須項目、地域、単位、金額または適用日を確認できません。')
    entries.set(rate.meterId, rate)
  }
  return entries
}

// Exact prices and dates belong to the local audit record. Only the
// comparison and the results of the checks below enter model requests.
export function reviewPrices(rates: OfficialRate[], prior: OfficialRate[], asOf: string) {
  if (!rates.length) throw Error('公式単価が空です。')
  const at = Date.parse(asOf)
  const before = index(prior, at)
  const after = index(rates, at)
  for (const id of before.keys())
    if (!after.has(id)) throw Error('前回取得した課金項目に欠落があります。前回値を維持します。')
  const initial = !before.size
  const rows = rates.map((current, i): Row => {
    const old = before.get(current.meterId)
    const base = { ref: '行' + (i + 1), current, unitLabel: unitLabel(current) }
    if (!old) return { ...base, change: initial ? 'initial' : 'added' }
    if (
      current.unit !== old.unit ||
      current.model !== old.model ||
      current.kind !== old.kind ||
      meterKey(current) !== meterKey(old) ||
      current.region !== old.region ||
      Date.parse(current.effective) < Date.parse(old.effective)
    )
      throw Error('単価の対応や適用日に矛盾があります。')
    const previous = { yen: old.yen, effective: old.effective }
    if (current.yen === old.yen) return { ...base, previous, change: 'unchanged' }
    const percent = ((current.yen - old.yen) / old.yen) * 100
    if (!Number.isFinite(percent)) throw Error('単価の変化率を確認できません。')
    return {
      ...base,
      previous,
      change: current.yen > old.yen ? 'increase' : 'decrease',
      changePercent: Number(percent.toPrecision(6)),
    }
  })
  const priceReview: PriceReview = { asOf, initial, rows }
  const models = new Set(rows.map((r) => r.current.model))
  const units = new Map<string, Map<string, number>>()
  for (const { current, unitLabel } of rows) {
    const counts = units.get(unitLabel) ?? new Map<string, number>()
    counts.set(current.model, (counts.get(current.model) ?? 0) + 1)
    units.set(unitLabel, counts)
  }
  const breakdown = Array.from(units, ([単位, counts]) => ({
    単位,
    課金項目数: [...counts.values()].reduce((sum, count) => sum + count, 0),
    モデル別件数: Object.fromEntries(counts),
  }))
  const count = (kind: Row['change']) => rows.filter((r) => r.change === kind).length
  const increases = count('increase'),
    decreases = count('decrease')
  // Reconcile the report with the two local tables, independently of row
  // ordering. Do not include raw meter IDs, timestamps or rates in this proof.
  let sameDate = 0,
    laterDate = 0
  for (const [id, old] of before) {
    const current = after.get(id)!
    if (Date.parse(current.effective) === Date.parse(old.effective)) sameDate++
    else if (Date.parse(current.effective) > Date.parse(old.effective)) laterDate++
  }
  const comparable = increases + decreases + count('unchanged')
  const unpaired = count('initial') + count('added')
  const applied = rates.filter((r) => Date.parse(r.effective) <= at).length
  const positive = rates.filter((r) => Number.isFinite(r.yen) && r.yen > 0).length
  if (
    comparable !== before.size ||
    comparable !== sameDate + laterDate ||
    comparable + unpaired !== after.size ||
    applied !== after.size ||
    positive !== after.size ||
    breakdown.reduce((sum, unit) => sum + unit.課金項目数, 0) !== after.size
  )
    throw Error('単価の原本と比較区分・適用日・単位別の件数が一致しません。')
  const summary =
    models.size +
    'モデル・サービス、計' +
    rows.length +
    '件の公式単価' +
    (initial
      ? '（初回取得・比較不可）'
      : '（追加' + count('added') + '件・価格変更' + (increases + decreases) + '件）')
  const text = JSON.stringify({
    出典: 'Azure Retail Prices API',
    対象: '円建て従量料金。税・契約割引を含まない概算用。長文用料金は短文用試算と区別する。',
    集計: summary,
    原本照合: {
      対象: '今回採用した円建て従量単価。件数は課金項目単位。金額・適用日時・課金IDはVIVANT内で照合する。',
      適用基準: '適用開始日時が今回の取得時点以前なら適用済み。同時刻を含む。',
      今回の課金ID数: after.size,
      有限で正の単価: positive,
      取得時点で適用済み: applied,
      比較条件:
        '前回台帳と課金IDで対応付け、モデル・課金項目・課金区分・地域・単位の一致を確認。対応した行だけで単価の増減を判定する。',
      比較可能: comparable,
      前回値なし: unpaired,
      ...(initial
        ? {}
        : {
            適用開始の前回比: { 同時刻: sameDate, 前回より後: laterDate },
            計算方法: '変化率は（今回単価－前回単価）÷前回単価×100。増減の方向は丸める前の単価で判定する。',
          }),
    },
    検証結果: {
      対象: '採用した課金項目のみ。未掲載項目の値は不明',
      課金項目: '販売SKU・課金項目・モデル・単位を照合済み、ID重複なし',
      金額: '有限の正の値',
      適用日: '取得時点で適用済み',
      単価変更の影響: priceImpact(priceReview),
      前回照合: initial ? '初回のため対象外' : '同じ課金項目で照合済み、欠落・対応の矛盾・適用日の後退なし',
    },
    単位別内訳: breakdown,
    課金項目の検算: breakdown.map((u) => u.課金項目数).join(' + ') + ' = ' + rows.length,
    比較基準: initial ? '初回取得。前回値がないため価格変動の比較はできない' : '前回反映した台帳',
    前回比: initial
      ? null
      : {
          前回件数: before.size,
          新規: count('added'),
          同額: count('unchanged'),
          値上げ: increases,
          値下げ: decreases,
        },
    明細の列: ['参照', 'モデル', '課金項目', '地域', '単位', '比較', '増減時の変化率（%・概算）'],
    検証済み明細: rows.map(({ ref, current, unitLabel, change, changePercent }) => [
      ref,
      current.model,
      current.meter,
      current.region,
      unitLabel,
      labels[change],
      changePercent ?? null,
    ]),
  })
  return { priceReview, text, summary }
}

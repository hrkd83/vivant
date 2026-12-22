import { useState } from 'react'
import { priceImpact } from '../server/priceReview'
import { serviceMeter } from '../server/serviceRates'
import type { PriceReview } from '../server/schema'
import './PriceDetails.css'

const timestamp = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  dateStyle: 'medium',
  timeStyle: 'short',
})
const yen = new Intl.NumberFormat('ja-JP', { maximumSignificantDigits: 17 })
const percent = new Intl.NumberFormat('ja-JP', { maximumSignificantDigits: 6, signDisplay: 'exceptZero' })
const labels = {
  initial: '比較なし',
  added: '新規',
  increase: '値上げ',
  decrease: '値下げ',
  unchanged: '同額',
}

function Price({ rate }: { rate: PriceReview['rows'][number]['previous'] }) {
  if (!rate) return <>—</>
  return (
    <>
      {yen.format(rate.yen)} 円
      <small>
        <time dateTime={rate.effective}>{rate.effective.slice(0, 10)}</time> 適用
      </small>
    </>
  )
}

// Always use the reviewed snapshot for this run, even when a newer price list is available.
export function PriceDetails({ review }: { review: PriceReview }) {
  const [changesOnly, setChangesOnly] = useState(false)
  const { rows, initial, asOf } = review
  const changes = rows.filter((row) => row.change !== 'unchanged' && row.change !== 'initial')
  const added = changes.filter((row) => row.change === 'added').length
  return (
    <details className="price-details">
      <summary>
        Vivantが検証した単価明細　{rows.length}件
        {!initial && '　新規 ' + added + '件・価格変更 ' + (changes.length - added) + '件'}
        <span className="price-impact">{priceImpact(review)}</span>
      </summary>
      <div className="row wrap">
        <small>
          Azure Retail Prices API の公開従量料金（税・契約割引を除く）　
          <time dateTime={asOf}>{timestamp.format(new Date(asOf))} JST</time> 取得
        </small>
        {!!changes.length && changes.length < rows.length && (
          <label>
            <input
              type="checkbox"
              checked={changesOnly}
              onChange={(event) => setChangesOnly(event.target.checked)}
            />
            新規・価格変更のみ
          </label>
        )}
      </div>
      <ul aria-label="反映した単価明細" tabIndex={0}>
        {(changesOnly ? changes : rows).map(
          ({ ref, current, previous, unitLabel, change, changePercent }) => (
            <li key={ref}>
              <div>
                <code>{ref}</code> <b>{current.model}</b>
                {serviceMeter(current) && <small>{serviceMeter(current)?.label}</small>}
                <small>{current.meter}</small>
                {current.skuMismatch && <small>SKU 名に相違あり・製品と SKU の ID を照合済み</small>}
                <small>
                  {current.region}　／　{unitLabel}
                </small>
              </div>
              <dl>
                <div>
                  <dt>前回</dt>
                  <dd>
                    <Price rate={previous} />
                  </dd>
                </div>
                <div>
                  <dt>今回</dt>
                  <dd>
                    <Price rate={current} />
                  </dd>
                </div>
                <div>
                  <dt>前回比</dt>
                  <dd data-change={change}>
                    {labels[change]}
                    {changePercent !== undefined && changePercent !== 0 && (
                      <span>{percent.format(changePercent)}%</span>
                    )}
                  </dd>
                </div>
              </dl>
            </li>
          ),
        )}
      </ul>
    </details>
  )
}

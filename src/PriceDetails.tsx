import { useState } from 'react'
import { priceImpact } from '../server/priceReview'
import type { PriceReview } from '../server/schema'
import { priceName, RateMatch } from './ModelFacts'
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
  const [matchedOnly, setMatchedOnly] = useState(false)
  const { rows, initial, asOf, matching } = review
  const changes = rows.filter((row) => row.change !== 'unchanged' && row.change !== 'initial')
  const added = changes.filter((row) => row.change === 'added').length
  const filtered = changesOnly ? changes : rows
  const visible = matchedOnly ? filtered.filter((row) => row.current.match) : filtered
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
      {matching && (
        <section className="price-matching" aria-label="AI突合の結果">
          <div className="row wrap">
            <b>AI突合</b>
            <span>今回の採用 {matching.accepted}件</span>
            <span>前回分の再照合 {matching.reused}件</span>
            <span>保留 {matching.pending.length}グループ</span>
            {rows.some((row) => row.current.match) && (
              <label>
                <input
                  type="checkbox"
                  checked={matchedOnly}
                  onChange={(event) => setMatchedOnly(event.target.checked)}
                />
                AI突合のみ
              </label>
            )}
          </div>
          {matching.failed && (
            <p>AI突合を完了できなかったため、Vivantが検証できた単価のみを反映しました。</p>
          )}
          {!!matching.pending.length && (
            <ul className="price-pending" aria-label="Azureの公開名と保留理由" tabIndex={0}>
              {matching.pending.map(({ name, reason }, index) => (
                <li key={index}>
                  <b>{name}</b>
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <ul aria-label="反映した単価明細" tabIndex={0}>
        {!visible.length && <li>絞り込み条件に合う単価がありません。</li>}
        {visible.map(({ ref, current, previous, unitLabel, change, changePercent }) => (
          <li key={ref}>
            <div>
              <code>{ref}</code> <b>{current.model}</b>
              <small>{priceName(current)}</small>
              <small>{current.meter}</small>
              {current.skuMismatch && <small>SKU 名に相違あり・製品と SKU の ID を照合済み</small>}
              <small>
                {current.region}　／　{unitLabel}
              </small>
              <RateMatch match={current.match} />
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
        ))}
      </ul>
    </details>
  )
}

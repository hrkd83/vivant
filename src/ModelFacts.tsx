import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, X } from 'lucide-react'
import { modelKey } from '../server/foundryCatalog'
import { serviceMeter } from '../server/serviceRates'
import { interactive } from '../server/azureServices'
import { pluginStatus } from './ModelPlugin'
import { serviceOf } from './connectionCategories'
import type {
  AzureService,
  Dashboard,
  ModelAvailability,
  ModelConnection,
  ModelPlugin,
  OfficialCatalog,
  OfficialRate,
} from '../server/schema'
import './ModelFacts.css'

type Entry = OfficialCatalog['models'][number]
export type Facts = {
  entry?: Entry
  service?: AzureService
  rates: OfficialRate[]
  check?: ModelAvailability
  plugin?: ModelPlugin
}
export type CatalogIndex = ReturnType<typeof indexCatalog>

// Only the server's import is authoritative. A failed first import leaves
// the catalog empty until the maintenance task can fetch the official data.
export function indexCatalog(data: Dashboard) {
  const catalog: OfficialCatalog = data.officialCatalog ?? { asOf: '', source: '', region: '', models: [] }
  const directory = new Map(catalog.models.map((m) => [modelKey(m.id), m]))
  const services = new Map(catalog.services?.map((s) => [s.id, s]))
  const plugins = new Map(data.modelPlugins?.map((m) => [modelKey(m.id), m]))
  const checks = new Map(data.availability?.map((c) => [modelKey(c.model), c]))
  const prices = new Map<string, OfficialRate[]>()
  for (const r of data.rates ?? []) {
    const key = modelKey(r.model)
    if (!prices.has(key)) prices.set(key, [])
    prices.get(key)!.push(r)
  }
  function facts(...ids: string[]): Facts {
    const keys = ids.map(modelKey)
    const plugin = keys.map((id) => plugins.get(id)).find(Boolean)
    const service = plugin && serviceOf(plugin)
    return {
      entry: service ? undefined : keys.map((id) => directory.get(id)).find(Boolean),
      service: service ? services.get(service) : undefined,
      plugin,
      check: keys.map((id) => checks.get(id)).find(Boolean),
      rates: keys.map((id) => prices.get(id)).find(Boolean) ?? [],
    }
  }
  return {
    catalog,
    directory,
    plugins,
    managed: !!data.modelPlugins,
    facts,
    priceUpdate: data.presets?.find((p) => p.id === 'prices'),
    catalogUpdate: data.presets?.find((p) => p.id === 'catalog'),
  }
}

function prettyDate(date: string) {
  const timestamp = Date.parse(date)
  if (!Number.isFinite(timestamp) || date.length === 10) return date
  return (
    new Date(timestamp).toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo',
      dateStyle: 'medium',
      timeStyle: 'short',
    }) + ' JST'
  )
}
export function Source({ catalog }: { catalog: Pick<OfficialCatalog, 'asOf' | 'source'> }) {
  const { asOf, source } = catalog
  if (!asOf) return null
  const links = source
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return (
    <small className="catalog-source">
      <time dateTime={asOf}>{prettyDate(asOf)}</time> 時点
      {links.map((url) =>
        /^https:\/\/(?:[a-z0-9-]+\.)*(?:microsoft|azure)\.com\//i.test(url) ? (
          <a key={url} href={url} target="_blank" rel="noreferrer">
            {url.endsWith('/retired-models')
              ? '廃止済みモデル'
              : url.endsWith('/model-retirement-schedule')
                ? '廃止予定'
                : '公式情報'}{' '}
            <ExternalLink aria-hidden />
          </a>
        ) : (
          <span key={url}>{url}</span>
        ),
      )}
    </small>
  )
}

export function retirementDates(entry?: Entry) {
  const dates = [...(entry?.retirements ?? [])]
  if (
    entry?.retirement &&
    !dates.some((d) => d.date === entry.retirement && (!entry.version || entry.version === d.version))
  ) {
    dates.push({ version: entry.version ?? '', date: entry.retirement })
  }
  return dates.map((d) => {
    const timestamp = Date.parse(d.date)
    return {
      ...d,
      status: !Number.isFinite(timestamp) ? '未確認' : timestamp <= Date.now() ? '廃止済み' : '廃止予定',
    }
  })
}

export function offeringTypes(entry: Entry) {
  if (entry.offerings?.length) return [...new Set(entry.offerings.map((item) => item.type))]
  // Older ledgers only tracked the Global Standard table.
  return entry.globalStandard ? ['Global Standard'] : []
}

function Offerings({ entry }: { entry: Entry }) {
  if (!entry.offerings?.length)
    return (
      <>
        <dt>提供形態</dt>
        <dd>{offeringTypes(entry).join(' ／ ') || '未確認'}</dd>
        <dt>掲載地域（参考）</dt>
        <dd>{entry.regions.join('、') || '未確認'}</dd>
      </>
    )
  return (
    <>
      <dt>提供形態・版</dt>
      <dd>
        {entry.offerings.map(({ type, version, regions }) => (
          <details key={JSON.stringify([type, version])} className="catalog-offering">
            <summary>
              {type}　{version}（{regions.length}地域）
            </summary>
            <small>{regions.join('、')}</small>
          </details>
        ))}
      </dd>
    </>
  )
}
const kindNames = {
  input: '入力',
  output: '出力',
  cacheRead: 'キャッシュ読み取り',
  cacheWrite: 'キャッシュ書き込み',
  other: '従量課金',
}
const yen = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 10 })
export function priceName(rate: OfficialRate) {
  const service = serviceMeter(rate)
  if (service) return service.label
  if (rate.unit === '1 Hour' && /^gpt-(live|transcribe)/i.test(rate.model)) return '音声・利用時間'
  const context = / (ShortCo|ShCo|LongCo|LoCo|img|image|txt|text|audio) (Inp|Opt|Cd Inp|Cd Wr) /i.exec(
    rate.meter,
  )
  if (context) {
    const category = {
      shortco: '短文',
      shco: '短文',
      longco: '長文',
      loco: '長文',
      img: '画像',
      image: '画像',
      txt: 'テキスト',
      text: 'テキスト',
      audio: '音声',
    }[context[1].toLowerCase()]
    const mode = {
      inp: '入力',
      opt: '出力',
      'cd inp': 'キャッシュ読み取り',
      'cd wr': 'キャッシュ書き込み',
    }[context[2].toLowerCase()]
    if (category && mode) return category + '・' + mode
  }
  return kindNames[rate.kind]
}

export function RateMatch({ match }: Pick<OfficialRate, 'match'>) {
  if (!match) return null
  return (
    <>
      <small>
        <b>AI突合</b>　Vivantの照合根拠　{match.reason}
      </small>
      <small>
        製品　{match.product}　／　SKU　{match.sku}
      </small>
    </>
  )
}

function priceUnit(rate: OfficialRate) {
  const service = serviceMeter(rate)
  if (service) return service.quantity
  if (rate.unit === '1 Hour') return '時間'
  if (rate.perMillion !== undefined && rate.unit === '1M') return '100万トークン'
  if (rate.perMillion !== undefined && rate.unit === '1K') return '1,000トークン'
  return rate.unit
}

function RateList({ rates, index }: { rates: OfficialRate[]; index: CatalogIndex }) {
  const task = index.priceUpdate
  const model = rates[0]?.model
  return (
    <section className="catalog-rates">
      <h3>公開単価（円）</h3>
      {task?.status === 'error' && <p role="status">最新の取得に失敗しました。{task.summary}</p>}
      {task?.lastAt && task.status === 'done' && <small>取得日時　{prettyDate(task.lastAt)}</small>}
      {!rates.length ? (
        <p>
          {task?.status === 'done'
            ? '今回の取得では、対象地域の公開従量単価を照合できませんでした。'
            : '公開単価は未確認です。'}
        </p>
      ) : (
        <>
          <p>Azure の主な従量単価です。数量割引や契約割引は含みません。</p>
          {model === 'azure:catalog:immersive-reader' && (
            <p>月300万文字までは無料です。超過分に次の単価が適用されます。</p>
          )}
          {model === 'azure:catalog:foundry-iq' && (
            <p>
              Azure AI Search
              の検索容量とエージェント検索の単価です。エージェント検索は月5,000万トークンまで無料です。利用モデルの料金は別途かかります。
            </p>
          )}
          {model === 'azure:catalog:content-understanding' && (
            <p>生成モデルと埋め込みモデルの料金は別途かかります。</p>
          )}
          {rates.some((r) => r.skuMismatch) && (
            <p role="status">
              Azure の SKU 名と課金項目名が異なります。製品と SKU の ID を照合した参考価格です。
            </p>
          )}
          {rates.map((r) => (
            <div className="catalog-rate" key={r.meterId}>
              <div>
                <b>{priceName(r)}</b>
                <small title={r.meterId}>{r.meter}</small>
                <small>
                  {r.region}　·　{r.effective.slice(0, 10)} 適用
                </small>
                <RateMatch match={r.match} />
              </div>
              <div>
                <b>
                  {yen.format(r.yen)} 円 / {priceUnit(r)}
                </b>
                {r.perMillion !== undefined && r.unit !== '1M' && (
                  <small>100万トークン換算 {yen.format(r.perMillion)} 円</small>
                )}
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  )
}

type State = ModelConnection['status']
function statusText(check?: ModelAvailability, status?: State) {
  return check
    ? check.available
      ? '利用可'
      : '利用不可'
    : status === 'ready'
      ? '利用可'
      : status === 'unavailable'
        ? '提供外'
        : '未設定'
}

export function ModelStatus({ facts, status }: { facts?: Facts; status?: State }) {
  const check = facts?.check
  if (facts?.plugin) {
    const plugin = facts.plugin
    const { tone, label } = pluginStatus(plugin)
    return (
      <>
        <span data-status={tone} title={plugin.reason}>
          {label}
        </span>
        {plugin.status !== 'candidate' && (!serviceOf(plugin) || interactive(plugin.operation)) && (
          <small className="check-state" data-success={plugin.check?.ok}>
            {!plugin.check ? '接続未確認' : plugin.check.ok ? '接続確認成功' : '接続確認失敗'}
          </small>
        )}
      </>
    )
  }
  return (
    <span data-status={check ? (check.available ? 'ready' : 'unavailable') : (status ?? 'unconfigured')}>
      {statusText(check, status)}
    </span>
  )
}

export function ModelDetails({ index, facts, name }: { index: CatalogIndex; facts: Facts; name: string }) {
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])
  const { entry, rates, service } = facts
  if (!entry && !service && !rates.length) return null
  const title = facts.plugin && serviceOf(facts.plugin) ? 'サービス情報' : 'モデル情報'
  const availability =
    service && { available: '提供中', retiring: '廃止予定', retired: '廃止済み' }[service.state]
  const records = retirementDates(entry)
  const notice =
    records.find((d) => d.version && d.version === entry?.version) ??
    records.find((d) => d.status === '廃止予定') ??
    records[0]
  return (
    <>
      {service && service.state !== 'available' && (
        <small className="model-retirement">{availability}</small>
      )}
      {notice && (
        <small className="model-retirement">
          {notice.version && notice.version + '　'}
          {notice.status} <time dateTime={notice.date}>{notice.date.slice(0, 10)}</time>
          {records.length > 1 && '（ほか' + (records.length - 1) + '件）'}
        </small>
      )}
      <button
        className="link model-info"
        type="button"
        aria-haspopup="dialog"
        aria-label={name + ' の' + title + 'と単価'}
        onClick={() => setOpen(true)}
      >
        {title}
        {rates.length > 0 && '・単価'}
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="model-facts"
            aria-label={name + ' の' + title}
            onClose={() => setOpen(false)}
          >
            <header className="row">
              <h2>{name}</h2>
              <button
                type="button"
                className="link"
                aria-label="閉じる"
                autoFocus
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </header>
            {entry && <Source catalog={index.catalog} />}
            {service && (
              <>
                <Source catalog={{ asOf: index.catalog.servicesAsOf ?? '', source: service.url }} />
                {index.catalog.servicesWarning && <p role="status">{index.catalog.servicesWarning}</p>}
                <dl>
                  <dt>サービス名</dt>
                  <dd>{service.name}</dd>
                  <dt>提供状況</dt>
                  <dd>{availability}</dd>
                  <dt>接続ID</dt>
                  <dd>{facts.plugin?.id}</dd>
                  <dt>用途</dt>
                  <dd>{facts.plugin?.purpose}</dd>
                </dl>
              </>
            )}
            {entry && (
              <dl>
                <dt>モデルID</dt>
                <dd>{entry.id}</dd>
                <dt>提供元</dt>
                <dd>{entry.provider}</dd>
                <Offerings entry={entry} />
                {!entry.offerings?.length && entry.version && (
                  <>
                    <dt>バージョン</dt>
                    <dd>{entry.version}</dd>
                  </>
                )}
                <dt>廃止情報</dt>
                <dd>
                  {records.length
                    ? records.map((record, i) => (
                        <div key={i}>
                          {record.version && record.version + '　'}
                          {record.status}　{record.date.slice(0, 10)}
                        </div>
                      ))
                    : '未確認'}
                </dd>
                {!!entry.interfaces?.length && (
                  <>
                    <dt>対応API</dt>
                    <dd>{entry.interfaces.join(' ／ ')}</dd>
                  </>
                )}
              </dl>
            )}
            <RateList rates={rates} index={index} />
          </dialog>,
          document.body,
        )}
    </>
  )
}

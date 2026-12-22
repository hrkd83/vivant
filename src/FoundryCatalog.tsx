import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Database, Globe2, RefreshCw, Search } from 'lucide-react'
import { modelKey } from '../server/foundryCatalog'
import { TagButton, TagFilter, tagGroup, type TagGroup } from './ConnectionTags'
import { candidateCategories, serviceOf } from './connectionCategories'
import type { ModelConnection, ModelPlugin, OfficialCatalog } from '../server/schema'
import { PluginAction, type Configure } from './ModelPlugin'
import {
  ModelDetails,
  ModelStatus,
  Source,
  offeringTypes,
  retirementDates,
  type CatalogIndex,
} from './ModelFacts'
import './FoundryCatalog.css'

type Candidate = OfficialCatalog['models'][number] & {
  name?: string
  status?: ModelConnection['status']
  plugin?: ModelPlugin
}
const pageSize = 10
const coverage = (region: string) => ({
  local: (region === 'eastus2' ? 'East US 2' : region) + ' 掲載',
  other: '他地域で確認',
  documented: '公式資料に掲載',
  unknown: '提供未確認',
})

export { modelKey }

function rank(model: Candidate) {
  if (model.plugin?.reason) return 2
  return model.plugin?.usage ? 0 : 1
}

// The local index describes catalog listings only. Connection status always
// comes from the dashboard, including dedicated chat and board deployments.
export function catalogCandidates(
  catalog: ModelConnection[],
  registered: ReadonlySet<string>,
  { directory, plugins, managed }: CatalogIndex,
) {
  const result: Candidate[] = []
  if (managed) {
    for (const [key, plugin] of plugins) {
      if (plugin.status !== 'candidate' || serviceOf(plugin)) continue
      const match = directory.get(key)
      result.push({
        ...match,
        plugin,
        id: plugin.id,
        name: plugin.name,
        provider: match?.provider ?? '未確認',
        purpose: plugin.purpose,
        regions: match?.regions ?? [],
      })
    }
    return result.sort((a, b) => rank(a) - rank(b))
  }
  // Older dashboards expose a read-only connection list.
  const seen = new Set(registered)
  for (const model of catalog) {
    const aliases = [model.id, model.name, model.deployment ?? ''].filter(Boolean).map(modelKey)
    const present = aliases.some((alias) => seen.has(alias))
    for (const alias of aliases) seen.add(alias)
    if (present || model.status === 'ready') continue
    const match = directory.get(modelKey(model.id))
    const provider = model.id.startsWith('microsoft-')
      ? 'Microsoft'
      : /^(gpt-|text-embedding-)/.test(model.id)
        ? 'OpenAI'
        : '未確認'
    result.push({
      ...match,
      id: match?.id ?? model.id,
      name: model.name,
      status: model.status,
      provider: match?.provider ?? provider,
      regions: match?.regions ?? [],
      documented: match?.documented,
      interfaces: match?.interfaces,
      purpose: model.purpose,
    })
  }
  for (const [key, model] of directory) if (!seen.has(key)) result.push(model)
  return result
}

function availability(model: Candidate, region: string) {
  if (model.regions.includes(region)) return 'local'
  if (model.regions.length) return 'other'
  return model.documented ? 'documented' : 'unknown'
}

export function FoundryCatalog({
  candidates: additions,
  index,
  overrides,
  edit,
  configure,
  issue,
  refresh,
  busy,
}: {
  candidates: Candidate[]
  index: CatalogIndex
  overrides?: Record<string, string[]>
  edit: (group: TagGroup) => void
  configure: Configure
  issue?: string
  refresh: () => void
  busy: boolean
}) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [provider, setProvider] = useState('')
  const [area, setArea] = useState('')
  const [status, setStatus] = useState('')
  const [history, setHistory] = useState(false)
  const retired = index.managed
    ? [...index.directory]
        .filter(([key, m]) => !index.plugins.has(key) && (m.retirement || m.retirements?.length))
        .map(([, m]) => m)
    : []
  const historical = history && !!retired.length
  const candidates: Candidate[] = historical ? retired : additions
  const { region } = index.catalog
  const [page, setPage] = useState(1)
  const providers = [...new Set(candidates.map((m) => m.provider))].sort((a, b) => a.localeCompare(b))
  const terms = query.trim().split(/\s+/).map(modelKey).filter(Boolean)
  const tagged = candidates.map((m) => {
    const types = offeringTypes(m)
    const selected = m.offerings?.filter((o) => o.type === status)
    return {
      ...m,
      types,
      regions: selected?.length ? [...new Set(selected.flatMap((o) => o.regions))] : m.regions,
      facts: index.facts(m.id, m.name ?? m.id),
      group: tagGroup(
        'model:' + modelKey(m.id),
        m.name ?? m.id,
        m.plugin?.kind === 'voice' ? ['リアルタイム音声'] : candidateCategories(m),
        overrides,
      ),
    }
  })
  const types = [...new Set(tagged.flatMap((m) => m.types))].sort()
  const active = tagged.some((m) => m.group.values.includes(category)) ? category : ''
  useEffect(() => {
    if (category && !active) {
      setCategory('')
      setPage(1)
    }
  }, [category, active])
  const matches = tagged.filter(
    (m) =>
      (!active || m.group.values.includes(active)) &&
      (!provider || m.provider === provider) &&
      (!area || area === availability(m, region)) &&
      (!status ||
        m.types.includes(status) ||
        (status === 'unknown' && !m.types.length) ||
        (status === 'scheduled' && retirementDates(m).some((d) => d.status === '廃止予定')) ||
        (status === 'retired' && retirementDates(m).some((d) => d.status === '廃止済み')) ||
        (status === 'rates' && m.facts.rates.length > 0)) &&
      (!terms.length ||
        terms.every((term) =>
          [
            m.id,
            m.name,
            m.provider,
            m.purpose,
            m.plugin?.usage,
            m.version,
            ...m.types,
            ...(m.offerings ?? []).map((item) => item.version),
            ...(m.retirements ?? []).map((r) => r.version),
            ...m.group.values,
            ...(m.interfaces ?? []),
            ...m.regions,
          ].some((value) => value && modelKey(value).includes(term)),
        )),
  )
  const pages = Math.ceil(matches.length / pageSize)
  const current = Math.min(page, pages)
  const offset = Math.max(0, current - 1) * pageSize
  const clear = () => {
    setQuery('')
    setCategory('')
    setProvider('')
    setArea('')
    setStatus('')
    setPage(1)
  }
  const pending = index.managed && !index.directory.size
  return (
    <section
      className="surface stack foundry-candidates"
      id="foundry-candidates"
      aria-label="Foundry の追加候補"
      tabIndex={-1}
    >
      <div className="row wrap">
        <h2>
          <Globe2 aria-hidden />
          Foundry の追加候補 <span className="number">{additions.length}</span>
        </h2>
        <Source catalog={index.catalog} />
      </div>
      {pending && (
        <div className="plugin-catalog-state">
          <Database aria-hidden />
          <div>
            <h3>{issue ? 'モデル台帳を取得できませんでした' : 'モデル台帳を準備しています'}</h3>
            {issue && <p role="alert">{issue}</p>}
            <p>
              「Foundry モデル台帳の更新」が Microsoft Learn
              の提供情報と廃止情報を取得すると、ここに候補が表示されます。
            </p>
          </div>
          {issue && (
            <button className="secondary" type="button" onClick={refresh} disabled={busy}>
              <RefreshCw aria-hidden /> 再取得
            </button>
          )}
        </div>
      )}
      {!!retired.length && (
        <div className="catalog-switch" role="group" aria-label="台帳の表示">
          <button
            type="button"
            aria-pressed={!historical}
            onClick={() => {
              clear()
              setHistory(false)
            }}
          >
            追加候補
          </button>
          <button
            type="button"
            aria-pressed={historical}
            onClick={() => {
              clear()
              setHistory(true)
            }}
          >
            廃止情報のみ　{retired.length}件
          </button>
        </div>
      )}
      {historical ? (
        <p>
          現行の提供表に掲載されていないモデルの廃止予定・履歴です。版ごとの日付はモデル情報に記載しています。
        </p>
      ) : (
        !!candidates.length && (
          <p>
            {index.managed && '使いたいモデルの「登録」から接続先を指定できます。'}
            モデル情報で提供形態ごとの版と地域、廃止予定、公開単価を確認できます。
          </p>
        )
      )}
      {!pending && index.catalogUpdate?.status === 'error' && (
        <small role="status">直近の更新に失敗しました。{index.catalogUpdate.summary}</small>
      )}
      {!candidates.length ? (
        !pending && <p className="note">追加できるモデルはありません。</p>
      ) : (
        <>
          <TagFilter
            label="追加候補のカテゴリ"
            groups={tagged.map((m) => m.group)}
            active={active}
            select={(tag) => {
              setCategory(tag)
              setPage(1)
            }}
          />
          <div className="catalog-filters">
            <label>
              <Search aria-hidden />
              <input
                type="search"
                aria-label="追加候補を検索"
                placeholder="モデルID・提供形態・用途・API・地域で検索"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setPage(1)
                }}
              />
            </label>
            <select
              aria-label="提供形態・廃止情報・単価"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value)
                setPage(1)
              }}
            >
              <option value="">すべての提供形態</option>
              <optgroup label="提供形態">
                {types.map((type) => (
                  <option value={type} key={type}>
                    {type}
                  </option>
                ))}
                <option value="unknown">提供形態未確認</option>
              </optgroup>
              <optgroup label="廃止情報・単価">
                <option value="scheduled">廃止予定の版あり</option>
                <option value="retired">廃止済みの版あり</option>
                <option value="rates">公開単価あり</option>
              </optgroup>
            </select>
            <select
              aria-label="提供元"
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value)
                setPage(1)
              }}
            >
              <option value="">すべての提供元</option>
              {provider && !providers.includes(provider) && <option value={provider}>{provider}</option>}
              {providers.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <select
              aria-label="掲載地域"
              value={area}
              onChange={(e) => {
                setArea(e.target.value)
                setPage(1)
              }}
            >
              <option value="">掲載地域（参考）</option>
              {Object.entries(coverage(region)).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="row wrap catalog-counter">
            <div className="row wrap">
              <small role="status">
                {matches.length}件該当
                {!!matches.length &&
                  '　' + (offset + 1) + '–' + Math.min(offset + pageSize, matches.length) + '件目'}
              </small>
              {(query || provider || area || active || status) && (
                <button type="button" className="link" onClick={clear}>
                  条件を解除
                </button>
              )}
            </div>
            {pages > 1 && (
              <nav className="row" aria-label="追加候補のページ">
                <button
                  type="button"
                  className="secondary"
                  aria-label="前のページ"
                  disabled={current <= 1}
                  onClick={() => setPage(current - 1)}
                >
                  <ChevronLeft />
                </button>
                <select
                  aria-label="ページ番号"
                  value={current}
                  onChange={(e) => setPage(Number(e.target.value))}
                >
                  {Array.from({ length: pages }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} / {pages}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary"
                  aria-label="次のページ"
                  disabled={current === pages}
                  onClick={() => setPage(current + 1)}
                >
                  <ChevronRight />
                </button>
              </nav>
            )}
          </div>
          {matches.length ? (
            <table
              className="connection-table"
              aria-label={historical ? '廃止情報のみのモデル' : '追加候補のモデル'}
            >
              <thead>
                <tr>
                  <th scope="col">モデルID</th>
                  <th scope="col">カテゴリ</th>
                  <th scope="col">提供元</th>
                  <th scope="col">用途・対応API</th>
                  <th scope="col">提供形態</th>
                  <th scope="col">接続設定</th>
                </tr>
              </thead>
              <tbody>
                {matches.slice(offset, offset + pageSize).map((m) => (
                  <tr key={m.id}>
                    <th scope="row" aria-label={m.id}>
                      {m.name && m.name !== m.id ? (
                        <>
                          {m.name}
                          <small>{m.id}</small>
                        </>
                      ) : (
                        m.id
                      )}
                      <ModelDetails name={m.id} index={index} facts={m.facts} />
                    </th>
                    <td data-label="カテゴリ">
                      <TagButton group={m.group} edit={edit} />
                    </td>
                    <td data-label="提供元">{m.provider}</td>
                    <td data-label="用途・API">
                      <div>
                        {m.plugin?.usage && <b className="catalog-usage">{m.plugin.usage}</b>}
                        {m.purpose}
                        {!!m.interfaces?.length && <small>{m.interfaces.join(' ／ ')}</small>}
                      </div>
                    </td>
                    <td data-label="提供形態">
                      <div data-coverage={m.types.length ? 'listed' : 'unknown'}>
                        {m.types.includes(status) ? status : (m.types[0] ?? '未確認')}
                        {m.types.length > 1 && (
                          <small title={m.types.join(' ／ ')}>ほか{m.types.length - 1}形態</small>
                        )}
                        {area && m.regions.length > 0 && (
                          <details>
                            <summary>{coverage(region)[availability(m, region)]}（参考）</summary>
                            <small>{m.regions.join('、')}</small>
                          </details>
                        )}
                      </div>
                    </td>
                    <td className="connection-state">
                      {historical ? (
                        <span data-status="unconfigured">参照のみ</span>
                      ) : (
                        <ModelStatus facts={m.facts} status={m.status} />
                      )}
                      {m.plugin && <PluginAction plugin={m.plugin} configure={configure} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="note">条件に合う候補はありません。</p>
          )}
        </>
      )}
    </section>
  )
}

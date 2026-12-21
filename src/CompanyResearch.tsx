import { useState } from 'react'
import { BookOpenCheck } from 'lucide-react'
import type {
  CompanyProgress,
  CompanyResearch,
  CompanyStrategy,
  CompanySummary,
  CompanyTrait,
} from '../server/schema'
import { SourceLink } from './NarrativeSources'
import './CompanyResearch.css'

const confidence = { high: '高', medium: '中', low: '低' }
const status = { read: '読取済み', skipped: '対象外', failed: '取得失敗', pending: '未取得' }
const scopes = ['グループ全体', '企業単体']
const corrected = '利用者が訂正'

export function ResearchPlan({ report }: { report: CompanyProgress | CompanySummary }) {
  const traits = report.profile?.filter((trait) => trait.value !== '不明') ?? []
  if (!report.plan?.length && !traits.length) return null
  return (
    <div className="site-plan">
      {!!traits.length && (
        <p>
          <b>公開情報からの推定</b>
          {traits.map(({ value }) => value).join('、')}
        </p>
      )}
      {!!report.plan?.length && (
        <ul aria-label="資料の探索方針">
          {report.plan.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function DocumentReport({ summary }: { summary: CompanySummary }) {
  const docs = summary.documents ?? []
  const links = summary.externalLinks ?? []
  const cited = docs.filter((doc) => doc.used?.length)
  const others = docs.filter((doc) => !doc.used?.length)
  return (
    <>
      {!!docs.length && (
        <details>
          <summary>
            資料ごとの読取結果と見送り理由　{docs.length}件中{cited.length}件を引用
          </summary>
          <ul className="site-documents">
            {[...cited, ...others].map((doc, i) => (
              <li key={i}>
                <span data-used={!!doc.used?.length}>{doc.used?.length ? '引用' : status[doc.status]}</span>
                <div>
                  <SourceLink source={{ ...doc, name: doc.name || doc.url }} />
                  {doc.analysis ? (
                    <small>
                      {doc.analysis.model === 'read' ? 'Read' : 'Layout'}（対象ページ {doc.analysis.pages}）
                      {doc.analysis.status === 'used'
                        ? 'で解析'
                        : (doc.analysis.status === 'limit' ? 'は件数上限で見送り' : 'の解析に失敗') +
                          (doc.status === 'read' ? '。ローカルの本文を使用' : '')}
                    </small>
                  ) : doc.kind === 'pdf' && doc.status === 'read' ? (
                    <small>ローカルで読み取り</small>
                  ) : null}
                  {doc.used?.length ? <small>{doc.used.join('、')}</small> : null}
                  {doc.reason && <small>{doc.reason}</small>}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {!!links.length && (
        <details>
          <summary>自動取得の範囲外にある外部リンク　{links.length}件</summary>
          <small>内容を確認する場合は、リンク先を別のタブで開けます。</small>
          <ul className="site-documents">
            {links.map(({ url, name }, i) => (
              <li key={i}>
                <SourceLink source={{ url, name: name || url }} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}

function TraitEvidence({ trait }: { trait: CompanyTrait }) {
  if (trait.evidence.startsWith(corrected)) return <small>{trait.evidence}</small>
  return (
    <small>
      {trait.value !== '不明' && <>確度 {confidence[trait.confidence]}　</>}
      {trait.evidence} {trait.url && <SourceLink source={{ url: trait.url, name: '出典' }} />}
    </small>
  )
}

function StrategyEvidence({ item }: { item: CompanyStrategy }) {
  return (
    <details>
      <summary>原文と出典を確認{item.page && '　PDF ' + item.page + 'ページ'}</summary>
      <blockquote>{item.quote}</blockquote>
      <SourceLink source={item} page={item.page} />
    </details>
  )
}

type SelectionProps = {
  candidates: CompanyResearch
  selected?: CompanyResearch
  change: (research?: CompanyResearch) => void
}

// Keep the report intact. Only the URL, scope and explicitly selected items
// are candidates for registration. No crawl log or unused excerpt is sent.
export function ResearchSelection({ candidates, selected, change }: SelectionProps) {
  const { url } = candidates
  const active = selected?.url === url ? selected : undefined
  const [custom, setCustom] = useState(!!active?.scope && !scopes.includes(active.scope))
  const profile = active?.profile ?? []
  const strategy = active?.strategy ?? []
  const traits = [
    ...candidates.profile,
    ...profile.filter((row) => !candidates.profile.some((t) => t.label === row.label)),
  ]
  const matches = (a: CompanyStrategy, b: CompanyStrategy) => a.url === b.url && a.quote === b.quote
  const policies = [
    ...candidates.strategy,
    ...strategy.filter((row) => !candidates.strategy.some((s) => matches(row, s))),
  ]
  function updateTrait(label: string, item?: CompanyTrait) {
    if (!active) return
    const others = profile.filter((t) => t.label !== label)
    change({ ...active, profile: item ? [...others, item] : others })
  }
  return (
    <div className="site-selection">
      <label className="narrative-option">
        <input
          type="checkbox"
          checked={!!active}
          onChange={(e) => change(e.target.checked ? { url, profile: [], strategy: [] } : undefined)}
        />
        <span>
          {selected && !active ? '保存する調査元をこのURLに変更' : '登録時に調査元のURLを保存'}
          <small>{url}</small>
        </span>
      </label>
      {selected && !active && (
        <small>変更すると、以前の調査元（{selected.url}）と採用した参考情報を差し替えます。</small>
      )}
      {active && (
        <div className="site-scope-choice">
          <label htmlFor="company-scope">原則の適用範囲</label>
          <select
            id="company-scope"
            value={custom ? 'custom' : (active.scope ?? '')}
            onChange={(e) => {
              setCustom(e.target.value === 'custom')
              change({
                ...active,
                scope: e.target.value === 'custom' ? undefined : e.target.value || undefined,
              })
            }}
          >
            <option value="">指定なし</option>
            {scopes.map((scope) => (
              <option key={scope}>{scope}</option>
            ))}
            <option value="custom">事業・部門などを指定</option>
          </select>
          {custom && (
            <input
              aria-label="適用する事業・部門など"
              placeholder="対象の事業や部門など"
              maxLength={200}
              value={active.scope ?? ''}
              onChange={(e) => change({ ...active, scope: e.target.value })}
            />
          )}
        </div>
      )}
      {(!!traits.length || !!policies.length) && (
        <small>
          {active
            ? '参考情報は選んだ項目だけを保存します。推定に誤りがあれば、選択して訂正できます。'
            : '調査元のURLを保存すると、参考情報も選んで登録できます。'}
        </small>
      )}
      {!!traits.length && (
        <details>
          <summary>会社の特徴と推定の根拠　{profile.length}件を選択</summary>
          {traits.map((trait) => {
            const { label, value } = trait
            const choice = profile.find((item) => item.label === label)
            return (
              <div key={label} className="site-choice">
                <label className="narrative-option">
                  <input
                    type="checkbox"
                    checked={!!choice}
                    disabled={!active || (!choice && profile.length >= 12)}
                    onChange={(e) => updateTrait(label, e.target.checked ? trait : undefined)}
                  />
                  <span>
                    <b>{label}</b>　{value}
                  </span>
                </label>
                <TraitEvidence trait={trait} />
                {choice && (
                  <input
                    aria-label={label + 'の訂正'}
                    placeholder="確認した内容に訂正"
                    maxLength={200}
                    value={choice.value}
                    aria-invalid={!choice.value.trim()}
                    onChange={(e) =>
                      updateTrait(
                        label,
                        e.target.value === value
                          ? trait
                          : {
                              label,
                              value: e.target.value,
                              confidence: 'high',
                              evidence: corrected + '（推定は「' + value + '」）',
                            },
                      )
                    }
                  />
                )}
              </div>
            )
          })}
        </details>
      )}
      {!!policies.length && (
        <details>
          <summary>
            経営戦略の候補と出典　{policies.length}件中{strategy.length}件を選択
          </summary>
          {policies.map((item, i) => {
            const checked = strategy.some((s) => matches(s, item))
            return (
              <div key={i} className="site-choice">
                <label className="narrative-option">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!active || (!checked && strategy.length >= 6)}
                    onChange={() =>
                      active &&
                      change({
                        ...active,
                        strategy: checked ? strategy.filter((s) => !matches(s, item)) : [...strategy, item],
                      })
                    }
                  />
                  <span>{item.text}</span>
                </label>
                <StrategyEvidence item={item} />
              </div>
            )
          })}
        </details>
      )}
    </div>
  )
}

export function SelectedResearch({ research }: { research: CompanyResearch }) {
  const { url, scope, profile, strategy } = research
  return (
    <section className="site-selected">
      <h3>
        <BookOpenCheck aria-hidden />
        採用する参考情報{scope && '　' + scope}
      </h3>
      <SourceLink source={{ name: url, url }} />
      {profile.map((trait) => (
        <div key={trait.label}>
          <b>{trait.label}</b>　{trait.value}
          <TraitEvidence trait={trait} />
        </div>
      ))}
      {strategy.map((item, i) => (
        <div key={i}>
          <b>経営戦略</b>　{item.text}
          <StrategyEvidence item={item} />
        </div>
      ))}
    </section>
  )
}

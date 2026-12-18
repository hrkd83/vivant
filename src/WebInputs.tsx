import { isWebTool, webTools, webFields } from '../server/webTools'
import type { Dashboard, Source, Result } from '../server/schema'
import { BookOpen, ExternalLink } from 'lucide-react'

export function WebInputs({
  source,
  set,
  data,
}: {
  source: Source
  set: (next: Source) => void
  data: Dashboard
}) {
  const web = data.endpoints.filter((e) => e.protocol === 'WEB')
  const predefined = web.some((e) => !isWebTool(e.id))
  const mode = isWebTool(source.endpoint) ? webTools[source.endpoint].mode : undefined
  const fields = webFields(source.operation)
  const scoped = !!(fields.selector || fields.includePaths?.length || fields.excludePaths?.length)
  const update = (op: object | string) =>
    set({ ...source, operation: typeof op === 'string' ? op : JSON.stringify(op) })
  return (
    <div className="web-inputs stack">
      <label>
        Webの取得方法
        <select
          aria-label="Webの取得方法"
          required={!predefined}
          value={source.endpoint}
          onChange={(e) => set({ ...source, endpoint: e.target.value, operation: '' })}
        >
          <option value="">{predefined ? '登録済みの取得先からAIツナグが選定' : '取得方法を選択'}</option>
          {web.map((e) => (
            <option value={e.id} key={e.id}>
              {e.name}
            </option>
          ))}
        </select>
      </label>
      {mode === 'search' ? (
        <>
          <label>
            公開検索語
            <input
              required
              value={source.operation}
              onChange={(e) => update(e.target.value)}
              placeholder="例　Microsoft Foundry モデル廃止予定 site:learn.microsoft.com"
            />
          </label>
          <small>
            この検索語をResponses APIに渡します。検索はWeb
            IQで処理され、別料金がかかります。顧客名・社内資料・認証情報を含めないでください。
          </small>
        </>
      ) : mode ? (
        <>
          <label>
            公開ページのURL
            <input
              type="url"
              required
              value={fields.url}
              onChange={(e) => update({ ...fields, url: e.target.value })}
              placeholder="https://example.org/news/"
            />
          </label>
          {mode === 'scrape' && (
            <label>
              抽出する要素
              <input
                required
                value={fields.selector ?? ''}
                onChange={(e) => update({ ...fields, selector: e.target.value })}
                placeholder="例　table.price または #news"
              />
            </label>
          )}
          {mode === 'crawl' && (
            <label>
              開始ページを含む上限
              <select
                aria-label="開始ページを含む上限"
                value={fields.maxPages ?? 3}
                onChange={(e) => update({ ...fields, maxPages: Number(e.target.value) })}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n} disabled={scoped && n === 1}>
                    {n}ページ
                  </option>
                ))}
              </select>
            </label>
          )}
          <small>
            サイトの利用規約と二次利用の範囲を確認のうえ、公開HTTPSページを指定してください。ログインやアクセス制限を回避する取得は行いません。
          </small>
          {mode === 'crawl' && (
            <>
              <small>
                同一サイト・同じディレクトリ以下の直接リンクだけを対象に、robots.txt、nofollow、取得間隔を守って読み取ります。
              </small>
              {fields.maxPages === 1 ? (
                <small>リンク先の絞り込みには上限を2ページ以上にしてください。</small>
              ) : (
                <details>
                  <summary>巡回先と抽出箇所を絞る{scoped ? '（指定あり）' : ''}</summary>
                  <div className="stack">
                    <small>
                      指定すると開始ページはリンクの発見だけに使います。パスは /
                      から始め、複数の場合は1行に1つずつ指定してください。指定したパスとその配下が対象で、除外を優先します。
                    </small>
                    {(['includePaths', 'excludePaths'] as const).map((key) => {
                      const label = key === 'includePaths' ? '対象パス' : '除外パス'
                      return (
                        <label key={key}>
                          {label}
                          <textarea
                            rows={2}
                            aria-label={label}
                            placeholder={
                              key === 'includePaths' ? '/news/releases' : '/news/releases/archive'
                            }
                            value={fields[key]?.join('\n') ?? ''}
                            onBlur={(e) => {
                              const paths = e.target.value
                                .split('\n')
                                .map((item) => item.trim())
                                .filter(Boolean)
                              update({ ...fields, [key]: paths.length ? [...new Set(paths)] : undefined })
                            }}
                            onChange={(e) =>
                              update({
                                ...fields,
                                [key]: e.target.value ? e.target.value.split('\n') : undefined,
                              })
                            }
                          />
                        </label>
                      )
                    })}
                    <label>
                      各リンク先で抽出する要素
                      <input
                        placeholder="例　article または table.price"
                        value={fields.selector ?? ''}
                        onChange={(e) =>
                          update({
                            ...fields,
                            selector: e.target.value || undefined,
                          })
                        }
                      />
                    </label>
                  </div>
                </details>
              )}
            </>
          )}
          {mode === 'browser' && (
            <small>設定済みの隔離レンダラに取得したHTML、URL、許可されたスクリプトを送信します。</small>
          )}
        </>
      ) : (
        <small>試行前審議では、事前に登録された読み取り先だけをAIツナグが選びます。</small>
      )}
    </div>
  )
}

export function WebReferences({ result }: { result: Result }) {
  const items = result.webSources
  if (!items?.length) return null
  return (
    <section className="web-references">
      <h3>
        <BookOpen />
        参照したWeb情報
      </h3>
      {items.map(({ source, url, title, fetchedAt, scope }, i) => (
        <div key={i}>
          {scope && (
            <small>
              {source}　{scope}
            </small>
          )}
          <a href={url} target="_blank" rel="noreferrer noopener">
            {title}
            <ExternalLink />
          </a>
          <small>
            {source} ・ {new URL(url).hostname} ・{' '}
            {new Date(fetchedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })} JST 取得
          </small>
        </div>
      ))}
    </section>
  )
}

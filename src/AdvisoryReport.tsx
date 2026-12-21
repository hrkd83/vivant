import { useRef } from 'react'
import { Download } from 'lucide-react'
import { boardNames } from '../server/headquarters'
import { reportFrom } from '../server/advisoryReport'
import type { Result } from '../server/schema'
import reportStyle from './AdvisoryReport.css?inline'

// The document contains only the React-rendered, text-only report, never
// model-authored markup, links, assets, credentials or agent identifiers.
function downloadReport(article: HTMLElement, date: string) {
  const doc = document.implementation.createHTMLDocument('Vivant ｜ 外部接続の改善提案会議')
  doc.documentElement.lang = 'ja'
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const viewport = doc.createElement('meta')
  viewport.name = 'viewport'
  viewport.content = 'width=device-width,initial-scale=1'
  const policy = doc.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'"
  const styles = doc.createElement('style')
  styles.textContent =
    reportStyle +
    '\nbody{margin:0}@media screen{body{background:#0a1324}article{max-width:1120px;margin:auto}}@page{size:A4 landscape;margin:12mm}'
  doc.head.prepend(charset, policy, viewport)
  doc.head.append(styles)
  doc.body.append(doc.importNode(article, true))
  const html = '<!doctype html>\n' + doc.documentElement.outerHTML
  const href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = href
  a.download = 'Vivant_外部接続の改善提案_' + date + '.html'
  a.click()
  setTimeout(() => URL.revokeObjectURL(href), 30_000)
}

export function AdvisoryReport({ result }: { result: Result }) {
  const article = useRef<HTMLElement>(null)
  const report = reportFrom(result)
  if (!report) return <p>提案資料と検査の記録が揃っていません。</p>
  const { parts, tasks, date, decision, votes } = report
  const count = votes.filter((v) => v.support).length
  const summary = ['期待効果と負担', '人の判断'] as const
  const engineering = ['現状と根拠', '接続方式とデータ', '権限と管理', '準備手順', '検証と撤回'] as const
  function content(section: keyof typeof parts) {
    const rows = tasks[section]
    if (!rows?.length) return <p>{parts[section]}</p>
    return (
      <dl className="adv-tasks" aria-label={section + 'の役割分担案'}>
        {rows.map(({ id, label, text }, i) => (
          <div key={id + '-' + i}>
            <dt>
              <span>{id}</span>
              {label}
            </dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <>
      <style>{reportStyle}</style>
      <div className="row wrap">
        <strong>外部接続の改善提案会議</strong>
        <button
          type="button"
          className="secondary"
          onClick={() => article.current && downloadReport(article.current, date)}
        >
          <Download aria-hidden /> HTMLを保存
        </button>
      </div>
      <article className="advisory-report" ref={article} aria-label="接続改善の提案資料">
        <section className="adv-cover">
          <div className="adv-strip">
            <b>VIVANT　/　経営要旨</b>
            <time>{date}</time>
          </div>
          <div className="adv-verdict" data-support={decision === '検討を提案'}>
            <strong>{decision}</strong>
            <span>
              検討を支持　{count} / {votes.length}人
            </span>
          </div>
          <h3>{parts.題名}</h3>
          <p>{parts.経営要旨}</p>
          <div className="adv-summary">
            {summary.map((label) => (
              <div key={label}>
                <h4>{label}</h4>
                {content(label)}
              </div>
            ))}
          </div>
          <div className="adv-note">
            社内検討用　{Object.values(tasks).some((rows) => rows?.length) && '役割分担は提案段階です。'}
            接続先の追加や権限の変更には、人による判断と設定が必要です。
          </div>
        </section>
        <section className="adv-panel">
          <h3>技術担当者向けの確認事項</h3>
          {engineering.map((label, i) => (
            <div className="adv-row" key={label}>
              <h4>
                <span>0{i + 1}</span>
                {label}
              </h4>
              {content(label)}
            </div>
          ))}
        </section>
        <section className="adv-panel">
          <h3>役員ごとの判断</h3>
          {votes.map(({ role, support, reason }) => (
            <div className="adv-row" key={role}>
              <h4>
                {boardNames[role]}　{role}
                <span data-support={support}>{support ? '検討を支持' : '見送り'}</span>
              </h4>
              <p>{reason}</p>
            </div>
          ))}
        </section>
      </article>
    </>
  )
}

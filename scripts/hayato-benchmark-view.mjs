// The report is self-contained. No data from the benchmark is interpolated into JavaScript.
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  )
const num = (n, digits = 1) =>
  Number.isFinite(n) ? n.toLocaleString('ja-JP', { maximumFractionDigits: digits }) : '—'
const percent = (n) => (Number.isFinite(n) ? num(n) + '%' : '—')
const duration = (ms) => (Number.isFinite(ms) ? num(ms / 1000, 3) + ' 秒' : '—')
const yen = (n) => (Number.isFinite(n) ? num(n, 2) + ' 円' : '—')
const tone = (key) => {
  if (key === 'before') return 'current'
  if (key === 'judge') return 'decision'
  if (key === 'selection') return 'combined'
  return ['current', 'decision', 'combined', 'control'].includes(key) ? key : 'other'
}
const model = (v) => (v === 'primary' ? 'Luna' : v === 'sol' ? 'Sol' : esc(v || '—'))
const names = (roles) => (Array.isArray(roles) ? esc(roles.join('・') || '招集なし') : '—')
export const depth = (v) =>
  v === 'low' ? 'light' : v === 'medium' ? 'standard' : ['high', 'xhigh', 'max'].includes(v) ? 'deep' : ''
const depthName = (v) => (v === 'light' ? '低' : v === 'standard' ? '中' : v === 'deep' ? '高以上' : '—')
export const roleKey = (roles) => (Array.isArray(roles) ? JSON.stringify([...roles].sort()) : '')

function metric(title, arms, field, fmt, caption) {
  const max = ['accuracy', 'roles', 'stability'].includes(field)
    ? 100
    : Math.max(0.000001, ...arms.map((a) => (Number.isFinite(a[field]) ? a[field] : 0)))
  return `<section class="metric"><h3>${title}</h3>${arms
    .map(
      (a) => `
    <div class="${tone(a.key)} bar">
      <div><span>${esc(a.name)}</span><b>${fmt(a[field])}</b></div>
      <div class="track" aria-hidden="true"><i style="width:${Number.isFinite(a[field]) ? Math.max(0, Math.min(100, (a[field] * 100) / max)) : 0}%"></i></div>
    </div>`,
    )
    .join('')}<p>${caption}</p></section>`
}

function comparison(c, arms) {
  const entries = arms.map((a) => ({ arm: a, rows: c.predictions[a.key] ?? [] }))
  const keyFor = (p) => JSON.stringify([roleKey(p.roles), p.model, depth(p.effort)])
  const variant = entries.some(({ rows }) => new Set(rows.map(keyFor)).size > 1)
  const differed = entries[0].rows.some(
    (p, i) => entries[1]?.rows[i] && keyFor(p) !== keyFor(entries[1].rows[i]),
  )
  const mismatch = entries.some(({ rows }) => rows.some((p) => !p.correct))
  const hint = entries
    .map(
      ({ arm, rows }) =>
        `<span class="${tone(arm.key)} result"><span class="dot"></span>${esc(arm.name)} <b class="${rows.some((p) => !p.correct) ? 'miss' : ''}">${rows.length ? num(rows.filter((p) => p.correct).length) + '/' + num(rows.length) : '—'}</b></span>`,
    )
    .join('')
  const cell = (label, v, wrong = false) =>
    `<td data-title="${label}"${wrong ? ' class="miss"' : ''}>${v}</td>`
  const rows = entries
    .flatMap(({ arm, rows }) =>
      rows.map(
        (p, i) => `<tr class="${tone(arm.key)}">
    <th scope="row"><span class="dot"></span>${esc(arm.name)} · ${i + 1}回目</th>
    ${cell('専門担当', arm.key === 'selection' ? '対象外' : names(p.roles), arm.key !== 'selection' && roleKey(p.roles) !== roleKey(c.expectedRoles))}
    ${cell('最終モデル', model(p.model), p.model !== c.expectedModel)}
    ${cell('推論強度', esc(p.effort || '—'), depth(p.effort) !== c.expectedDepth)}
    ${cell('所要時間', duration(p.ms))}${cell('判定', p.error ? '受付失敗' : p.correct ? '一致' : '相違', !p.correct)}</tr>`,
      ),
    )
    .join('')
  const channel = c.channel === 'voice' ? '音声字幕' : c.channel === 'text' ? 'テキスト' : ''
  return `<details data-tags="${differed ? 'diff ' : ''}${variant ? 'variant ' : ''}${mismatch ? 'miss ' : ''}${esc(c.channel)}">
    <summary><span class="cid">${esc(c.id)}</span><span class="ask">${esc(c.question)}</span><span class="hints">${channel}${hint}</span></summary>
    <div class="body">
      <dl>${[...c.history, { role: 'latest', text: c.question }].map((p) => `<dt>${p.role === 'latest' ? '今回の発言' : p.role === 'assistant' ? 'ハヤト' : '利用者'}</dt><dd>${esc(p.text)}</dd>`).join('')}</dl>
      <table class="runs"><thead><tr><th>判断方法</th><th>専門担当</th><th>最終モデル</th><th>推論強度</th><th>所要時間</th><th>判定</th></tr></thead>
      <tbody><tr class="expect"><th scope="row">事前の期待値</th>${cell('専門担当', names(c.expectedRoles))}${cell('最終モデル', model(c.expectedModel))}${cell('推論強度', depthName(c.expectedDepth))}${cell('所要時間', '—')}${cell('判定', '—')}</tr>${rows}</tbody></table>
      <p class="why"><b>設定理由</b>　${esc(c.why)}</p>
    </div>
  </details>`
}

function casebook(title, cases, arms, diffLabel) {
  const filters = diffLabel
    ? [['diff', diffLabel]]
    : [
        ['text', 'テキスト'],
        ['voice', '音声字幕'],
      ]
  filters.push(['miss', '期待値と相違'], ['variant', '同じ方法で結果が変化'])
  return `<section class="cases">
<h2>${esc(title)}</h2>
<p>各行の数字は完全一致した回数と試行回数です。行を開くと、会話と各回の結果を比較できます。期待値と異なる項目は橙色で示しています。</p>
<div class="filters"><button data-filter="" aria-pressed="true">すべて</button>${filters.map(([key, label]) => `<button data-filter="${key}" aria-pressed="false">${esc(label)}</button>`).join('')}<output aria-live="polite">${num(cases.length)}件</output></div>
<div class="casebook">${cases.map((c) => comparison(c, arms)).join('')}</div>
</section>`
}

function judgeTable(arms, label, pairOnly = false) {
  const cols = [
    [
      pairOnly ? '両方一致' : '完全一致',
      (a) => num(a.exact) + '/' + num(a.n) + '（' + percent(a.accuracy) + '）',
    ],
    ['最終モデル', (a) => percent(a.model)],
    ['推論強度', (a) => percent(a.depth)],
    ['受付失敗', (a) => num(a.errors) + '回'],
    ['判定が安定', (a) => num(a.stable) + '/' + num(a.cases) + '件'],
    ['中央値', (a) => duration(a.p50)],
    ['95％点', (a) => duration(a.p95)],
  ]
  if (!pairOnly) cols.splice(1, 0, ['担当', (a) => percent(a.roles)])
  return `<div class="sheet"><table>
<thead><tr><th>${esc(label)}</th>${cols.map(([name]) => `<th>${name}</th>`).join('')}</tr></thead>
<tbody>${arms.map((a) => `<tr class="${tone(a.key)}"><th scope="row"><span class="dot"></span>${esc(a.name)}</th>${cols.map(([name, format]) => `<td data-title="${name}">${format(a)}</td>`).join('')}</tr>`).join('')}</tbody>
</table></div>`
}

export function renderReport(data) {
  const judged = data.arms.filter((a) => Number.isFinite(a.accuracy))
  const extra = data.holdout
  const chooser = extra ? [{ key: 'selection', name: 'Decision（2項目）' }] : []
  const title = extra ? 'ハヤトの判断精度　Lunaの変更前後' : 'ハヤトの判断を比較する'
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title} | Vivant</title>
<style>
*{box-sizing:border-box}
:root{--fg:#f3f7ff;--muted:#aabaD1;--cyan:#69e5ec;--line:#253951;--panel:#101d31;--amber:#ffcc8e;--ink:#0a1424;color-scheme:dark}
body{margin:0;background:linear-gradient(120deg,#102943,transparent 42rem) no-repeat,var(--ink);color:var(--fg);font:14px/1.7 system-ui,"Hiragino Kaku Gothic ProN",sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{width:min(1180px,93%);margin:0 auto;padding:38px 0 64px}
header{display:flex;gap:18px;flex-wrap:wrap;align-items:center;color:var(--muted);padding-bottom:17px;border-bottom:1px solid var(--line)}
header strong{font-size:19px;letter-spacing:.22em;color:var(--cyan)}header span{margin-left:auto}
h1,h2,h3,p{margin:0}h1{font-size:clamp(23px,4vw,36px);margin:22px 0 6px;letter-spacing:.015em}
h2{font-size:20px;margin:30px 0 5px}h3{font-size:16px}p,li{color:var(--muted)}
.intro{font-size:16px;color:#d9ebfa;max-width:78ch;white-space:pre-line}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:24px}
.metric,.sheet,.casebook{background:var(--panel);border:1px solid var(--line);border-radius:13px;overflow:hidden}
.metric{padding:18px;display:flex;flex-direction:column}
.metric p{margin-top:auto;padding-top:16px;font-size:12px}
.current{--c:#80aaff}.decision{--c:var(--cyan)}.control{--c:#b9a0e7}.combined{--c:var(--amber)}
.bar{margin-top:13px}.bar>div:first-child{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.bar span{color:#dce6f9;font-size:13px}.bar b{font-size:17px;white-space:nowrap;color:var(--c)}
.track{background:var(--line);height:6px;border-radius:6px;margin-top:4px}.track i{height:100%;display:block;background:var(--c);border-radius:6px}
.sheet,.casebook{margin-top:12px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:11px 12px;border-bottom:1px solid var(--line);text-align:right}th:first-child, .runs th:nth-child(2), .runs td:nth-child(2){text-align:left}
thead{background:#14253a;color:var(--muted)}tbody tr:last-child>*{border-bottom:0}
.dot{display:inline-block;border-radius:50%;width:8px;height:8px;margin-right:6px;background:var(--c)}
.expect{color:var(--cyan)}.miss{color:var(--amber);font-weight:650}
.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:15px 0 10px}
button{border:1px solid #425b74;border-radius:7px;color:var(--fg);background:var(--panel);padding:7px 12px;cursor:pointer;font:inherit;font-size:13px}
button:hover,summary:hover{background:#172a42}button[aria-pressed=true]{border-color:var(--cyan);background:#123647;color:var(--cyan)}
output{color:var(--muted);margin-left:auto}button:focus-visible,summary:focus-visible{outline:2px solid var(--cyan);outline-offset:-2px}
details+details{border-top:1px solid var(--line)}
summary{display:grid;grid-template-columns:44px minmax(0,1fr) auto 16px;gap:12px;padding:15px 17px;cursor:pointer;align-items:center;list-style:none}
summary::-webkit-details-marker{display:none}summary::after{content:'＋';color:var(--cyan)}details[open]>summary::after{content:'−'}
.cid{font:13px ui-monospace,monospace;color:var(--cyan)}.hints{display:flex;gap:8px 14px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.result b{white-space:nowrap}.result b:not(.miss){color:var(--fg)}
.ask{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.body{padding:0 18px 16px;background:#0d192b}
dl{margin:0;padding:15px 0;display:grid;grid-template-columns:80px 1fr;gap:7px 12px}
dt{color:var(--muted)}dt:last-of-type{color:var(--cyan)}dd{margin:0;white-space:pre-wrap}.why{margin:10px 0 0;font-size:13px}
ul{padding-left:22px}li{margin:6px 0}
@media(max-width:1000px){.grid{grid-template-columns:1fr}.metric{padding:14px 17px}.bar{margin-top:6px}.metric p{padding-top:10px}
summary{grid-template-columns:40px minmax(0,1fr) 16px;gap:4px 8px}.hints{grid-column:2}.ask{white-space:normal}summary::after{grid-row:1;grid-column:3}
thead{display:none}table,tbody{display:block}tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px 12px;padding:12px;border-bottom:1px solid var(--line)}
tr:last-child{border:0}th,td{border:0;text-align:left;padding:0}th,.runs td:nth-child(2){grid-column:1/-1}td::before{content:attr(data-title);display:block;font-size:11px;color:var(--muted)}
header{gap:6px 12px}header span{margin-left:0}dl{grid-template-columns:1fr;gap:3px}dt{margin-top:8px;font-size:12px}.body{padding:0 12px 12px}.intro{font-size:14px}main{padding-top:20px}}
a{color:var(--cyan)}
@media print{body{background:white;color:#12202e;color-scheme:light;--fg:#12202e;--muted:#324d65;--panel:#fff;--line:#ccc;--cyan:#13606c;--amber:#863400}.intro,.bar span,.bar b{color:var(--fg)}thead{background:white}.filters,.casebook{display:none}.metric,.sheet{break-inside:avoid}}
</style></head><body><main>
<header><strong>VIVANT</strong> 連絡官 / AIハヤト <span>2026.12.17　架空の相談 ${num(data.n)}件${extra ? ' ＋ 追加' + num(extra.cases.length) + '件' : ''} × 各${num(data.runs)}回</span></header>
<h1>${title}</h1>
<p class="intro">${esc(data.conclusion)}</p>
<div class="grid">
${metric('完全一致率', judged, 'accuracy', percent, '専門担当・最終モデル・推論強度がすべて事前の期待値と一致した割合。高いほど一致。')}
${
  extra
    ? metric(
        '専門担当の一致率',
        judged,
        'roles',
        percent,
        '招集しない場合も含めて、担当の組み合わせが一致した割合。',
      ) +
      metric(
        '判定の安定性',
        judged,
        'stability',
        percent,
        '2回とも有効で3項目の判断が変わらなかった相談の割合。',
      )
    : metric('応答時間の中央値', data.arms, 'p50', duration, 'APIが応答を返すまでの時間。短いほど高速。') +
      metric(
        '1,000回あたりの概算費用',
        data.arms,
        'cost1000',
        yen,
        '実測したトークン使用量から円建ての公開単価で試算。',
      )
}
</div>
<h2>${extra ? '同じ' + num(data.n) + '件での比較' : '内訳'}</h2>
<p>担当は組み合わせが一致した場合に正解とします。最終回答の推論強度は低（low）、中（medium）、高以上（high・xhigh・max）の3段階で評価します。</p>
${
  extra
    ? `<p>時間は判断を返すAPIの計測値です。変更前は一部の文章生成も含むため、会話全体の応答時間は比較できません。</p>
${judgeTable(judged, '判断方法')}
<h2>追加の${num(extra.cases.length)}件　判断専用のみ</h2>
<p>変更前の測定がない新しい相談を別に集計しました。音声は文字起こしを模した発言を使い、通話処理は含みません。</p>
${judgeTable(extra.groups, '相談の種類')}
<h2>モデルと推論強度の選択　LunaとDecision</h2>
<p>最終回答の2項目だけを比較しました。Lunaは同じリクエストで専門担当も選び、Decisionはこの2項目だけを選びます。安定性もこの2項目で評価します。</p>
${judgeTable(data.selection, '対象と判断方法', true)}`
    : `<div class="sheet"><table>
<thead><tr><th>判断方法</th><th>測定数</th><th>完全一致</th><th>担当</th><th>最終モデル</th><th>推論強度</th><th>中央値</th><th>95％点</th><th>円 / 千回</th></tr></thead>
<tbody>${data.arms.map((a) => `<tr class="${tone(a.key)}"><th scope="row"><span class="dot"></span>${esc(a.name)}</th><td data-title="測定数">${num(a.n)}</td>${['完全一致', '担当', '最終モデル', '推論強度'].map((s, i) => `<td data-title="${s}">${percent([a.accuracy, a.roles, a.model, a.depth][i])}</td>`).join('')}<td data-title="中央値">${duration(a.p50)}</td><td data-title="95％点">${duration(a.p95)}</td><td data-title="円 / 千回">${yen(a.cost1000)}</td></tr>`).join('')}</tbody>
</table></div>`
}
<h2>測定条件と読み方</h2>
<ul>${data.notes.map((note) => `<li>${esc(note)}</li>`).join('')}</ul>
${extra ? '' : '<p>参照　<a href="https://learn.microsoft.com/en-us/azure/foundry/foundry-models/how-to/use-foundry-models-microsoft-decision">Decisionの仕様</a>　<a href="https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices">Azure Retail Prices API</a>　<a href="https://commandline.microsoft.com/microsoft-decision-model-ga/">Decisionの料金</a>　<a href="https://azure.microsoft.com/en-us/blog/gpt-6-astra-sol-and-luna-for-production-agents-in-microsoft-foundry/">Lunaの料金</a></p>'}
${casebook('相談ごとの判定', data.cases, [...judged, ...chooser], extra ? 'Lunaの変更前後で判断が分かれた' : '現行とDecisionで判断が分かれた')}
${extra ? casebook('追加の相談ごとの判定', extra.cases, [...judged.slice(1), ...chooser]) : ''}
</main><script>
for(const section of document.querySelectorAll('.cases')){
const controls=section.querySelectorAll('button[data-filter]')
for(const b of controls)b.addEventListener('click',()=>{
  for(const sibling of controls)sibling.setAttribute('aria-pressed',sibling===b?'true':'false')
  let count=0
  for (const row of section.querySelectorAll('details')){
    row.hidden=Boolean(b.dataset.filter)&&!row.dataset.tags.split(' ').includes(b.dataset.filter)
    if(!row.hidden)count++
  }
  section.querySelector('output').textContent=count+'件'
})
}
</script></body></html>`
}

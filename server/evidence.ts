import type { Dashboard, Result } from './schema.ts'
import { employeeMatch, nameLookup } from './employeeNames.ts'
import { qualityPosts, requiresFactCheck } from './headquarters.ts'

type Options = { query: string; target?: string; now?: Date; budget?: number }
type Hit = { score: number; at: number; source: string; quote: string }

const day = 86400000
const local = (stamp: number) => new Date(stamp + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
const normalize = (s: string) => s.normalize('NFKC').toLowerCase()
const suspicious =
  /[\\@]|:\/\/|(?:https?|file):|www\.|\b[a-z\d-]+\.[a-z]{2,}\b|(?:\d+\.){3}\d+|[a-z\d_-]{24}|secret|password|passwd|token|api[ _-]?key|authorization|bearer|key\s*[:=]|sk-|パスワード|認証情報|秘密鍵|トークン|APIキー|アクセスキー|キー\s*[:=]|\bID\s*[:=]|エンドポイント|(?:^|\s)\/\w/i

// Excerpts are quoted data. Drop a suspect field rather than expose part of a multiline credential.
function clean(text: string) {
  const value = text
    .normalize('NFKC')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
  return suspicious.test(value) ? '' : value.replace(/[【】｜]/g, ' ')
}

function short(text: string, limit: number) {
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

const asksDelay = /遅[れ延いく]|トラブル|止ま|失敗|問題|原因|理由|なぜ|どうして/
const asksHistory = /履歴|操作|記録|ログ|いつ|承認した|承認され|変更した|実行した/
const countOnly = /何件|何人|何体|いくつ|件数|何個|何本/

function queryDate(q: string, now: Date): string | undefined {
  const date = q.match(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})/)
  const shift = /一昨日|おととい/.test(q)
    ? 2
    : /昨日|きのう/.test(q)
      ? 1
      : /今日|きょう|本日/.test(q)
        ? 0
        : null
  const on = date
    ? [date[1] || local(+now).slice(0, 4), date[2].padStart(2, '0'), date[3].padStart(2, '0')].join('-')
    : shift === null
      ? ''
      : local(+now - shift * day).slice(0, 10)

  if (!on) return ''
  const stamp = Date.parse(on + 'T00:00:00.000Z')
  if (
    Number.isFinite(stamp) &&
    stamp >= Date.parse('0001-01-01T00:00:00Z') &&
    new Date(stamp).toISOString().startsWith(on)
  )
    return on
}

export function historyDay(query: string, now: Date): string | undefined {
  const q = normalize(query)
  if (!countOnly.test(q) && (asksDelay.test(q) || asksHistory.test(q))) return queryDate(q, now)
}

// Current assignment can guide an ambiguous follow-up, but an explicit title can refer to any job.
export function evidenceFor(
  data: Dashboard,
  { query, target, now = new Date(), budget = 2400 }: Options,
): string[] {
  const q = normalize(query).trim()
  if (!q || !Number.isSafeInteger(budget) || budget < 1 || countOnly.test(q)) return []

  const delay = asksDelay.test(q)
  const requirement =
    /依頼|要件|目的|ルール|条件|情報源|資料|参照先|権限|締[め切]|期限|任せ|委託内容|仕様/.test(q)
  const modelQuery =
    /モデル|推論強度|推論の強さ|decision|luna|sol|astra|terra|判定器|判断器|分岐|ループ|繰り返し|補助モデル|単体評価/.test(
      q,
    )
  const process =
    modelQuery || /工程|手順|フロー|担当|分担|役割|設計|再編|指示|進[捗み]|どこまで|作業中|何をして/.test(q)
  const history = asksHistory.test(q)
  const quality = /品質|レビュー|ファクトチェック|事実照合|納品保留|根拠不足|シオリ|リツ/.test(q)
  const output =
    quality ||
    delay ||
    /成果物|結果|出力|どうなっ/.test(q) ||
    (!requirement && !process && !history && /報告|レポート|納品物/.test(q))
  if (!output && !requirement && !process && !history) return []

  const on = queryDate(q, now)
  if (on === undefined) return []
  const matches = (ms: number) => Number.isFinite(ms) && ms <= +now && (!on || local(ms).startsWith(on))

  const { active, assignments } = data.state
  const byName = employeeMatch(q)
  const nameOf = nameLookup(data.directory)
  function stepName(result: Result, step: Result['steps'][number]) {
    const session =
      result.agents?.find((a) => a.id === step.id) ??
      result.qualityHistory?.revisions.find((a) => a.id === step.id)
    return nameOf(step) ?? (session && nameOf(session))
  }
  const running = active?.action === 'run' ? active : undefined
  const other = /別の(?:業務|仕事|案件)|他の(?:業務|仕事|案件)/.test(q)
  const broad = /全業務|すべての業務|全部の|全体|全ての業務/.test(q)
  const terms = new Set(
    Array.from(q.matchAll(/(?=([\p{Script=Han}\p{Script=Katakana}a-z0-9]{2}))/gu), (m) => m[1]).filter(
      (t) => !/^(業務|担当|報告|確認|今日|昨日|案件|結果|資料|実行|作業|工程|履歴|要件)$/.test(t),
    ),
  )
  function score(text: string) {
    const s = normalize(text)
    let n = 0
    for (const term of terms) if (s.includes(term)) n++
    return n
  }
  function named(text: string) {
    const name = normalize(clean(text.split('\n')[0]))
    return name.length >= 2 && q.includes(name) ? 100 + name.length : score(name)
  }
  const followup = !!target && /(?:その|この)(?:業務|仕事|案件)/.test(q)
  const jobs = assignments
    .filter((j) => (followup ? j.id === target : !other || j.id !== target))
    .map((job) => ({
      job,
      title: short(clean((job.title ?? job.brief).split('\n')[0]), 32),
      rank: Math.max(
        job.title ? named(job.title) : 0,
        named(job.brief),
        ...job.steps.map((s) => Math.max(named(s.role), byName(s.name))),
        ...(output ? (job.results[0]?.steps ?? []).map((s) => byName(stepName(job.results[0], s))) : []),
      ),
    }))
  const best = jobs.reduce((n, j) => Math.max(n, j.rank), 0)
  // Avoid inferring a job from generic words such as 「理由」「指示」 in ordinary conversation.
  if (
    !best &&
    !quality &&
    !(modelQuery && !!target) &&
    (!/業務|案件|仕事|実行中|稼働|要件|完了条件|承認条件|手順|担当|情報源|工程|進捗|操作履歴|承認した|承認され|いつ承認|承認はいつ|実行失敗|実行結果|成果物|報告|レポート|納品|遅延/.test(
      q,
    ) ||
      /vivant|ヴィヴァン|ハヤト|会話|相談履歴/.test(q))
  )
    return []
  const focus = followup
    ? target
    : /実行中|稼働中|作業中/.test(q)
      ? running?.target
      : (target ?? running?.target)
  const selected = best
    ? jobs.filter((j) => j.rank === best)
    : !broad && !other && focus
      ? jobs.filter((j) => j.job.id === focus)
      : jobs
  if (selected.length > 1 && !broad && !on && !/操作履歴/.test(q)) return []

  const hits: Hit[] = []
  for (const { job, title } of selected) {
    function add(source: string, text: string, weight: number, at = 0) {
      const safe = clean(text)
      if (!safe || !title) return
      const pieces = safe.split(/(?<=[。!?])/)
      let quote = '',
        top = -1
      for (const part of pieces) {
        const match =
          score(part) + (delay && /遅[れ延いく]|待ち|失敗|未着|停止|原因|ため/.test(part) ? 8 : 0)
        if (match > top) {
          quote = part
          top = match
        }
      }
      hits.push({ score: weight + top, at, source: '【' + title + '｜' + source + '】', quote })
    }
    if (requirement && !on) {
      if (/依頼|要件|目的|委託内容|任せ/.test(q)) add('依頼', job.brief, 1)
      if (/目的|要件|条件|成果|任せ|仕様/.test(q)) add('成果条件', job.outcome, 3)
      if (/ルール|要件|条件|権限|締|期限|仕様/.test(q)) add('手順と承認条件', job.rules, 3)
      if (/要件|資料|情報源|参照先|権限/.test(q))
        for (const source of job.sources) add('情報源', source.name + ' ' + source.scope, 2)
    }
    if (modelQuery) {
      const past = !!on || /前回|直近|最後の|実績|使った|使われた|動いた|実行した/.test(q)
      const last = past && job.results.find((r) => matches(Date.parse(r.at)))
      const proposal = !past && job.candidate?.decision.proposal
      const plan = last
        ? last.executionPlan
        : proposal
          ? proposal.executionPlan
          : !past
            ? job.executionPlan
            : undefined
      const steps = last ? last.steps : proposal ? proposal.steps : job.steps
      const label = last
        ? '実績 ' + local(Date.parse(last.at)) + ' JST'
        : proposal
          ? '試行前の案'
          : job.approved
            ? '運用中'
            : '未承認'
      if (plan) {
        const index = q.match(/(\d+)\s*(?:番目|工程目)|(?:工程|ステップ)\s*(\d+)/)
        plan.steps.forEach((choice, i) => {
          if (index && i + 1 !== Number(index[1] ?? index[2])) return
          const visited =
            last && last.steps.some((s) => s.stepNumber !== undefined)
              ? last.steps.filter((s) => s.stepNumber === i + 1)
              : undefined
          if (visited && !visited.length) return
          const step = visited?.[0] ?? steps[i]
          const heading = '工程' + (i + 1) + ' ' + (step?.role ?? '') + ' ' + (step?.name ?? '')
          add(
            label + ' ' + heading,
            choice.name +
              ' ' +
              choice.effort +
              '　' +
              choice.reason +
              (choice.decision ? '、判断器 ' + (choice.evaluation?.winner ?? plan.router) : '') +
              (choice.tools?.map((t) => '、' + t.model).join('') ?? '') +
              (visited ? '、実行' + visited.length + '回' : '') +
              (choice.branches?.map((b) => '、' + b.label + '→' + b.next).join('') ?? ''),
            12 + score(heading),
          )
        })
        for (const [key, c] of Object.entries(plan.quality)) {
          const name = qualityPosts[key as keyof typeof qualityPosts]
          if (c && name && !index)
            add(
              label + ' ' + name + ' ' + key,
              c.name + ' ' + c.effort + '　' + c.reason,
              11 + score(key + name),
            )
        }
      } else if (last || !past) {
        const endpoint = data.endpoints.find((e) => e.id === (last ? last.model : job.model))
        if (endpoint) add(label + 'の共通モデル', endpoint.name + '（工程別の選定記録なし）', 12)
      }
    }
    if (process && !on) {
      const numbered = q.match(/(\d+)\s*(?:番目|工程目|段階目)|(?:工程|ステップ)\s*(\d+)/)
      job.steps.forEach((step, i) => {
        if (numbered && i + 1 !== Number(numbered[1] ?? numbered[2])) return
        const active = running?.target === job.id && running.step === i
        const name = nameOf(step)
        const member = short(clean(step.role), 20) + (name ? ' ' + name : '')
        add(
          (active ? '稼働中' : '設計') + ' 工程' + (i + 1) + ' ' + member,
          step.instruction,
          byName(name) ? 10 : active || named(step.role) ? 6 : 2,
        )
      })
      if (/手順|フロー/.test(q)) add('手順と承認条件', job.rules, 3)
    }
    if (!on && (quality || (process && /工程|フロー/.test(q))) && job.steps.length) {
      const needed = requiresFactCheck(job.factCheck)
      const roster = needed
        ? 'AIシオリの事実照合とAIリツの独立レビュー'
        : 'AIリツの独立レビューのみ。AIシオリの事実照合を省略'
      add(
        (job.approved ? '現行' : '未承認') + 'の確認計画　' + roster,
        job.factCheck?.reason || '事実照合の省略が承認されていないため両方を実施。',
        9,
      )
    }
    if (output) {
      if (quality) {
        const last = job.lastQualityHold
        const record =
          last && matches(Date.parse(last.at)) ? last : job.results.find((r) => matches(Date.parse(r.at)))
        if (record) {
          const time = Date.parse(record.at)
          const kind = record === last ? '納品保留' : '保存済み成果物'
          if (record.factCheck)
            add(
              kind +
                ' ' +
                local(time) +
                ' JST　事実照合' +
                (requiresFactCheck(record.factCheck) ? 'あり' : '省略'),
              record.factCheck.reason,
              10,
              time,
            )
          if (!record.quality) add(kind + ' ' + local(time) + ' JST', '共通の品質確認の記録なし', 8, time)
          for (const check of record.quality ?? []) {
            const state = { pass: '合格', revise: '要修正', insufficient: '根拠不足' }[check.status]
            add(
              kind +
                ' ' +
                local(time) +
                ' JST ' +
                qualityPosts[check.role] +
                ' ' +
                check.role +
                ' ' +
                state,
              check.reason,
              12,
              time,
            )
          }
        }
      }
      const completed = job.results
        .filter((r) => matches(Date.parse(r.at)))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      // A later successful retry should not obscure a delay earlier on the requested day.
      for (const recent of delay && on ? completed : completed.slice(0, 1)) {
        const at = Date.parse(recent.at)
        recent.steps.forEach((step, i) => {
          const final = i === recent.steps.length - 1
          const name = stepName(recent, step)
          const member = short(clean(step.role), 20) + (name ? ' ' + name : '')
          if (final || delay || named(step.role) || byName(name))
            add(
              '成果物 ' + local(at) + ' JST 工程' + (step.stepNumber ?? i + 1) + ' ' + member,
              step.output,
              byName(name) ? 10 : final ? 5 : 3,
              at,
            )
        })
      }
    }
    if (history || delay)
      for (const event of data.events) {
        if (event.target !== job.id || !matches(Date.parse(event.at))) continue
        if (
          !/^(approve|reopen|commission|outcome|rules|source|remove|plan|design|nameTeam|nameJob|agent|run|failed|interrupted)$/.test(
            event.action,
          )
        )
          continue
        if (delay && !history && !/failed|interrupted/.test(event.action)) continue
        if (/承認/.test(q) && !/履歴/.test(q) && event.action !== 'approve') continue
        const failure = /失敗/.test(q) && event.action === 'failed'
        add(
          '操作履歴 ' + local(Date.parse(event.at)) + ' JST',
          event.label,
          failure ? 20 : 3,
          Date.parse(event.at),
        )
      }
  }

  const result: string[] = []
  for (const { source, quote } of hits.sort((a, b) => b.score - a.score || b.at - a.at)) {
    if (result.length === 4 || budget <= source.length + 3) break
    const line = source + short(quote, Math.min(360, budget - source.length))
    result.push(line)
    budget -= line.length
  }
  return result
}

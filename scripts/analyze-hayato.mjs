// Offline analysis. All amounts use Azure retail JPY rates per million tokens.
import { localPaths } from '../server/localPaths.ts'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { renderReport } from './hayato-benchmark-view.mjs'

const dir = process.argv[2]
  ? resolve(process.argv[2])
  : localPaths().evidence('evaluations', 'hayato-20261217')
const fixtures = readFileSync(new URL('./eval-hayato-cases.json', import.meta.url))
const hash = createHash('sha256').update(fixtures).digest('hex')
const cases = JSON.parse(fixtures)
const explicit = new Set(['P03', 'P07', 'P08', 'P10', 'P11', 'D05', 'D06', 'D07', 'D08'])
const names = {
  current: '現行 Luna',
  decision: 'Decision-1.1',
  control: 'Luna（選択のみ）',
  combined: 'Decision ＋ Luna',
}
const rates = { input: 15.9095, cacheRead: 1.5909, cacheWrite: 19.8869, output: 79.5475, decision: 6.682 }
const rows = []
for (const name of ['paired', 'control', 'combined']) {
  const p = join(dir, name + '.jsonl')
  if (!existsSync(p)) continue
  const [header, ...body] = readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  if (!header) continue
  assert.equal(header.sha256, hash)
  rows.push(...body.filter((r) => r.round > 0))
}
function cost({ usage: u, model }, warm = true) {
  assert(u && u.input_tokens && u.output_tokens >= 0)
  if (model === 'microsoft-decision-1.1') return (u.input_tokens * rates.decision) / 1e6
  assert.equal(model, 'gpt-6-luna')
  const r = warm ? u.input_tokens_details.cached_tokens : 0
  const w = warm ? u.input_tokens_details.cache_write_tokens : 0
  assert(u.input_tokens >= r + w)
  return (
    ((u.input_tokens - r - w) * rates.input +
      r * rates.cacheRead +
      w * rates.cacheWrite +
      u.output_tokens * rates.output) /
    1e6
  )
}
const eq = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const depth = (e) => (e === 'low' ? 'light' : e === 'medium' ? 'standard' : 'deep')
const scores = rows.map((r) => {
  const x = cases.find((v) => v.id === r.id)
  const roles = r.specialists?.map((s) => s.role)
  const valid = !r.error && !!r.lead && !!roles
  const picked = valid && eq(roles, x.expectedRoles)
  const final = valid && r.lead.model === x.expectedModel
  const strength = valid && depth(r.lead.effort) === x.expectedDepth
  return {
    ...r,
    // A rejected writing result in the first benchmark recorded only the second
    // request in ms. The nested record retains the first call's measurement.
    ms: r.ms + (r.decision && r.writingMs === undefined ? r.decision.ms : 0),
    cost: cost(r) + (r.decision ? cost(r.decision) : 0),
    uncached: cost(r, false) + (r.decision ? cost(r.decision, false) : 0),
    roles,
    valid,
    picked,
    final,
    strength,
    correct: picked && final && strength,
    expected: x,
    named: explicit.has(x.id),
  }
})
const runs = 2
const sum = (rr, fn) => rr.reduce((total, r) => total + Number(fn(r)), 0)
const percent = (rr, fn) => (100 * sum(rr, fn)) / rr.length
const rollup = (rr) => {
  const t = rr.map((r) => r.ms).sort((a, b) => a - b)
  const n = rr.length
  if (!n) return {}
  const median = (t[Math.floor((n - 1) / 2)] + t[Math.floor(n / 2)]) / 2
  return {
    n,
    exact: sum(rr, (r) => r.correct),
    accuracy: percent(rr, (r) => r.correct),
    roles: percent(rr, (r) => r.picked),
    model: percent(rr, (r) => r.final),
    depth: percent(rr, (r) => r.strength),
    emptyOrNot: percent(rr, (r) => r.valid && !!r.roles.length === !!r.expected.expectedRoles.length),
    extra: sum(rr, (r) => r.valid && r.roles.some((role) => !r.expected.expectedRoles.includes(role))),
    missing: sum(rr, (r) => r.valid && r.expected.expectedRoles.some((role) => !r.roles.includes(role))),
    errors: sum(rr, (r) => !r.valid),
    p50: median,
    p95: t[Math.ceil(n * 0.95) - 1],
    cost1000: (sum(rr, (r) => r.cost) * 1000) / n,
    uncached1000: (sum(rr, (r) => r.uncached) * 1000) / n,
    usageCost: sum(rr, (r) => r.cost),
    requests: sum(rr, (r) => (r.decision ? 2 : 1)),
    inline: sum(rr, (r) => !!r.inline),
    inputs: sum(rr, (r) => r.usage.input_tokens + (r.decision?.usage.input_tokens || 0)),
    cacheHits: sum(rr, (r) => r.usage.input_tokens_details?.cached_tokens || 0),
    cacheWrites: sum(rr, (r) => r.usage.input_tokens_details?.cache_write_tokens || 0),
    outputs: sum(rr, (r) => r.usage.output_tokens + (r.decision?.usage.output_tokens || 0)),
  }
}
const arms = []
const byGroup = {}
for (const [key, name] of Object.entries(names)) {
  const rr = scores.filter((r) => r.arm === key)
  if (rr.length !== cases.length * runs) {
    console.log('Pending', key, rr.length)
    continue
  }
  assert.equal(new Set(rr.map((r) => [r.id, r.round].join())).size, rr.length)
  const a = { key, name, ...rollup(rr) }
  const stable = cases.filter((x) => {
    const [one, two] = rr.filter((r) => r.id === x.id)
    return (
      one.valid &&
      two.valid &&
      one.lead.model === two.lead.model &&
      depth(one.lead.effort) === depth(two.lead.effort) &&
      eq(one.roles, two.roles)
    )
  }).length
  const requested = rr.filter((r) => r.named)
  const obeyed = sum(requested, (r) => r.final && r.strength)
  const valid = rr.filter((r) => r.valid)
  const matchable = rr.filter(
    (r) => !r.expected.expectedRoles.length && r.expected.expectedDepth === 'light',
  )
  byGroup[key] = {
    stable,
    obeyed,
    requests: requested.length,
    valid: rollup(valid),
    explicit: rollup(requested),
    implicit: rollup(rr.filter((r) => !r.named)),
    immediate: rollup(matchable),
    context: rollup(rr.filter((r) => r.id.startsWith('P'))),
    direct: rollup(rr.filter((r) => r.id.startsWith('D'))),
  }
  console.log(
    JSON.stringify(
      {
        key,
        ...a,
        stable,
        obeyed,
        immediate: byGroup[key].immediate.p50,
        immediateCost: byGroup[key].immediate.cost1000,
        context: byGroup[key].context.exact,
        validAccuracy: byGroup[key].valid.accuracy,
      },
      (_, v) => (typeof v === 'number' ? +v.toFixed(3) : v),
    ),
  )
  arms.push(a)
}
if (arms.length !== 4) process.exit(0)
const details = cases.map((c) => ({
  ...c,
  predictions: Object.fromEntries(
    arms.map((a) => [
      a.key,
      scores
        .filter((r) => r.arm === a.key && r.id === c.id)
        .sort((a, b) => a.round - b.round)
        .map((r) => ({
          roles: r.roles,
          model: r.lead?.model,
          effort: r.lead?.effort,
          correct: r.correct,
          ms: r.ms,
          error: r.error,
        })),
    ]),
  ),
}))
writeFileSync(
  join(dir, 'summary.json'),
  JSON.stringify({ hash, runs, rates, arms, byGroup }, null, 2) + '\n',
)
const contentPath = join(dir, 'interpretation.json')
if (existsSync(contentPath)) {
  const copy = JSON.parse(readFileSync(contentPath))
  writeFileSync(
    join(dir, 'report.html'),
    renderReport({ n: cases.length, runs, arms, cases: details, ...copy }),
  )
}

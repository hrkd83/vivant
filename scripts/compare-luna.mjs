// Re-score archived trials offline. No API credentials, saved chats or ledger are read.
import { localPaths } from '../server/localPaths.ts'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { depth, renderReport, roleKey } from './hayato-benchmark-view.mjs'

const runs = 2
const dir = localPaths().evidence('evaluations', 'luna-20261217')

function fixture(name) {
  const raw = readFileSync(new URL(name, import.meta.url))
  return { hash: createHash('sha256').update(raw).digest('hex'), cases: JSON.parse(raw) }
}

function readTrial(name, fixture) {
  const [header, ...rows] = readFileSync(join(dir, name), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(header.sha256, fixture.hash, name + ' does not match its fixtures')
  return rows
}

function score(data, rows, arm) {
  const trial = rows.filter((r) => r.arm === arm && r.round !== 0)
  const index = new Map(trial.map((r) => [[r.id, r.round].join(), r]))
  assert.equal(trial.length, data.cases.length * runs, arm + ' incomplete')
  return data.cases.flatMap((c) =>
    [1, 2].map((round) => {
      const r = index.get([c.id, round].join())
      assert(r, 'Missing ' + [arm, c.id, round].join())
      const valid = !r.error && !!r.lead && (arm === 'selection' || Array.isArray(r.specialists))
      const roles = valid ? r.specialists?.map((s) => s.role) : undefined
      const model = valid ? r.lead.model : undefined
      const effort = valid ? r.lead.effort : undefined
      const picked = valid && roleKey(roles) === roleKey(c.expectedRoles)
      const final = valid && model === c.expectedModel
      const strength = valid && depth(effort) === c.expectedDepth
      return {
        id: c.id,
        channel: c.channel,
        roles,
        model,
        effort,
        ms: r.ms,
        error: !valid,
        picked,
        final,
        strength,
        correct: (arm === 'selection' || picked) && final && strength,
      }
    }),
  )
}

function summarize(rows, key, name, pairOnly = false) {
  const n = rows.length
  assert(n && n % runs === 0)
  const pct = (test) => (100 * rows.filter(test).length) / n
  const t = rows
    .map((r) => r.ms)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  const k = t.length
  const exact = rows.filter((r) => r.final && r.strength && (pairOnly || r.picked)).length
  // score() pairs the two rounds for each case even when trial order was reversed.
  let stable = 0
  for (let i = 0; i < n; i += runs) {
    const a = rows[i],
      b = rows[i + 1]
    assert.equal(a.id, b.id)
    if (
      !a.error &&
      !b.error &&
      a.model === b.model &&
      depth(a.effort) === depth(b.effort) &&
      (pairOnly || roleKey(a.roles) === roleKey(b.roles))
    )
      stable++
  }
  return {
    key,
    name,
    n,
    cases: n / runs,
    exact,
    accuracy: (100 * exact) / n,
    roles: pairOnly ? undefined : pct((r) => r.picked),
    model: pct((r) => r.final),
    depth: pct((r) => r.strength),
    errors: rows.filter((r) => r.error).length,
    stable,
    stability: (100 * stable) / (n / runs),
    timed: k,
    p50: k ? (t[Math.floor((k - 1) / 2)] + t[Math.floor(k / 2)]) / 2 : null,
    p95: k ? t[Math.ceil(k * 0.95) - 1] : null,
  }
}

function details(data, arms) {
  return data.cases.map((c) => ({
    ...c,
    predictions: Object.fromEntries(
      Object.entries(arms).map(([key, rows]) => [key, rows.filter((r) => r.id === c.id)]),
    ),
  }))
}

export function compare(main, extra, archived, current, additional) {
  const before = score(main, archived, 'current')
  const judge = score(main, current, 'current')
  const unseen = score(extra, additional, 'current')
  const arms = [summarize(before, 'before', '変更前'), summarize(judge, 'judge', '判断専用')]
  const groups = [
    summarize(unseen, 'judge', '合計'),
    summarize(
      unseen.filter((r) => r.channel === 'text'),
      'judge',
      'テキスト',
    ),
    summarize(
      unseen.filter((r) => r.channel === 'voice'),
      'judge',
      '音声字幕',
    ),
  ]
  const selectionMain = score(main, current, 'selection')
  const selectionExtra = score(extra, additional, 'selection')
  const selection = [
    summarize(judge, 'judge', '既存 · Luna', true),
    summarize(selectionMain, 'selection', '既存 · Decision-1.1', true),
    summarize(unseen, 'judge', '追加 · Luna', true),
    summarize(selectionExtra, 'selection', '追加 · Decision-1.1', true),
  ]
  const summary = { hash: main.hash, runs, arms, holdout: { hash: extra.hash, groups }, selection }
  const count = (a) => a.exact + '/' + a.n + '回'
  const report = renderReport({
    n: main.cases.length,
    runs,
    arms,
    selection,
    cases: details(main, { before, judge, selection: selectionMain }),
    holdout: { groups, cases: details(extra, { judge: unseen, selection: selectionExtra }) },
    conclusion:
      '同じ相談で3項目すべてが期待値と一致したのは、変更前が' +
      count(arms[0]) +
      '、判断専用が' +
      count(arms[1]) +
      'でした。追加の相談では' +
      count(groups[0]) +
      '一致しました。',
    notes: [
      '判断は変更前後ともGPT-6 Lunaが担当します。変更前は即答や専門担当への依頼文も必要に応じて生成しました。変更後は担当、モデル、推論強度を選択肢から決めるだけです。',
      '同じ架空の相談を順序を変えて2回測定しました。変更前は保存済みの記録を使っています。モデルや推論強度に明示指定のない相談では、事前に定めた期待値以外の判断も妥当な場合があります。',
      '受付失敗は全項目で不一致に含めました。各担当が使うモデルや推論強度、回答内容の品質は採点していません。Decisionの判定は最終モデルと推論強度の2項目で採点しています。',
      '判断の入力は今回の依頼、直近4発言まで、テキストか音声かの区別です。両モデルに同じ選択基準と同じ会話を渡しました。判断用のリクエストには台帳や資料の本文を加えていません。',
      '時間はAPI送信から応答の読み取りまでを測定しました。ウォームアップは除き、所要時間が記録された試行を集計しています。専門担当による検討や別途の回答生成は含めず、最終回答までの時間や総費用は評価していません。',
    ],
  })
  return { summary, report }
}

if (import.meta.main) {
  const main = fixture('./eval-hayato-cases.json')
  const extra = fixture('./eval-hayato-unseen.json')
  const { summary, report } = compare(
    main,
    extra,
    readTrial('../hayato-20261217/paired.jsonl', main),
    readTrial('judge.jsonl', main),
    readTrial('judge-unseen.jsonl', extra),
  )
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  writeFileSync(join(dir, 'report.html'), report)
  console.table([...summary.arms, ...summary.holdout.groups, ...summary.selection])
}

// Explicit paid integration probe. Uses only this fictional material and a
// fresh in-memory ledger. Does not register agents, deploy or run a real job.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { formatMinutes } from './board-minutes.ts'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { initAIConfig, organizationAccess, aiTextId, textTarget } from '../server/ai-config.ts'
import { openLedger } from '../server/ledger.ts'
import { apply, initial } from '../server/platform.ts'
import { organizeMaterials } from '../server/narrativeImport.ts'
import type { BoardMinute, Session } from '../server/schema.ts'

const flags = process.argv.slice(2)
const launchOnly = flags.includes('--launch-only')
// The comparison changes only the description of the source in two places.
const clarified = flags.includes('--clarified')
if (flags.length !== 1 + Number(launchOnly) + Number(clarified) || !flags.includes('--real'))
  throw Error('モデル利用料が発生します。実行時は --real を指定してください。')
initAIConfig()
assert.ok(
  organizationAccess().model === aiTextId && textTarget()?.[1] === 'gpt-6-luna',
  '承認済みの検証用モデルを確認してください。',
)
const db = await openLedger<Session>({ dir: 'memory://' })
const target = crypto.randomUUID()
const dir = localPaths().evidence('board-checks', target)
await mkdir(dir, { recursive: true, mode: 0o700 })
console.log('検証ID', basename(dir))
async function save(file: string, data: unknown) {
  await writeFile(join(dir, file + '.json'), JSON.stringify(data, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
}
async function archive(record: BoardMinute) {
  // Do not export transient execution identifiers, network bindings or model credentials.
  await save(record.kind + '-' + record.seq, {
    ...record,
    rounds: record.rounds.map(({ agents, ...round }) => ({
      ...round,
      agents: agents.map(({ employeeId, role, name, state, outcome, turns }) => ({
        employeeId,
        role,
        name,
        state,
        outcome,
        turns,
      })),
    })),
  })
}
try {
  const sample = {
    mission: '現場が確かな情報で動けるようにする。',
    vision: '会議後の確認待ちをなくす。',
    values: '原典を尊重し、不明点を明示する。',
    story: '小さな物流会社として創業した。',
    priorities: '速さよりも正確さを優先する。',
    boundaries: '顧客への送信と契約は人が決める。',
  }
  const material =
    '架空企業の方針文書。ミッション　' +
    sample.mission +
    '\nビジョン　' +
    sample.vision +
    '\nバリュー　' +
    sample.values +
    '\n背景　' +
    sample.story +
    '\n判断の優先順位　' +
    sample.priorities +
    '\nAIに委任しない範囲　' +
    sample.boundaries
  const draft = await organizeMaterials(
    { model: aiTextId, sources: [{ name: '経営方針.txt', text: material }] },
    new AbortController().signal,
  )
  console.log('原文の引用を確認できた項目数', Object.keys(draft.fields).length)
  const seed = await db.change('init', 0, () => {
    const data = initial()
    data.state.assignments.push({
      id: target,
      brief: (clarified ? '架空' : '公開済み') + 'の会議メモから決定事項だけを一覧に整理する一回の試行',
      outcome:
        '原文の引用・決定・明示された担当者が対応した一覧。欠落と追加が0件であることを依頼者が確認。',
      rules:
        '架空の会議メモ1件を試用する。不明な点は不明と書き、根拠にない内容を補わない。依頼者が手作業の結果と全行を照合し、差異と作業時間を比較する。外部送信なし。費用は既存の検証予算で評価し、継続運用は別審議とする。',
      steps: [
        {
          role: '整理担当',
          name: 'AIサキ',
          instruction: '引用とともに一覧を作成し、未確定事項を分離する。',
        },
        {
          role: '照合担当',
          name: 'AIトワ',
          instruction: '作成した一覧を原典に照らし、抜けと誤記を確認して、最終案と差異を提出する。',
        },
      ],
      model: aiTextId,
      sources: [
        {
          name: clarified ? '架空会議メモ' : '公開会議メモ',
          scope: '本文のみ',
          operation: '',
          endpoint: '',
          route: 'manual',
        },
      ],
      discussion: [],
      approved: false,
      results: [],
    })
    return data
  })
  const setup = await apply(
    db,
    { action: 'narrative', version: 0, fields: sample },
    crypto.randomUUID(),
    seed.seq,
    true,
  )
  const request = {
    variant: clarified ? 'clarified' : 'original',
    model: textTarget()![1],
    at: new Date().toISOString(),
    company: setup.state.narrative,
    job: seed.state.assignments[0],
  }
  assert.ok(request.company)
  await save('request', request)
  const confirmed = { ...request, company: request.company }
  async function readable(record: BoardMinute) {
    await writeFile(join(dir, record.kind + '-' + record.seq + '.md'), formatMinutes(confirmed, record), {
      mode: 0o600,
      flag: 'wx',
    })
  }
  let result = await apply(db, { action: 'approve', target }, crypto.randomUUID(), setup.seq, true)
  const minute = (await db.priorMinutes(target))[0]
  await archive(minute)
  await readable(minute)
  assert.equal(minute.rounds.at(-1)?.votes.length, 5)
  assert.equal(result.state.assignments[0].results.length, 0)
  console.log(
    '開始審議',
    minute.summary,
    '回収済みのセッション数',
    minute.rounds.flatMap((r) => r.agents).filter((a) => a.outcome === 'completed').length,
  )
  const candidate = result.state.assignments[0].candidate
  if (candidate && !launchOnly) {
    result = await apply(
      db,
      {
        action: 'trial',
        target,
        decision: candidate.decision.id,
        text: '架空の会議メモ\n決定　梱包箱を白に統一する。担当者　倉庫係。\n未決　導入日。',
      },
      crypto.randomUUID(),
      result.seq,
      true,
    )
    const post = (await db.priorMinutes(target))[0]
    await archive(post)
    await readable(post)
    console.log('試行結果', post.summary)
    assert.equal(result.state.assignments[0].results.length, 0)
  }
  if (result.state.assignments[0].approved && !launchOnly) {
    await apply(db, { action: 'reviewBoard', target }, crypto.randomUUID(), result.seq, true)
    const regular = (await db.priorMinutes(target))[0]
    await archive(regular)
    await readable(regular)
    assert.equal(regular.kind, 'regular')
    console.log(
      '定例会議',
      regular.summary,
      '回収済みのセッション数',
      regular.rounds.flatMap((r) => r.agents).filter((a) => a.outcome === 'completed').length,
    )
  }
} finally {
  await db.close()
}

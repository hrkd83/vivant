// CLI-only shipping scenario. No connection to either organization’s ledger.
import { localPaths } from '../server/localPaths.ts'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { formatMinutes } from './fixtures/shipping/labMinutes.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { initAIConfig } from '../server/ai-config.ts'
import { createLab } from './fixtures/shipping/lab.ts'

if (process.argv.length !== 3 || process.argv[2] !== '--real')
  throw Error('有料実験には --real を指定してください。')
initAIConfig()
const requestId = crypto.randomUUID()
const dir = localPaths().evidence('lab-checks', requestId)
const lab = createLab(dir)
const { live, version, limit, model, boardModel } = lab.state()
assert.ok(live)
console.log({ requestId, limit, model, boardModel })
process.once('SIGINT', () => void lab.close())
try {
  assert.equal((await lab.submit('run', { version, mode: 'live', requestId }, true)).code, 202)
  const run = lab.state().runs[0]
  let previous = ''
  while (run.status === 'running') {
    const progress = run.calls + ' ' + run.progress
    if (progress !== previous) console.log(progress)
    previous = progress
    await sleep(300)
  }
  await writeFile(join(dir, 'minutes.txt'), formatMinutes(run, lab.state().scenario.company), {
    mode: 0o600,
  })
  console.log(run.status, run.calls, run.error ?? run.result?.outcome)
  for (const r of run.rounds)
    console.log(
      r.number,
      r.strategy,
      r.votes.filter((v) => v.approve).map((v) => v.role),
    )
  assert.ok(run.result, run.error)
  assert.equal(run.status, 'completed')
  assert.deepEqual(run.rounds, run.result.rounds)
  assert.ok(
    run.rounds.every(
      (r) =>
        r.agents?.length === 9 &&
        r.agents.every((a) => a.model === boardModel && a.outcome === 'completed'),
    ),
  )
  assert.equal(
    run.boardCalls,
    run.rounds.flatMap((r) => r.agents!).reduce((n, a) => n + a.turns, 0),
  )
  assert.ok(Object.values(run.result.checks).every(Boolean))
  console.log(run.result.before.metrics, run.result.after.metrics)
} finally {
  await lab.close()
}

// Isolated opt-in probe: one fixed public question, no ledger and no user/job input.
import { aiTextId, initAIConfig, organizationAccess, textTarget } from '../server/ai-config.ts'
import { flushCharges, recordCharges } from '../server/usage.ts'
import { ModelError } from '../server/model.ts'
import { readWebSearch } from '../server/webSearch.ts'

if (process.argv[2] !== '--real' || process.argv.length !== 3 || process.env.VIVANT_RUNTIME)
  throw Error('既存Foundryの有料単体確認はローカルで --real を指定してください。')
initAIConfig()
if (organizationAccess().model !== aiTextId || textTarget()?.[1] !== 'gpt-6-luna')
  throw Error('既存のLuna接続が必要です。')

recordCharges(async (entry) =>
  console.log({
    model: entry.model,
    input: entry.input,
    output: entry.output,
    tokenYen: entry.yen,
    webRequests: entry.webRequests,
    webYen: entry.webYen,
  }),
)
try {
  const result = JSON.parse(
    await readWebSearch(
      'site:learn.microsoft.com Azure Retail Prices API の公式リファレンスを1件だけ検索し、用途を1文で要約してください。',
    ),
  )
  console.log({
    citations: result.出典.length,
    hosts: result.出典.map((s: { url: string }) => new URL(s.url).hostname),
    requests: result.検索回数,
  })
} catch (e) {
  console.error(e instanceof ModelError ? e.issue : 'Foundryへの接続を確認してください。')
  process.exitCode = 1
} finally {
  await flushCharges()
  recordCharges()
}

import { hostedPlan, HostedPlanError } from '../server/hostedPlan.ts'

// Read the reduced local inventory only. No Azure client or deployment path.
export async function readLocalPlan(args: string[], port = process.env.PORT || '4317') {
  if (args.length > 1 || (args.length && args[0] !== '--summary'))
    throw new HostedPlanError('使い方　pnpm agents:plan [--summary]')
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new HostedPlanError('PORT が不正です。')
  const origin = 'http://127.0.0.1:' + port
  const response = await fetch(origin + '/api/hosted-plan-input', {
    headers: { Origin: origin, 'X-Vivant': 'local' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok)
    throw new HostedPlanError('台帳を取得できません。ローカル版の起動状況を確認してください。')
  return hostedPlan(await response.json(), args[0] === '--summary')
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await readLocalPlan(process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error(error instanceof HostedPlanError ? error.message : 'ローカル版の台帳に接続できません。')
    process.exitCode = 1
  }
}

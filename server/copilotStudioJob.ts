import { createCopilotStudio } from './copilotStudio.ts'

// Run once per Azure Container Apps Job execution. A job can never use a
// delegated binding. Do not write prompts, tokens or external answers to logs.
export async function runCopilotStudioJob(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  studio: Pick<ReturnType<typeof createCopilotStudio>, 'invoke'> = createCopilotStudio(env),
): Promise<void> {
  const id = env.VIVANT_COPILOT_STUDIO_JOB_ID
  const text = env.VIVANT_COPILOT_STUDIO_JOB_TEXT
  if (env.VIVANT_RUNTIME !== 'azure' || !id || !text?.trim())
    throw Error('無人実行の設定を確認してください。')
  await studio.invoke(id, 's2s', text, signal)
}

if (import.meta.main) {
  const cancellation = new AbortController()
  const stop = () => cancellation.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    await runCopilotStudioJob(process.env, cancellation.signal)
    console.log('Copilot Studio から回答を受け取りました。')
  } catch {
    console.error('Copilot Studio の実行を確認できません。設定、権限、外部の実行履歴を確認してください。')
    process.exitCode = 1
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
  }
}

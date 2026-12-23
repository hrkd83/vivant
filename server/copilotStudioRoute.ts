import { CopilotStudioError, createCopilotStudio } from './copilotStudio.ts'
import type { IncomingHttpHeaders } from 'node:http'
import { localOrigin } from './voice.ts'

type Studio = ReturnType<typeof createCopilotStudio>

// Called after the Container Apps Easy Auth operator / host check.
export function studioRoute(studio: Studio, env: NodeJS.ProcessEnv = process.env) {
  const targets = studio.list()
  const delegated = targets.some((target) => target.mode === 'delegated')
  let running = false
  async function handle(
    method: string | undefined,
    headers: IncomingHttpHeaders,
    read: () => Promise<unknown>,
    signal: AbortSignal,
  ) {
    if (headers['x-vivant'] !== 'local') throw new CopilotStudioError(403, '外部接続から操作してください。')
    if (method === 'GET')
      return {
        targets,
        ...(delegated && { tenantId: env.VIVANT_TENANT_ID, clientId: env.VIVANT_COPILOT_STUDIO_CLIENT_ID }),
      }
    if (
      method !== 'POST' ||
      !localOrigin(headers) ||
      headers['x-vivant-external'] !== 'confirmed' ||
      headers['content-type']?.split(';')[0].trim() !== 'application/json'
    )
      throw new CopilotStudioError(403, '呼び出し先と送信内容を確認してください。')
    if (running) throw new CopilotStudioError(409, 'Copilot Studio に依頼中です。')
    running = true
    try {
      const input = await read()
      if (
        !input ||
        typeof input !== 'object' ||
        !('id' in input && typeof input.id === 'string') ||
        !('text' in input && typeof input.text === 'string') ||
        !('mode' in input && (input.mode === 'delegated' || input.mode === 's2s')) ||
        Object.keys(input).some((key) => !['id', 'mode', 'text', 'userToken'].includes(key)) ||
        (input.mode === 'delegated'
          ? !('userToken' in input && typeof input.userToken === 'string' && input.userToken)
          : 'userToken' in input)
      )
        throw new CopilotStudioError(400, '送信内容と実行方法を確認してください。')
      const delegated =
        input.mode === 'delegated' && 'userToken' in input ? (input.userToken as string) : undefined
      return { answer: await studio.invoke(input.id, input.mode, input.text, signal, delegated) }
    } finally {
      running = false
    }
  }
  return { enabled: targets.length > 0, delegated, handle }
}

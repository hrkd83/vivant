import type { Command, Dashboard } from '../server/schema.ts'
import { appCredentials, readTimeout } from './appRequest.ts'

const names = {
  refreshSetupRates: '公開単価の取得',
  chat: 'ハヤトの回答',
  design: '業務設計',
  approve: '経営ボードの試行前審議',
  trial: '隔離試行と試行後審議',
  reviewBoard: '業務ごとの日次点検',
  reviewPortfolio: '業務横断の週次会議',
  resolvePortfolio: '業務再編の最終判断',
  nameTeam: 'AI社員の命名',
  nameJob: '業務の命名',
  run: '業務実行',
}

export function commandName(action: string) {
  return Object.hasOwn(names, action) ? names[action as keyof typeof names] : undefined
}

async function post(path: string, body: object, external: boolean, asyncResponse = false) {
  const response = await fetch(path, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    credentials: appCredentials(),
    headers: {
      'Content-Type': 'application/json',
      'X-Vivant': 'local',
      ...(external && { 'X-Vivant-External': 'confirmed' }),
      ...(asyncResponse && { Prefer: 'respond-async' }),
    },
    body: JSON.stringify(body),
    // A failed status read never terminates a running job or submits it again.
    ...(path !== '/api/command' && { signal: AbortSignal.timeout(readTimeout) }),
  })
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return { status: response.status, data }
}

export async function submitCommand(
  cmd: Command,
  expectedSeq: number,
  requestId: string,
  external: boolean,
  onAccepted: (name: string) => void,
): Promise<Dashboard> {
  const name = commandName(cmd.action)
  let response = await post('/api/command', { ...cmd, expectedSeq, requestId }, external, !!name)
  let accepted = false
  while (response.status === 202) {
    if (!name || response.data?.requestId !== requestId) throw Error()
    if (!accepted) onAccepted(name)
    accepted = true
    await new Promise((resolve) => setTimeout(resolve, 2500))
    response = await post('/api/command/status', { requestId }, external)
  }
  if (response.status !== 200 || !response.data?.state?.assignments) throw Error()
  return response.data
}

export async function cancelCommand(requestId: string) {
  const { status, data } = await post('/api/command/cancel', { requestId }, true)
  if (status !== 200 || data?.ok !== true) throw Error()
}

import { managedToken, searchResource } from './azure.ts'
import {
  knowledgeRetrievalDisabled,
  managedKnowledgePolicy,
  managedKnowledgeSettings,
} from './knowledgeSettings.ts'
import type { KnowledgeSyncStatus } from './knowledgeSyncStatus.ts'

export type KnowledgeHealth =
  | { mode: 'off' | 'unconfigured' | 'invalid' }
  | {
      mode: 'managed'
      consultation: boolean
      workflow: boolean
      restricted: boolean
      indexed: number | null
      sync: KnowledgeSyncStatus | null
      delayed: boolean
      checkedAt: string
    }

// A document count tests the application's own read permission without a
// user query, an LLM call or any indexed content crossing the UI boundary.
async function indexedCount(endpoint: string, index: string, signal: AbortSignal) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  try {
    const token = await managedToken(searchResource, timeout)
    const response = await fetch(endpoint + '/indexes/' + index + '/docs/$count?api-version=2024-07-01', {
      signal: timeout,
      redirect: 'error',
      credentials: 'omit',
      headers: { Authorization: 'Bearer ' + token, Accept: 'text/plain' },
    })
    if (response.status !== 200 || response.redirected || !response.body) {
      await response.body?.cancel()
      return null
    }
    let value = ''
    for await (const bytes of response.body) {
      if (bytes.length + value.length > 32) return null
      value += Buffer.from(bytes).toString()
    }
    return /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)) ? Number(value) : null
  } catch {
    signal.throwIfAborted()
    return null
  }
}

export async function knowledgeHealth(
  read: (organization: string) => Promise<KnowledgeSyncStatus | null>,
  signal: AbortSignal,
): Promise<KnowledgeHealth> {
  let managed, policy
  try {
    if (knowledgeRetrievalDisabled()) return { mode: 'off' }
    managed = managedKnowledgeSettings()
    if (!managed) return { mode: 'unconfigured' }
    policy = managedKnowledgePolicy()
  } catch {
    return { mode: 'invalid' }
  }
  const [indexed, sync] = await Promise.all([
    indexedCount(managed.endpoint, managed.index, signal),
    read(managed.organization),
  ])
  const checkedAt = new Date()
  // Allow two scheduled intervals before flagging a missing or stuck run.
  const delayed =
    !!sync && checkedAt.getTime() - Date.parse(sync.finishedAt ?? sync.startedAt) > 30 * 60_000
  return {
    mode: 'managed',
    consultation: policy?.consultation ?? true,
    workflow: policy?.workflow ?? true,
    restricted: !!policy,
    indexed,
    sync,
    delayed,
    checkedAt: checkedAt.toISOString(),
  }
}

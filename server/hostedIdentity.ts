import { foundryResource, graphResource, managedToken } from './azure.ts'

type Principal = { endpoint: string; name: string; objectId: string; version: string; imageDigest: string }

// The caller supplies a validated project receipt, never a URL from a task.
// A valid Graph object alone cannot prove it still belongs to this deployment.
export async function requireAgentIdentity(
  { endpoint, name, objectId, version, imageDigest }: Principal,
  owner: AbortSignal,
  request: typeof fetch = fetch,
  credential = managedToken,
) {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(10000)])
  async function read(resource: string, url: string) {
    const token = await credential(resource, signal)
    signal.throwIfAborted()
    const response = await request(url, {
      signal,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token },
    })
    if (!response.ok) throw Error()
    return response.json()
  }
  try {
    const [agent, entry] = await Promise.all([
      read(foundryResource, endpoint + '/agents/' + name + '?api-version=v1'),
      read(
        graphResource,
        graphResource +
          '/v1.0/servicePrincipals/' +
          objectId +
          '/microsoft.graph.agentIdentity?$select=id,accountEnabled',
      ),
    ])
    const identity = agent?.instance_identity
    signal.throwIfAborted()
    const latest = agent?.versions?.latest
    const image = latest?.definition?.container_configuration?.image
    if (
      agent?.name === name &&
      agent.state === 'enabled' &&
      latest?.version === version &&
      typeof image === 'string' &&
      image.endsWith('@' + imageDigest) &&
      identity?.principal_id === objectId &&
      (identity.status === undefined || identity.status === 'active') &&
      entry?.id === objectId &&
      entry.accountEnabled === true
    )
      return
  } catch {
    // Never return a directory response or provider diagnostics to a user.
    owner.throwIfAborted()
  }
  throw Error('Foundry の登録と有効な Entra Agent ID を確認できません。')
}

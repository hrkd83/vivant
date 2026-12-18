import type { Dashboard, Session } from '../server/schema.ts'
import { isWebTool, webTools, officialTools } from '../server/webTools.ts'

type Endpoint = Dashboard['endpoints'][number]
const toolPurposes = {
  API: 'データの取得',
  MCP: 'リソースの参照',
  A2A: '完了したタスクの参照',
  WEB: '登録済みの公開情報を取得',
}

// Protocol, not the user-editable tags or display name, determines the page.
export function modelEndpoints(endpoints: Endpoint[]) {
  return endpoints.filter((ep) => ep.protocol === 'LLM' || ep.protocol === 'VOICE')
}

export function toolEndpoints(endpoints: Endpoint[]) {
  return endpoints.flatMap(({ id, name, protocol, method }) => {
    if (protocol !== 'API' && protocol !== 'MCP' && protocol !== 'A2A' && protocol !== 'WEB') return []
    const web = isWebTool(id) ? webTools[id] : undefined
    const purpose = web?.purpose ?? (method === 'tools/call' ? '指定ツールで照会' : toolPurposes[protocol])
    const transport =
      web?.method ??
      (protocol === 'WEB'
        ? method
        : protocol === 'MCP'
          ? 'MCP · ' + (method ?? 'resources/read')
          : protocol === 'A2A'
            ? 'A2A · tasks/get'
            : (method ?? 'GET'))
    return [
      {
        id,
        name,
        protocol,
        purpose,
        method: transport ?? protocol,
        category: web?.category ?? (protocol === 'WEB' ? (method ?? 'Web取得') : protocol),
      },
    ]
  })
}

export function toolRequirements(state: Session) {
  return state.assignments
    .filter((job) => !job.supersededBy)
    .flatMap((job) => job.sources.filter((s) => s.route !== 'manual').map((source) => ({ job, source })))
}

export function pageTagSuggestions(data: Pick<Dashboard, 'endpoints' | 'state'>, tools: boolean) {
  const keys = new Set(
    (tools ? toolEndpoints(data.endpoints) : modelEndpoints(data.endpoints)).map(
      (ep) => 'endpoint:' + ep.id,
    ),
  )
  if (tools) for (const { id } of officialTools) keys.add('official:' + id)
  return Object.entries(data.state.connectionTags ?? {})
    .filter(([key]) => keys.has(key) || (!tools && key.startsWith('model:')))
    .flatMap(([, tags]) => tags)
}

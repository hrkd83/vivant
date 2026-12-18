import { agentNameFor, type Employee } from './agentTypes.ts'

// Local intent only. Foundry versions and instance identities cannot be inferred
// from a Vivant definition revision, even when an Entra link already exists.
export type HostedPlanInput = {
  employees: Pick<Employee, 'id' | 'status' | 'agent' | 'entra'>[]
}

export class HostedPlanError extends Error {}

function uuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)
}

export function hostedPlan(input: HostedPlanInput, summaryOnly = false) {
  if (!Array.isArray(input?.employees)) throw new HostedPlanError('AI社員名簿を取得できません。')
  const employees = new Set<string>()
  const names = new Set<string>()
  const identities = new Set<string>()
  const totals = { employees: input.employees.length, active: 0, suspended: 0, retired: 0, linkedEntra: 0 }
  const agents = input.employees.map((item, index) => {
    function invalid(reason: string): never {
      throw new HostedPlanError('AI社員名簿の' + (index + 1) + '件目で' + reason)
    }
    if (!uuid(item?.id)) return invalid('社員IDが不正です。')
    const { status, agent, entra } = item
    const id = item.id.toLowerCase()
    if (employees.has(id)) return invalid('社員IDが重複しています。')
    employees.add(id)
    if (!agent || !Number.isSafeInteger(agent.revision) || agent.revision < 1)
      return invalid('エージェント定義の版を確認できません。')
    if (names.has(agent.name)) return invalid('登録予定名が重複しています。')
    if (agent.name !== agentNameFor(id)) return invalid('登録予定名と社員IDが一致しません。')
    names.add(agent.name)
    if (status !== 'active' && status !== 'suspended' && status !== 'retired')
      return invalid('在籍状態が不正です。')
    totals[status]++
    if (entra !== undefined) {
      if (!uuid(entra?.tenantId) || !uuid(entra?.objectId)) return invalid('Entra連携情報が不正です。')
      const key = (entra.tenantId + '/' + entra.objectId).toLowerCase()
      if (identities.has(key)) return invalid('Entraのオブジェクトが重複しています。')
      identities.add(key)
      totals.linkedEntra++
    }
    // Never serialize the input record, its Entra IDs, or user-supplied settings.
    return {
      employeeId: id,
      agentName: agent.name,
      localRevision: agent.revision,
      status,
      intent: status === 'active' ? 'ensure-dedicated-agent' : 'disable-if-present',
      existingEntraLink: !!entra,
    }
  })
  return {
    kind: 'vivant.hosted-agent-plan.v1',
    mode: 'offline',
    azureVerified: false,
    target: {
      createDedicatedResources: true,
      exampleNames: {
        resourceGroup: 'rg-vivant-test-<suffix>',
        foundryAccount: 'fd-vivant-test-<suffix>',
        project: 'prj-vivant-test',
      },
      deployModels: false,
      externalGateway: ['models', 'API', 'MCP', 'A2A'],
    },
    policy: {
      registration: 'one-hosted-agent-per-employee',
      identity: 'verify-unique-instance-identity',
      image: 'shared-vivant-runtime',
      session: 'stop-on-completion-or-failure',
    },
    totals,
    ...(!summaryOnly && { agents: agents.sort((a, b) => a.employeeId.localeCompare(b.employeeId)) }),
  }
}

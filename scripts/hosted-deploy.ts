// Operator-side only. Default planning never starts az, calls Azure, or opens a database.
// The one mutating operation is create-if-absent. No version updates or role assignments.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { azureNames } from '../server/azureNames.ts'
import { mkdir, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { agentNameFor } from '../server/agentTypes.ts'
import { hostedDefinition, isSpecialistRole } from './hosted-template.ts'

class DeploymentError extends Error {}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new DeploymentError(message)
}

function uuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000'
  )
}

function label(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)
  )
}

function deploymentPost(target: Record<string, unknown>): Parameters<typeof hostedDefinition>[3] {
  if (Object.hasOwn(target, 'kind')) {
    const { kind, scope, role } = target
    check(
      label(scope) &&
        label(role) &&
        ((kind === 'worker' && scope !== 'platform' && scope !== 'trial') ||
          (kind === 'trial' &&
            scope === 'trial' &&
            /^trial-[1-9]\d{0,3}$/.test(role) &&
            target.revision === 1)),
      '委託・試行担当の区分、業務ID、職務名を確認してください。',
    )
    return { kind, scope, role }
  }
  if (!Object.hasOwn(target, 'role')) return
  check(
    isSpecialistRole(target.role),
    '本部の専門担当・品質管理担当または経営ボードの職務名を指定してください。ハヤトはroleを省略します。',
  )
  return target.role
}

export function planHosted(target: unknown) {
  check(
    target && typeof target === 'object' && !Array.isArray(target),
    '1人分の対象JSONを指定してください。',
  )
  const keys = ['employeeId', 'revision', 'endpoint', 'imageDigest', 'tenantId', 'subscriptionId']
  if (Object.hasOwn(target, 'kind') || Object.hasOwn(target, 'scope')) keys.push('kind', 'scope', 'role')
  else if (Object.hasOwn(target, 'role')) keys.push('role')
  check(
    isDeepStrictEqual(Object.keys(target).sort(), keys.sort()),
    '対象JSONには ' + keys.join('、') + ' だけを指定してください。',
  )
  const post = deploymentPost(target as Record<string, unknown>)
  const { employeeId, revision, endpoint, imageDigest, tenantId, subscriptionId } = target as Record<
    string,
    unknown
  >
  check(
    uuid(employeeId) && uuid(tenantId) && uuid(subscriptionId),
    '社員・テナント・サブスクリプションのIDを確認してください。',
  )
  check(
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0,
    '社員の定義版を確認してください。',
  )
  check(
    typeof imageDigest === 'string' && /^sha256:[0-9a-f]{64}$/.test(imageDigest),
    'ACRのイメージダイジェストを確認してください。',
  )
  check(typeof endpoint === 'string', 'Foundryの接続先がありません。')
  const names = azureNames(/^https:\/\/fd-([a-z0-9-]+)\./.exec(endpoint)?.[1] ?? '')
  check(names && endpoint === names.endpoint, 'VIVANTの専用Foundryプロジェクトだけを指定してください。')
  const name = agentNameFor(employeeId)
  const { registry, group, foundryAccount, project } = names
  const resource = '/subscriptions/' + subscriptionId + '/resourceGroups/' + group + '/providers/'
  const projectId =
    resource + 'Microsoft.CognitiveServices/accounts/' + foundryAccount + '/projects/' + project
  const registryId = resource + 'Microsoft.ContainerRegistry/registries/' + registry
  const definition = hostedDefinition(
    registry + '.azurecr.io/hayato@' + imageDigest,
    employeeId,
    revision,
    post,
  )
  const fields: Exclude<typeof post, string | undefined> | { role?: string } =
    typeof post === 'object' ? post : post ? { role: post } : {}
  const plan = {
    tenantId,
    subscriptionId,
    projectId,
    registryId,
    endpoint,
    employeeId,
    ...fields,
    name,
    revision,
    imageDigest,
    definition,
  }
  const planHash = createHash('sha256').update(JSON.stringify(plan)).digest('hex')
  return { ...plan, planHash }
}

type Plan = ReturnType<typeof planHosted>
type IO = {
  cli(args: string[]): unknown
  http: typeof fetch
  wait(ms: number): Promise<unknown>
}
const io: IO = {
  cli(args) {
    try {
      return JSON.parse(
        execFileSync('az', [...args, '--output', 'json', '--only-show-errors'], {
          encoding: 'utf8',
          timeout: 30000,
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      )
    } catch {
      throw new DeploymentError('Azure CLIの認証状態とアクセス権限を確認してください。')
    }
  },
  http: fetch,
  wait: delay,
}

const arm = 'https://management.azure.com'
const graph = 'https://graph.microsoft.com'
const ai = 'https://ai.azure.com'

function client(plan: Plan, ops: IO) {
  const account = ops.cli(['account', 'show']) as Record<string, unknown>
  check(
    account?.id === plan.subscriptionId &&
      account.tenantId === plan.tenantId &&
      account.environmentName === 'AzureCloud',
    'Azure CLIの対象テナント、サブスクリプション、クラウドが一致しません。',
  )
  const tokens = new Map<string, string>()
  return async (
    resource: typeof arm | typeof ai | typeof graph,
    path: string,
    body?: object,
    allowMissing = false,
  ) => {
    if (!tokens.has(resource)) {
      const token = ops.cli([
        'account',
        'get-access-token',
        '--subscription',
        plan.subscriptionId,
        '--resource',
        resource,
      ]) as Record<string, unknown>
      check(
        token?.tenant === plan.tenantId &&
          token.subscription === plan.subscriptionId &&
          typeof token.accessToken === 'string' &&
          /^[!-~]+$/.test(token.accessToken),
        '対象テナントの認証を確認してください。',
      )
      tokens.set(resource, token.accessToken)
    }
    const url = (resource === ai ? plan.endpoint : resource) + path
    const response = await ops.http(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: 'Bearer ' + tokens.get(resource),
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
    if (allowMissing && response.status === 404) return null
    check(
      response.ok,
      '対象の確認に失敗しました。' + resource + ' HTTP ' + response.status + '。自動再送しません。',
    )
    const result = await response.json()
    check(result && typeof result === 'object' && !Array.isArray(result), '応答の形式を確認できません。')
    return result
  }
}

function checkDefinition(plan: Plan, value: Record<string, unknown>) {
  const def = plan.definition
  for (const [key, expected] of Object.entries(def)) {
    const actual = value?.[key]
    if (key === 'session_configuration') {
      check(
        (actual as typeof def.session_configuration)?.idle_timeout_seconds ===
          def.session_configuration.idle_timeout_seconds,
        '無操作時の停止設定を確認してください。',
      )
    } else {
      check(isDeepStrictEqual(actual, expected), '登録済みの定義が一致しません。既存の版は変更しません。')
    }
  }
}

export async function deployHosted(input: unknown, args: string[], ops = io) {
  const plan = planHosted(input)
  if (!args.length) return { mode: 'offline' as const, ...plan }
  const [mode, approval, observed] = args
  const create = mode === '--apply' && args.length === 2
  const verify = mode === '--verify' && args.length === 3 && (observed === 'graph' || uuid(observed))
  check(
    (create || verify) && approval === plan.planHash,
    '対象確認には --apply <planHash> または --verify <planHash> <graph|EntraObjectId> を指定してください。',
  )

  if (!create) return reconcile(plan, ops, observed)
  // GET followed by POST is not a distributed lock. Serialize creation from
  // this deployment workstation, including attempts with different digests.
  const lock = join(tmpdir(), 'vivant-' + plan.name + '.lock')
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch {
    throw new DeploymentError('この社員の登録が既に実行中か、配備ロックを取得できません。')
  }
  try {
    return await reconcile(plan, ops)
  } finally {
    await rmdir(lock)
  }
}

async function reconcile(plan: Plan, ops: IO, observed?: string) {
  const create = observed === undefined
  const api = client(plan, ops)
  const { projectId, registryId, tenantId, name, employeeId, revision, imageDigest, endpoint, role } = plan
  const post = 'kind' in plan ? { kind: plan.kind, scope: plan.scope, role } : role && { role }
  const project = await api(arm, projectId + '?api-version=2025-06-01')
  const registry = await api(arm, registryId + '?api-version=2025-11-01')
  const projectIdentity = project.identity?.principalId
  check(
    project.id?.toLowerCase() === projectId.toLowerCase() &&
      uuid(projectIdentity) &&
      project.identity.tenantId === tenantId &&
      registry.id?.toLowerCase() === registryId.toLowerCase() &&
      registry.properties?.loginServer === plan.definition.container_configuration.image.split('/')[0],
    '登録先のプロジェクト、マネージドID、レジストリを確認してください。',
  )

  const path = '/agents/' + name
  const query = '?api-version=v1'
  const existing = await api(ai, path + query, undefined, create)
  let latest
  if (existing) {
    check(existing.name === name, 'Foundryの登録名が一致しません。')
    latest = existing.versions?.latest
    checkDefinition(plan, latest?.definition)
  } else {
    // Expect version 1 only. After an ambiguous failure, verify the result
    // separately. Never issue a second POST automatically.
    check(create, '対象社員の登録が見つかりません。')
    const result = await api(ai, '/agents' + query, { name, definition: plan.definition })
    check(
      result.name === name && result.versions?.latest?.version === '1',
      '作成結果を確認できません。再度照合してください。',
    )
    latest = result.versions.latest
  }
  const version = latest?.version
  check(typeof version === 'string' && /^[1-9]\d{0,9}$/.test(version), 'Foundryの版が不明です。')
  for (let i = 0; ; i++) {
    const current = await api(ai, path + '/versions/' + version + query)
    check(current.name === name && current.version === version, '配備対象の版が一致しません。')
    if (current.status === 'active') {
      checkDefinition(plan, current.definition)
      break
    }
    check(
      current.status === 'creating' && i < 120,
      '有効な版を確認できません。Foundryの配備状況を確認してください。',
    )
    await ops.wait(5000)
  }

  const agent = await api(ai, path + query)
  check(
    agent.name === name && agent.state === 'enabled' && agent.versions?.latest?.version === version,
    '照合中にエージェントの状態または版が変わりました。',
  )
  checkDefinition(plan, agent.versions.latest.definition)
  const config = agent.agent_endpoint
  const auth = config?.authorization_schemes
  const rules = config?.version_selector?.version_selection_rules
  check(
    config?.protocol_configuration?.invocations_ws &&
      Array.isArray(auth) &&
      auth.length === 1 &&
      ['AzureRbac', 'Entra'].includes(auth[0].type) &&
      (!rules?.length ||
        (rules.length === 1 &&
          rules[0].type === 'FixedRatio' &&
          [version, '@latest'].includes(rules[0].agent_version) &&
          rules[0].traffic_percentage === 100)),
    '接続プロトコル、RBACまたは配信中の版を確認してください。',
  )
  const identity = agent.instance_identity
  const objectId = identity?.principal_id
  check(
    uuid(objectId) &&
      objectId !== employeeId &&
      objectId !== projectIdentity &&
      objectId !== agent.blueprint?.principal_id &&
      (!identity.status || identity.status === 'active') &&
      (!existing?.instance_identity?.principal_id || existing.instance_identity.principal_id === objectId),
    '社員固有のEntra Agent IDを確認できません。',
  )
  if (create)
    return {
      mode: 'pending-verification' as const,
      tenantId,
      name,
      version,
      principalId: objectId,
      ...post,
    }

  if (observed === 'graph') {
    const entry = await api(
      graph,
      '/v1.0/servicePrincipals/' + objectId + '/microsoft.graph.agentIdentity?$select=id,accountEnabled',
    )
    check(
      entry.id === objectId && entry.accountEnabled === true,
      'Entra上で有効な社員のAgent IDを確認できません。',
    )
  } else {
    check(objectId === observed, 'Entra管理センターで確認したIDが一致しません。')
  }
  return {
    employeeId,
    name,
    revision,
    endpoint,
    version,
    tenantId,
    objectId,
    imageDigest,
    ...post,
  }
}

export { planHosted as planHayato, deployHosted as deployHayato }

if (import.meta.main) {
  try {
    const chunks = []
    let size = 0
    for await (const data of process.stdin) {
      size += data.length
      check(size <= 4096, '対象JSONのサイズを確認してください。')
      chunks.push(data)
    }
    const target = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    console.log(JSON.stringify(await deployHosted(target, process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error(
      error instanceof DeploymentError
        ? error.message
        : '配備の確認に失敗しました。入力JSON、権限と通信経路を確認し、再送前に登録状況を照合してください。',
    )
    process.exitCode = 1
  }
}

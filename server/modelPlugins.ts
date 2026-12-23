import {
  documentBundle,
  serviceEntries,
  savedService,
  serviceOperations,
  validDocumentBundle,
} from './azureServices.ts'
import { pluginRoute } from './pluginAuth.ts'
import {
  decisionId,
  directKeys,
  pluginOperation,
  routeHash,
  validCustomVersion,
  verifiedConnection,
} from './pluginBindings.ts'
import { gatewayFor, gatewayOrigin, supportsGateway } from './modelGateway.ts'
import { inferModelApi, validModelId } from './modelApi.ts'
import { requestURL } from './pluginRoute.ts'
import { createHash } from 'node:crypto'
import type { Command, ModelGrant, ModelPlugin, OfficialCatalog } from './schema.ts'
import { availableForUse, currentCatalog, forNewPlan, retirement } from './modelRegistry.ts'
import { definitions, versionedModel } from './modelCatalog.ts'
import { modelKey } from './foundryCatalog.ts'

type Route = { resource: string; deployment: string }
type Profile = {
  text?: Route | { url: string; deployment: string }
  voice?: Route | { url: string; deployment: string }
  executionModels?: string[]
  assetModels?: string[]
  decision?: Route
  organization?: Partial<Record<'astra' | 'sol', string>>
  speech?: true
}
// The shared profile and explicit per-model connections are independent.
// Discovery never grants access to the shared Foundry credentials.
function routes(config: Profile) {
  const map = new Map<string, { deployment: string; binding: string; resource: string }>()
  function add(id: string, resource: string, deployment: string) {
    const binding = createHash('sha256')
      .update(JSON.stringify([id, resource, deployment]))
      .digest('hex')
    map.set(id, { deployment, binding, resource })
  }
  const { text, voice } = config
  if (text && 'resource' in text) {
    for (const id of [...(config.executionModels ?? []), ...(config.assetModels ?? [])])
      add(id, text.resource, id)
    for (const seat of ['sol', 'astra'] as const) {
      const [resource, id] = config.organization?.[seat]?.split('/') ?? []
      if (id && resource === text.resource && definitions.some((d) => d.id === id && d.kind === 'text'))
        add(id, resource, id)
    }
    add(text.deployment, text.resource, text.deployment)
    if (config.speech)
      for (const { id, service } of Object.values(serviceOperations))
        if (service === 'speech') add(id, text.resource, id)
  }
  if (voice && 'resource' in voice) add(voice.deployment, voice.resource, voice.deployment)
  if (config.decision) add(decisionId, config.decision.resource, config.decision.deployment)
  return map
}

export function migrateBindings(config: Profile): ModelGrant[] {
  return Array.from(routes(config), ([id, { deployment, binding }]) => ({
    id,
    deployment,
    binding,
    enabled: true,
  }))
}

export function pluginPolicy(config: Profile, grants: ModelGrant[]) {
  const connections = routes(config)
  const allowed = new Set(
    grants
      .filter((g) => {
        const route = connections.get(g.id)
        return (
          !g.connection &&
          g.enabled &&
          !!route &&
          g.binding === route.binding &&
          route.deployment === g.deployment
        )
      })
      .map((g) => g.id),
  )
  return (id: string) => allowed.has(id) && availableForUse(id, connections.get(id)?.deployment)
}

export function plugins(
  config: Profile,
  grants: ModelGrant[],
  catalog: OfficialCatalog = currentCatalog(),
  draft?: string,
): ModelPlugin[] {
  const connections = routes(config)
  const saved = new Map(grants.map((g) => [g.id, g]))
  const rows = new Map<string, OfficialCatalog['models'][number]>()
  const existing = new Map(grants.map((g) => [modelKey(g.id), g.id]))
  for (const m of catalog.models) {
    const key = modelKey(m.id)
    const id =
      existing.get(key) ??
      definitions.find((d) => modelKey(d.id) === key)?.id ??
      versionedModel(m.id)?.id ??
      m.id
    rows.set(id, m)
  }
  const services = serviceEntries(catalog.services)
  const keys = new Set([...rows.keys(), ...services.keys(), ...saved.keys()])
  if (draft && validModelId(draft) && ![...keys].some((key) => modelKey(key) === modelKey(draft)))
    keys.add(draft)
  return Array.from(keys, (id): ModelPlugin | undefined => {
    const m = rows.get(id)
    const liveService = services.get(id)
    const service = liveService ?? (saved.has(id) ? savedService(id) : undefined)
    const def = definitions.find((d) => d.id === id)
    const versioned = versionedModel(id)
    const voice = id === config.voice?.deployment || versioned?.kind === 'voice'
    const grant = saved.get(id),
      route = connections.get(id)
    const expires = retirement(id, grant?.connection ? undefined : route?.deployment)
    const expired =
      !validCustomVersion(id) || (!grant?.connection && !!expires && Date.parse(expires) <= Date.now())
    if ((expired || (liveService && liveService.state !== 'available')) && !grant) return
    const validBundle = !grant || validDocumentBundle(grant)
    const reason = expired
      ? 'この版は廃止済みです。'
      : service
        ? !pluginOperation(id)
          ? '公式一覧に掲載。実行用の接続方式は未対応です。'
          : liveService?.state === 'retired'
            ? 'このサービスは廃止済みです。'
            : !grant?.enabled && liveService?.state !== 'available'
              ? '公式一覧の現行サービスとして確認できません。'
              : undefined
        : undefined
    const usable = route && !expired && availableForUse(id, route.deployment)
    const suggestedApi = service ? undefined : inferModelApi(id, m?.interfaces)
    const operation = grant?.connection
      ? pluginOperation(id, grant.connection)
      : service
        ? pluginOperation(id)
        : suggestedApi
    const gateway = service ? gatewayFor(operation, id) : gatewayOrigin()
    return {
      id,
      name: def?.name ?? versioned?.name ?? service?.name ?? id,
      kind: service?.kind ?? grant?.connection?.api ?? suggestedApi ?? (voice ? 'voice' : 'other'),
      ...(suggestedApi && { suggestedApi }),
      ...(service && { service: service.service }),
      ...(grant?.connection && validBundle && documentBundle(id)),
      reasoningProfile: def?.reasoningProfile,
      ...(expires && { retirement: expires, retiringSoon: !forNewPlan(id) }),
      purpose:
        def?.purpose ??
        versioned?.purpose ??
        service?.purpose ??
        (voice ? 'リアルタイム音声会話' : (m?.purpose ?? '未確認')),
      deployments: usable ? [route.deployment] : [],
      connection: grant?.connection,
      configurable: !service || !!operation,
      ...(operation && { operation }),
      ...(operation &&
        usable && { managedURL: requestURL('https://' + route.resource + '.openai.azure.com', operation) }),
      ...((!service || supportsGateway(operation, id)) && { apim: true }),
      ...(gateway && { gateway }),
      managed: !!grant && !grant.connection,
      directKey: directKeys(),
      deployment: grant?.deployment,
      status: grant?.enabled ? 'enabled' : grant ? 'registered' : 'candidate',
      reason: !validBundle
        ? '登録モデルを確認できません。接続を解除して再登録してください。'
        : grant?.enabled &&
            (grant.connection
              ? !verifiedConnection(id, grant.connection)
              : !usable || route.binding !== grant.binding || route.deployment !== grant.deployment)
          ? '利用許可の対象だった配備を確認できません。無効化して接続を確認してください。'
          : reason,
    }
  }).filter((model) => model !== undefined)
}

export type PluginCommand = Extract<Command, { action: 'modelPlugin' }>
export function nextGrants(config: Profile, grants: ModelGrant[], cmd: PluginCommand) {
  const plugin = plugins(config, grants, currentCatalog(), cmd.connection ? cmd.target : undefined).find(
    (p) => p.id === cmd.target,
  )
  const op = cmd.operation
  const prior = grants.find((g) => g.id === cmd.target)
  const route = routes(config).get(cmd.target)
  if (
    !plugin ||
    Object.keys(cmd).some(
      (k) =>
        ![
          'action',
          'target',
          'operation',
          'deployment',
          'connection',
          'apiKey',
          'expectedSeq',
          'requestId',
        ].includes(k),
    )
  )
    return
  const next = grants.filter((g) => g !== prior)
  const bundle = documentBundle(plugin.id)
  if (cmd.connection !== undefined || cmd.apiKey !== undefined) {
    if (
      !plugin.configurable ||
      plugin.reason ||
      cmd.deployment !== undefined ||
      !((op === 'register' && !prior) || (op === 'update' && prior && !prior.enabled)) ||
      !cmd.connection
    )
      return
    // Pin the API at save time. An unknown API still allows an inactive
    // connection to be saved, but never authorizes an outgoing request.
    const operation = plugin.service ? plugin.operation : (cmd.connection.api ?? plugin.suggestedApi)
    if (plugin.service && (!operation || cmd.connection.api !== undefined)) return
    try {
      const connection = pluginRoute(cmd.connection, operation, plugin.id)
      if (!plugin.service && !connection.api) connection.api = plugin.suggestedApi ?? null
      const direct = connection.auth === 'key' && !connection.keyEnv
      if (direct !== (cmd.apiKey !== undefined) || (direct && !directKeys())) return
      return [
        ...next,
        { id: plugin.id, connection, deployment: connection.deployment, enabled: false, ...bundle },
      ]
    } catch {
      return
    }
  }
  if (op === 'remove') return prior && !prior.enabled && cmd.deployment === undefined ? next : undefined
  if (op === 'disable')
    return prior?.enabled && cmd.deployment === undefined
      ? [
          ...next,
          {
            id: prior.id,
            connection: prior.connection,
            deployment: prior.deployment,
            enabled: false,
            ...bundle,
          },
        ]
      : undefined
  if (op === 'enable' && prior?.connection) {
    const c = prior.connection
    if (
      prior.enabled ||
      plugin.reason ||
      !verifiedConnection(prior.id, c) ||
      (cmd.deployment !== undefined && cmd.deployment !== c.deployment) ||
      (c.keyEnv && !process.env[c.keyEnv]) ||
      (c.auth === 'key' && !c.keyEnv && !directKeys()) ||
      next.some((g) => g.enabled && g.connection?.endpoint === c.endpoint && g.deployment === c.deployment)
    )
      return
    return [...next, { ...prior, ...bundle, binding: routeHash(prior.id, c), enabled: true }]
  }
  // Services without an administrator-provided route require an explicit connection.
  if (plugin.service && !route) return
  if (op === 'register' && !route && !plugin.operation) return
  if (plugin.reason || (cmd.deployment !== undefined && !plugin.deployments.includes(cmd.deployment)))
    return
  if (
    (op === 'register' && !prior) ||
    (op === 'update' && prior && !prior.enabled && route && cmd.deployment === route.deployment)
  )
    return [...next, { id: plugin.id, deployment: cmd.deployment, enabled: false }]
  if (
    op === 'enable' &&
    prior &&
    !prior.enabled &&
    route &&
    plugin.deployments.includes(route.deployment) &&
    (cmd.deployment ?? prior.deployment) === route.deployment
  )
    return [...next, { id: plugin.id, deployment: route.deployment, binding: route.binding, enabled: true }]
}

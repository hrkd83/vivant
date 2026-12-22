import { serviceOperations } from './azureServices.ts'
import { localPaths } from './localPaths.ts'
import { paths as pluginPaths } from './pluginRoute.ts'
import {
  customRoute,
  connectionDigest,
  customIds,
  customCredential,
  pluginOperation,
  setBindings,
  textId,
  liveId,
  decisionId,
} from './pluginBindings.ts'
import { availableForUse, forNewPlan } from './modelRegistry.ts'
import { definitions, executionEfforts } from './modelCatalog.ts'
import { inferModelApi, isModelApi } from './modelApi.ts'
import { bindModelApi, modelName } from './decisionModels.ts'
import { plugins, pluginPolicy, migrateBindings, nextGrants, type PluginCommand } from './modelPlugins.ts'
import type {
  Assignment,
  ExecutionChoice,
  ModelApi,
  ModelConnection,
  ModelGrant,
  ModelRole,
  ResearchServices,
  RoleBindings,
  Setup,
} from './schema.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { isIP } from 'node:net'
import { cognitiveResource, foundryResource, managedToken } from './azure.ts'

export const aiTextId = 'vivant-text'
const advisorCatalog = {
  astra: [{ deployment: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }],
  sol: [
    { deployment: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
    { deployment: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' },
  ],
} as const
export type AdvisorModel = keyof typeof advisorCatalog
const advisors = Object.keys(advisorCatalog) as AdvisorModel[]
const paths = { text: 'responses', voice: 'live/sessions' }
const audiences = {
  text: foundryResource,
  voice: cognitiveResource,
  decision: cognitiveResource,
  speech: cognitiveResource,
}
const headers = ['Authorization', 'api-key', 'Ocp-Apim-Subscription-Key'] as const
type Kind = keyof typeof paths
type Azure = { resource: string; deployment: string; keyResourceGroup?: string }
type APIM = { url: string; deployment: string; keyEnv: string; keyHeader: (typeof headers)[number] }
type Defaults = { secretary?: string; design?: string; execution?: string }
type Config = {
  text?: Azure | APIM
  voice?: Azure | APIM
  decision?: Azure
  speech?: true
  executionModels?: string[]
  assetModels?: string[]
  unavailableModels?: string[]
  defaults?: Defaults
  name?: string
  organization?: Partial<Record<Kind | AdvisorModel, string>>
}

let config: Config = {}
const purposes: Record<ModelApi, string> = {
  text: 'テキストの生成・推論',
  image: '画像生成用',
  embedding: '文書のベクトル化・検索用',
  voice: 'リアルタイム音声会話',
  decision: 'モデルと推論強度の選定・条件分岐',
}
// A route identifies its API independently of its deployment alias. Never
// borrow permissions or a protocol from a similarly named model.
function individualApi(id: string) {
  const route = customRoute(id)
  if (!route) return
  const api = pluginOperation(id, route)
  if (isModelApi(api)) return api
}
bindModelApi(individualApi)

function executionDefinitions() {
  const ids = new Set([
    ...definitions.map((m) => m.id),
    ...(config.executionModels ?? []),
    ...(config.assetModels ?? []),
    ...(config.unavailableModels ?? []),
    ...(config.decision ? [decisionId] : []),
    ...customIds(),
  ])
  return [...ids].flatMap((id) => {
    const def = definitions.find((m) => m.id === id)
    const kind = customRoute(id) ? individualApi(id) : (def?.kind ?? inferModelApi(id))
    if (!kind || kind === 'voice') return []
    const purpose = def?.kind === kind ? def.purpose : purposes[kind]
    return [{ id, kind, name: modelName(id), purpose }]
  })
}

let setup: Setup | undefined
export function setSetup(value?: Setup) {
  setup = value
}
export function hasSetup() {
  return setup !== undefined
}
let roles: RoleBindings = {}
const trialRoles = new AsyncLocalStorage<RoleBindings>()
const bindingOf = (role: ModelRole): RoleBindings[ModelRole] =>
  trialRoles.getStore()?.[role] ?? roles[role] ?? (role === 'text' ? setup?.conversation : undefined)
// Keep the proposed conversation local to the ledger transaction. The live
// route changes only after the setup record has been committed.
export function withSetupConversation<T>(text: NonNullable<Setup['conversation']>, run: () => T) {
  return trialRoles.run({ text }, run)
}
export function setRoleBindings(value?: RoleBindings) {
  roles = value ? structuredClone(value) : {}
}

// The trusted profile defines available resources. The organization's ledger
// grants a subset, including for direct calls outside workflow selection.
let grantCheck: ((id: string) => boolean) | undefined
let grantsInOrder: ModelGrant[] | undefined
const permitted = (id: string) => !grantCheck || grantCheck(id)
export function applyGrants(grants: ModelGrant[]) {
  grantCheck = pluginPolicy(config, grants)
  const prior = grantsInOrder
  grantsInOrder = grants
  const restore = setBindings(grants)
  return () => {
    restore()
    grantsInOrder = prior
  }
}
export function withProposedGrants<T>(grants: ModelGrant[], run: () => T): T {
  const previous = grantCheck
  const restore = applyGrants(grants)
  try {
    return run()
  } finally {
    restore()
    grantCheck = previous
  }
}
export function legacyGrants() {
  return migrateBindings(config)
}
export function modelPlugins(grants: ModelGrant[]) {
  const use: Record<ModelRole, string> = {
    text: 'AIハヤトの会話・業務設計',
    voice: 'AIハヤトの音声会話',
    board: '経営ボードの審議・専門検討',
    astra: '専門検討',
    execution: '定例業務の既定モデル',
    decision: 'モデルと推論強度の選定・条件分岐',
  }
  const mapped = (Object.keys(use) as ModelRole[]).map((role) => ({
    id: roleModel(role),
    label: use[role],
  }))
  return plugins(config, grants).map((model) => ({
    ...model,
    usage:
      mapped
        .filter((entry) => entry.id === model.id)
        .map((entry) => entry.label)
        .join(' ／ ') || undefined,
  }))
}
export function changeGrants(grants: ModelGrant[], command: PluginCommand) {
  return nextGrants(config, grants, command)
}

// A connection check only exercises the deployment already published by
// the server's profile. No address or header comes from the check request.
export async function profileForCheck(id: string, deployment: string, signal: AbortSignal) {
  const model = plugins(config, []).find((p) => p.id === id)
  if (!model?.operation || !model.managedURL || !model.deployments.includes(deployment)) throw Error()
  const op = model.operation
  const speech = op === 'tts' || op === 'stt'
  const kind = speech ? 'speech' : op === 'voice' || op === 'decision' ? op : 'text'
  const target = kind === 'voice' ? config.voice : kind === 'decision' ? config.decision : config.text
  if (!target || !('resource' in target)) throw Error()
  const key = await azureCredential(kind, target, signal)
  const headers: Record<string, string> =
    target.keyResourceGroup && kind !== 'voice'
      ? { [speech ? 'Ocp-Apim-Subscription-Key' : 'api-key']: key }
      : { Authorization: 'Bearer ' + key }
  return { url: model.managedURL, model: deployment, headers }
}

let localKey: string | undefined

function check(value: unknown): asserts value {
  if (!value) throw new Error('AI 接続設定の形式を確認してください。')
}

function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).every((key) => allowed.includes(key)))
}

function route(value: unknown): Azure | APIM | undefined {
  if (value == null) return undefined
  if (typeof value === 'object' && Object.hasOwn(value, 'resource')) {
    fields(value, ['resource', 'deployment', 'keyResourceGroup'])
    const { resource, deployment, keyResourceGroup } = value
    check(typeof resource === 'string' && /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i.test(resource))
    check(
      keyResourceGroup === undefined ||
        (typeof keyResourceGroup === 'string' && /^[a-z0-9][a-z0-9_-]{0,89}$/i.test(keyResourceGroup)),
    )
    check(validDeployment(deployment))
    return { resource, deployment, keyResourceGroup }
  }
  fields(value, ['url', 'deployment', 'keyEnv', 'keyHeader'])
  const { url, deployment, keyEnv, keyHeader } = value
  check(validDeployment(deployment))
  check(typeof url === 'string' && url.length <= 2048 && !/[\s?#\\]/.test(url))
  const parsed = URL.parse(url)
  check(
    parsed &&
      parsed.protocol === 'https:' &&
      parsed.href === url &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname !== '/' &&
      parsed.hostname.includes('.') &&
      !isIP(parsed.hostname) &&
      !parsed.hostname.endsWith('.localhost') &&
      !parsed.hostname.endsWith('.'),
  )
  check(typeof keyEnv === 'string' && /^VIVANT_APIM_[A-Z0-9_]+$/.test(keyEnv))
  const header = headers.find((h) => h === keyHeader)
  check(header)
  return { url, deployment, keyEnv, keyHeader: header }
}

function validDeployment(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,62}[a-z0-9]$/i.test(value)
}

// Startup only. Importing the gateway or listing endpoints never reads local files or invokes Azure CLI.
export function initAIConfig() {
  config = {}
  setup = undefined
  setRoleBindings()
  setBindings([])
  grantCheck = undefined
  grantsInOrder = undefined
  localKey = undefined
  const path = process.env.VIVANT_AI_CONFIG
  const profile = process.env.VIVANT_MODEL_PROFILE
  if (process.env.VIVANT_RUNTIME === 'azure') {
    // Only the explicit deployment profile is eligible for the app identity.
    // Never fall through to a developer's config file or CLI credentials.
    check(path === '' && !process.env.VIVANT_FOUNDRY_DIGEST)
    if (profile) {
      check(Buffer.byteLength(profile) <= 16384)
      config = sharedFoundry(profile, 'managed').parsed
    }
    return
  }
  check(!profile && !process.env.CONTAINER_APP_NAME)
  if (path === '') return
  const source = path ?? localPaths().aiConfig
  let raw: string
  try {
    raw = fs.readFileSync(source, 'utf8')
  } catch (error) {
    if (path === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new Error('AI 接続設定ファイルを読み取れません。')
  }
  config = parseConfig(raw)
}

function parseConfig(raw: string, managed = false): Config {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('AI 接続設定の JSON を確認してください。')
  }
  fields(data, [
    'text',
    'voice',
    'decision',
    'speech',
    'defaults',
    'organization',
    'executionModels',
    'assetModels',
    'unavailableModels',
  ])
  const decision = route(data.decision)
  if (decision)
    check(
      'resource' in decision &&
        (managed || decision.keyResourceGroup) &&
        decision.deployment === 'decision-1-1',
    )
  const { organization = {} } = data
  fields(organization, ['text', 'voice', ...advisors])
  for (const route of Object.values(organization))
    check(typeof route === 'string' && /^[a-z0-9-]{3,63}\/[a-z0-9._-]{2,64}$/i.test(route))
  const { defaults = {} } = data
  fields(defaults, ['secretary', 'design', 'execution'])
  for (const id of Object.values(defaults))
    check(typeof id === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(id))
  let name: string | undefined
  if (data.text && typeof data.text === 'object' && 'name' in data.text) {
    const value = data.text.name
    check(typeof value === 'string' && value.trim() && /^[\p{L}\p{N}\p{M} ._・()（）-]{1,60}$/u.test(value))
    name = value.trim()
    const { name: _, ...text } = data.text
    data.text = text
  }
  const text = route(data.text)
  if (data.speech !== undefined)
    check(
      data.speech === true &&
        text &&
        'resource' in text &&
        organization.text === text.resource + '/' + text.deployment,
    )
  const registrations: Pick<Config, 'executionModels' | 'assetModels' | 'unavailableModels'> = {}
  const seen = new Set<string>()
  for (const field of ['executionModels', 'assetModels', 'unavailableModels'] as const) {
    const ids = data[field]
    if (ids === undefined) continue
    check(
      Array.isArray(ids) &&
        ids.length &&
        text &&
        'resource' in text &&
        organization.text === text.resource + '/' + text.deployment,
    )
    if (field === 'executionModels' && decision) {
      check(
        'resource' in decision &&
          decision.resource === text.resource &&
          decision.keyResourceGroup === text.keyResourceGroup,
      )
    }
    for (const id of ids) {
      check(validDeployment(id))
      const kind = inferModelApi(id)
      check(kind && kind !== 'decision' && kind !== 'voice' && !seen.has(id))
      check(
        field === 'unavailableModels'
          ? id !== text.deployment
          : field === 'executionModels'
            ? kind === 'text'
            : kind === 'image' || kind === 'embedding',
      )
      seen.add(id)
    }
    registrations[field] = [...ids]
  }
  return {
    text,
    voice: route(data.voice),
    decision,
    defaults,
    name,
    organization,
    ...registrations,
    ...(data.speech === true && { speech: true as const }),
  }
}

// The container profiles only support a single explicitly approved Foundry.
// No custom URL, developer secret or alternate account can receive a token.
function sharedFoundry(raw: string, auth: 'key' | 'managed' = 'key') {
  const parsed = parseConfig(raw, auth === 'managed')
  const { text, voice, decision, organization } = parsed
  check(text && 'resource' in text && (auth === 'key' ? text.keyResourceGroup : !text.keyResourceGroup))
  check(voice && 'resource' in voice)
  for (const target of [voice, decision]) {
    if (target)
      check(target.resource === text.resource && target.keyResourceGroup === text.keyResourceGroup)
  }
  check(organization?.text === text.resource + '/' + text.deployment)
  check(organization.voice === voice.resource + '/' + voice.deployment)
  if (auth === 'managed') {
    check(Object.values(parsed.defaults ?? {}).every((id) => id === aiTextId))
    for (const advisor of advisors) {
      const grant = organization[advisor]
      if (grant)
        check(advisorCatalog[advisor].some(({ deployment }) => grant === text.resource + '/' + deployment))
    }
  }
  return { parsed, text }
}

// Offline conversion for an operator preparing the Bicep parameters. Only
// names and existing grants are transferable. Never carry an auth method.
export function deploymentProfile(raw: string) {
  const { parsed, text } = sharedFoundry(raw)
  const routeFor = (endpoint: Azure) => ({ resource: endpoint.resource, deployment: endpoint.deployment })
  const settings = {
    text: routeFor(text),
    voice: routeFor(parsed.voice as Azure),
    ...(parsed.decision && { decision: routeFor(parsed.decision) }),
    ...(parsed.speech && { speech: true }),
    organization: parsed.organization,
    defaults: parsed.defaults,
    ...(parsed.executionModels && { executionModels: parsed.executionModels }),
    ...(parsed.assetModels && { assetModels: parsed.assetModels }),
    ...(parsed.unavailableModels && { unavailableModels: parsed.unavailableModels }),
  }
  sharedFoundry(JSON.stringify(settings), 'managed')
  return settings
}

export async function readLocalFoundryKey(raw: string) {
  check(!process.env.CONTAINER_APP_NAME && !process.env.VIVANT_RUNTIME)
  const { text } = sharedFoundry(raw)
  return azureCredential('text', text)
}

export function installLocalFoundry(raw: string, key: string) {
  check(process.env.VIVANT_RUNTIME === 'local-container' && process.env.VIVANT_AI_CONFIG === '')
  check(!process.env.CONTAINER_APP_NAME && !process.env.IDENTITY_ENDPOINT)
  const { parsed } = sharedFoundry(raw)
  check(typeof key === 'string' && /^[!-~]{24,512}$/.test(key) && !raw.includes(key))
  localKey = key
  config = parsed
}

// Approvals name the actual resource/deployment, not the stable connection ID.
// A shared voice session also writes to the configured text memory.
export function organizationAccess() {
  function allowed(kind: Kind) {
    if (bindingOf(kind)) return !!approvedRole(kind)
    if (individualApi(kind === 'text' ? textId : (roleModel('voice') ?? liveId)) === kind) return true
    const route = configured(kind)
    return (
      !!route &&
      'resource' in route &&
      config.organization?.[kind] === route.resource + '/' + route.deployment
    )
  }
  const model = allowed('text') ? aiTextId : undefined
  return { model, voice: !!model && allowed('voice') }
}

// The wizard pins the board generation. Removing access must not silently
// substitute another generation on a different account.
function advisorAvailable(model: AdvisorModel, id: string) {
  if (customRoute(id)) return individualApi(id) === 'text'
  const text = config.text
  return (
    !!text &&
    'resource' in text &&
    permitted(id) &&
    config.organization?.[model] === text.resource + '/' + id
  )
}
function approvedAdvisor(model: AdvisorModel) {
  if (!advisors.includes(model) || !organizationAccess().model) return
  const role = model === 'sol' ? 'board' : 'astra'
  if (bindingOf(role)) {
    const target = approvedRole(role)
    return target ? { deployment: target, name: modelName(target) } : undefined
  }
  // Research begins after the selection is saved, before routine work starts.
  const pinned = model === 'sol' ? setup?.board : undefined
  if (pinned)
    return advisorAvailable(model, pinned) ? { deployment: pinned, name: modelName(pinned) } : undefined
  return (
    advisorCatalog[model].find((m) => individualApi(m.deployment) === 'text') ??
    advisorCatalog[model].find((m) => advisorAvailable(model, m.deployment))
  )
}

function operationalModels() {
  const execution = executionDefinitions()
    .filter(
      (d) =>
        d.kind === 'text' &&
        (individualApi(d.id) === 'text' ||
          (permitted(d.id) &&
            (config.executionModels?.includes(d.id) ||
              (config.text &&
                'resource' in config.text &&
                config.text.deployment === d.id &&
                config.organization?.text === config.text.resource + '/' + d.id) ||
              advisors.some((role) => advisorAvailable(role, d.id))))),
    )
    .map((d) => d.id)
  const preferred = advisorCatalog.sol.map((m) => m.deployment)
  const board = [...new Set([...preferred, ...execution])].filter((id) => advisorAvailable('sol', id))
  return { execution, board }
}

// Roles reference exact approved deployments. Access is rechecked on every
// call so an edited, expired or disabled binding cannot fall through to an
// older account or a similarly named deployment.
function actualBinding(id: string) {
  return (
    connectionDigest(id) ?? (permitted(id) ? legacyGrants().find((g) => g.id === id)?.binding : undefined)
  )
}
function decisionTargets() {
  const ids = [...customIds()].filter((id) => individualApi(id) === 'decision')
  if (config.decision && permitted(decisionId) && availableForUse(decisionId, config.decision.deployment))
    ids.push(decisionId)
  return [...new Set(ids)]
}
function roleOptions(role: ModelRole) {
  if (role === 'voice') {
    const ids = [...customIds()].filter((id) => individualApi(id) === 'voice')
    const voice = configured('voice')
    if (
      voice &&
      'resource' in voice &&
      config.organization?.voice === voice.resource + '/' + voice.deployment
    )
      ids.push(voice.deployment)
    return [...new Set(ids)]
  }
  const { execution } = operationalModels()
  if (role === 'board' || role === 'astra') {
    const seat = role === 'board' ? 'sol' : 'astra'
    return execution.filter((id) => advisorAvailable(seat, id))
  }
  if (role === 'decision') {
    const text = modelCatalog()
      .filter((m) => m.kind === 'text' && m.status === 'ready')
      .map((m) => m.id)
    return [...decisionTargets(), ...text]
  }
  return execution
}
function approvedRole(role: ModelRole) {
  const pin = bindingOf(role)
  if (pin?.binding && roleOptions(role).includes(pin.model) && pin.binding === actualBinding(pin.model))
    return pin.model
}
// These are optional transports. Preserve the first explicitly enabled
// deployment across restart and later grants. An operator can reset the
// selection by disabling all variants before enabling a new one.
export function initialVersionBindings(grants: ModelGrant[], existing?: RoleBindings): RoleBindings {
  const next = { ...existing }
  for (const role of ['voice', 'decision'] as const) {
    const current = next[role]
    const first = grants.find((g) => g.enabled && g.binding && pluginOperation(g.id, g.connection) === role)
    if (current) {
      if (!first && !grants.some((g) => g.id === current.model && g.enabled)) delete next[role]
    } else if (first?.binding) {
      next[role] = { model: first.id, binding: first.binding }
    }
  }
  // A completed wizard already pins its Sol. Older installations can have
  // an advisor selected from the profile before registering a replacement.
  for (const role of ['board', 'astra'] as const) {
    if (next[role] || (role === 'board' && setup)) continue
    const model = roleModel(role)
    const selected = grants.find((g) => g.enabled && g.id === model)
    if (model && selected?.binding) next[role] = { model, binding: selected.binding }
  }
  return next
}
// The review agenda must still identify a pinned model after it stops being
// usable. Returning an ID here confers no authority to call the endpoint.
export function roleModel(role: ModelRole): string | undefined {
  const pin = bindingOf(role)
  if (pin) return pin.model
  switch (role) {
    case 'text':
      return organizationTextModelId()
    case 'voice':
      return (
        grantsInOrder?.find((g) => g.enabled && pluginOperation(g.id, g.connection) === 'voice')?.id ??
        configured('voice')?.deployment
      )
    case 'execution':
      return setup?.completedAt ? setup.execution : undefined
    case 'board':
      return (setup?.completedAt && setup.board) || approvedAdvisor('sol')?.deployment
    case 'astra':
      return approvedAdvisor('astra')?.deployment
    case 'decision':
      return (
        grantsInOrder?.find((g) => g.enabled && pluginOperation(g.id, g.connection) === 'decision')?.id ??
        (config.decision && permitted(decisionId) ? decisionId : undefined)
      )
  }
}
export function roleCandidates(role: ModelRole) {
  const current = roleModel(role)
  // Automatic rotations must not merge the board and specialist seats.
  const occupied = role === 'board' ? roleModel('astra') : role === 'astra' ? roleModel('board') : undefined
  const options = roleOptions(role).filter(
    (id) => id !== current && id !== occupied && forNewPlan(id) && !!actualBinding(id),
  )
  // Compare like-for-like first. Prefer low latency for conversation and
  // bounded classification, and preserve a routine's reasoning tier.
  const tiers = ['fast', 'general', 'analytical', 'deep']
  const level = (id?: string) => tiers.indexOf(definitions.find((m) => m.id === id)?.reasoningProfile ?? '')
  const target =
    role === 'execution' || role === 'board' || role === 'astra' ? Math.max(0, level(current)) : 0
  const native = new Set(role === 'decision' ? decisionTargets() : [])
  const rank = (id: string) => (native.has(id) ? -1 : Math.abs(level(id) - target))
  return options.sort((a, b) => rank(a) - rank(b) || b.localeCompare(a, 'en', { numeric: true }))
}
export async function withTrialRole<T>(role: ModelRole, id: string, run: () => Promise<T>): Promise<T> {
  const binding = actualBinding(id)
  check(binding && roleCandidates(role).includes(id))
  return trialRoles.run({ ...trialRoles.getStore(), [role]: { model: id, binding } }, run)
}
// Include only active, verified grants. Pin the routes shown when the user
// starts research so a later edit cannot redirect a PDF or text sample.
export function researchServices(): ResearchServices {
  const documents = connectionDigest(serviceOperations.read.id)
  const language = connectionDigest(serviceOperations.language.id)
  return { ...(documents && { documents }), ...(language && { language }) }
}

export function setupOptions() {
  const research = companyResearchTarget()
  const models = operationalModels()
  return {
    researchServices: researchServices(),
    text: roleModel('text') ?? textId,
    voice: roleModel('voice') ?? liveId,
    activeExecution: roleModel('execution'),
    activeBoard: roleModel('board'),
    ...(research && { researchModel: { id: research.id, name: research.name, effort: 'high' as const } }),
    boardCandidates: plugins(config, grantsInOrder ?? [])
      .filter((m) => !m.service && m.kind === 'text' && !m.reason)
      .map((m) => m.id),
    ...models,
    automatic: executionEnabled() && newExecutionCandidates().length > 0,
  }
}
export function presetReady(job?: Pick<Assignment, 'executionPlan'>) {
  if (!setup) return true
  if (
    !setup.completedAt ||
    !setup.execution ||
    !setup.board ||
    !setup.bindings ||
    !organizationAccess().model
  )
    return false
  const { execution, board } = operationalModels()
  // A separately approved plan owns its own execution and quality bindings.
  // Its unused setup default must not stop it when that deployment retires.
  // The actual plan still has to pass assertExecutionPlan in authorized().
  const matches = (role: ModelRole, id: string) =>
    bindingOf(role)
      ? !!approvedRole(role)
      : !!setup?.bindings?.[id] && actualBinding(id) === setup.bindings[id]
  return (
    matches('text', roleModel('text') ?? textId) &&
    matches('board', setup.board) &&
    (!!bindingOf('board') || board.some((id) => id === setup!.board)) &&
    (!!job?.executionPlan ||
      (matches('execution', setup.execution) && execution.includes(roleModel('execution')!)))
  )
}
const fixedChoices = new WeakSet<ExecutionChoice>()
const initialReason = '管理者が定例業務の初期設定で選択'
const reviewedReason = '日次点検の試行・審議を経て更新'
export function presetModel(): ExecutionChoice | undefined {
  if (!setup?.completedAt) return
  const chosen = executionDefinitions().find((m) => m.id === roleModel('execution') && m.kind === 'text')
  if (!chosen || !presetReady())
    throw new Error('初期設定で選択したモデルと接続の利用許可を確認してください。')
  const choice: ExecutionChoice = {
    model: chosen.id,
    name: chosen.name,
    effort: 'medium',
    reason: bindingOf('execution') ? reviewedReason : initialReason,
  }
  fixedChoices.add(choice)
  return choice
}

export function advisorModels(): AdvisorModel[] {
  return advisors.filter(approvedAdvisor)
}

// Pin the consented destination for the duration of one company investigation.
// This identity stays on the server and is never part of the public dashboard.
export function companyResearchTarget() {
  const selected = approvedAdvisor('sol')
  if (!selected) return
  const id = selected.deployment
  const binding = actualBinding(id)
  if (setup) {
    if (!setup.board || !binding) return
    // A reviewed replacement supersedes the original setup after activation.
    if (setup.completedAt && bindingOf('board')) {
      if (approvedRole('board') !== id) return
    } else if (setup.board !== id || setup.bindings?.[id] !== binding) return
  }
  const profile = config.text
  const identity =
    binding ?? (profile && 'resource' in profile && !customRoute(id) ? profile.resource : undefined)
  if (identity) return { id, name: selected.name, binding: identity }
}

export function boardRoute() {
  if (organizationAccess().model !== aiTextId || !approvedAdvisor('sol')) return
  return { executionModel: aiTextId, name: advisorName('sol'), effort: 'high' as const }
}

export function advisorName(model: AdvisorModel): string {
  return approvedAdvisor(model)?.name ?? '未接続'
}

const printable = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{1,32768}$/.test(value)

function configured(kind: Kind) {
  if (!Object.hasOwn(paths, kind)) return
  const connection = config[kind]
  if (
    !connection ||
    ('resource' in connection && !permitted(connection.deployment)) ||
    ('keyEnv' in connection && !printable(process.env[connection.keyEnv]))
  )
    return
  return connection
}

export function textTarget() {
  if (bindingOf('text')) {
    const id = approvedRole('text')
    if (!id) return
    const digest = connectionDigest(id)
    if (digest) return ['individual', digest]
    const profile = config.text
    return profile && 'resource' in profile ? [profile.resource, id] : undefined
  }
  if (individualApi(textId) === 'text') return ['individual', connectionDigest(textId)!]
  const target = configured('text')
  return target && ['resource' in target ? target.resource : target.url, target.deployment]
}

// Preserve the approval chain for jobs referencing the common text role,
// and only while the current, reviewed handoff is intact. Credentials and
// prefetched-session checks always use the *actual* textTarget instead.
export function previousTextAnchor() {
  const target = textTarget()
  if (target && !target[0].includes('://')) return bindingOf('text')?.anchor ?? target
}

// A profile can name an arbitrary deployment or gateway alias. Only a known
// model identifier is suitable for a retirement lookup in the board agenda.
export function organizationTextModelId() {
  if (bindingOf('text')) return bindingOf('text')!.model
  if (
    individualApi(textId) === 'text' ||
    grantsInOrder?.some(
      (g) => g.enabled && g.connection && g.id === textId && pluginOperation(g.id, g.connection) === 'text',
    )
  )
    return textId
  const id = config.text?.deployment
  if (id && inferModelApi(id) === 'text') return id
}

export function textEndpoint() {
  if (bindingOf('text')) {
    const id = approvedRole('text')
    return id
      ? ({ id: aiTextId, name: modelName(id), protocol: 'LLM', format: 'responses' } as const)
      : undefined
  }
  if (individualApi(textId) === 'text')
    return { id: aiTextId, name: 'GPT-6 Luna', protocol: 'LLM', format: 'responses' } as const
  const text = configured('text')
  if (!text) return
  const name = config.name ?? (text.deployment === 'gpt-6-luna' ? 'GPT-6 Luna' : 'テキストモデル')
  if ('keyEnv' in text && name.includes(process.env[text.keyEnv]!)) return
  return {
    id: aiTextId,
    name,
    protocol: 'LLM',
    format: 'responses',
  } as const
}

export function voiceConfigured(): boolean {
  if (bindingOf('voice')) return !!approvedRole('voice')
  return individualApi(roleModel('voice') ?? liveId) === 'voice' || !!configured('voice')
}

export function speechConfigured(operation?: 'tts' | 'stt') {
  const enabled = (op: 'tts' | 'stt') =>
    !!customRoute(serviceOperations[op].id) ||
    (config.speech === true && permitted(serviceOperations[op].id))
  return !!organizationAccess().model && (operation ? enabled(operation) : enabled('tts') || enabled('stt'))
}

// Speech REST is an independent service on the approved account. Never reuse
// GPT-Live session credentials or send a conversation to these endpoints.
const speechPaths = { tts: pluginPaths.tts, stt: pluginPaths.stt }
export async function speechCredential(operation: keyof typeof speechPaths, signal: AbortSignal) {
  check(Object.hasOwn(speechPaths, operation))
  const id = serviceOperations[operation].id
  if (customRoute(id) && speechConfigured(operation)) return customCredential(id, signal)
  const target = config.text
  check(
    speechConfigured(operation) && target && 'resource' in target && Object.hasOwn(speechPaths, operation),
  )
  signal.throwIfAborted()
  const key = await azureCredential('speech', target, signal)
  signal.throwIfAborted()
  const headers: Record<string, string> = target.keyResourceGroup
    ? { 'Ocp-Apim-Subscription-Key': key }
    : { Authorization: 'Bearer ' + key }
  return {
    url: 'https://' + target.resource + '.cognitiveservices.azure.com' + speechPaths[operation],
    headers,
  }
}

// Connection metadata never grants permission to run a workflow.
export function executionEnabled() {
  return (
    !!organizationAccess().model &&
    !!decisionEndpoint() &&
    modelCatalog().some((m) => m.kind === 'text' && m.status === 'ready')
  )
}
export function newExecutionCandidates() {
  return modelCatalog().filter((m) => m.kind === 'text' && m.status === 'ready' && forNewPlan(m.id))
}
export function serviceBindings() {
  const result = new Map<string, string>()
  for (const m of modelCatalog()) if (m.deployment) result.set(m.id, m.deployment)
  const voice = configured('voice')
  if (voice) result.set(voice.deployment, voice.deployment)
  for (const id of ['tts', 'stt'] as const)
    if (speechConfigured(id)) result.set(serviceOperations[id].id, serviceOperations[id].id)
  const text = configured('text')
  if (text && 'resource' in text) result.set(text.deployment, text.deployment)
  for (const name of advisorModels()) {
    const target = approvedAdvisor(name)
    if (target) result.set(target.deployment, target.deployment)
  }
  for (const id of customIds()) result.set(id, customRoute(id)!.deployment)
  return result
}
export function modelCatalog(): ModelConnection[] {
  if (!config.executionModels && !config.assetModels && !config.unavailableModels && !customIds().size)
    return []
  return executionDefinitions()
    .filter((d) => !grantCheck || permitted(d.id) || !!customRoute(d.id))
    .map(({ id, kind, name, purpose }) => {
      const user = customRoute(id)
      const active = user
        ? user.deployment
        : id === decisionId
          ? config.decision?.deployment
          : (kind === 'text' ? config.executionModels : config.assetModels)?.includes(id)
            ? id
            : undefined
      return {
        id,
        kind,
        name,
        purpose,
        status: active
          ? user || availableForUse(id, active)
            ? 'ready'
            : 'unavailable'
          : config.unavailableModels?.includes(id)
            ? 'unavailable'
            : 'unconfigured',
        ...(active && { deployment: active }),
        efforts: kind === 'text' && active ? [...executionEfforts] : [],
      }
    })
}

export function allowedExecution(choice: ExecutionChoice) {
  // The administrator selected a specific model for the standard routines.
  // Running that fixed choice needs no automated routing or Decision call.
  if (choice?.reason === initialReason || choice?.reason === reviewedReason)
    return !!(
      fixedChoices.has(choice) &&
      setup?.completedAt &&
      choice.model === roleModel('execution') &&
      choice.effort === 'medium' &&
      presetReady() &&
      operationalModels().execution.includes(choice.model) &&
      modelName(choice.model) === choice.name
    )
  return (
    !!organizationAccess().model &&
    !!choice &&
    modelCatalog().some(
      (m) => m.kind === 'text' && m.status === 'ready' && m.id === choice.model && m.name === choice.name,
    ) &&
    executionEfforts.includes(choice.effort)
  )
}
export async function executionCredential(choice: ExecutionChoice, signal: AbortSignal) {
  check(allowedExecution(choice))
  if (individualApi(choice.model) === 'text') return customCredential(choice.model, signal)
  const credential = await profileCredential('text', signal, true)
  check(allowedExecution(choice))
  return { ...credential, model: choice.model }
}

// Endpoints for explicit asset operations. A text agent cannot select either protocol as a chat model.
export async function assetCredential(id: string, kind: 'image' | 'embedding', signal: AbortSignal) {
  if (customRoute(id)) {
    check(individualApi(id) === kind)
    return customCredential(id, signal)
  }
  check(
    availableForUse(id, id) &&
      permitted(id) &&
      config.assetModels?.includes(id) &&
      inferModelApi(id) === kind,
  )
  const credential = await profileCredential('text', signal, true)
  const path = kind === 'embedding' ? 'embeddings' : 'images/generations'
  return { ...credential, url: new URL(path, credential.url).href, model: id }
}

export function decisionEndpoint(id = roleModel('decision')) {
  if (!id || (id === bindingOf('decision')?.model && !approvedRole('decision'))) return
  if (decisionTargets().includes(id)) return { name: modelName(id) }
  if (organizationAccess().model) {
    const target = modelCatalog().find((m) => m.id === id && m.kind === 'text' && m.status === 'ready')
    if (target) return { name: target.name }
  }
}

export function voiceNameForDisplay() {
  const id = roleModel('voice')
  if (id && voiceConfigured()) return modelName(id)
}

export function configuredDefaults(): Defaults {
  const initial = textEndpoint() ? { secretary: aiTextId, design: aiTextId, execution: aiTextId } : {}
  return { ...initial, ...config.defaults }
}

// Only a server-configured Azure resource may use Azure CLI. The same resource determines
// both the key lookup and the fixed HTTPS origin. Never log stdout, stderr or errors from az.
async function azureCredential(
  kind: Kind | 'decision' | 'speech',
  { resource, keyResourceGroup }: Azure,
  signal?: AbortSignal,
) {
  if (process.env.VIVANT_RUNTIME === 'azure') {
    check(
      !keyResourceGroup && config.text && 'resource' in config.text && config.text.resource === resource,
    )
    return managedToken(audiences[kind], signal)
  }
  if (process.env.VIVANT_RUNTIME === 'local-container') {
    const host = config.text
    check(
      localKey &&
        host &&
        'resource' in host &&
        host.resource === resource &&
        keyResourceGroup &&
        host.keyResourceGroup === keyResourceGroup,
    )
    return localKey
  }
  check(!process.env.VIVANT_RUNTIME && !process.env.CONTAINER_APP_NAME)
  const homebrew = '/opt/homebrew/bin/az'
  const cli = process.platform === 'darwin' && fs.existsSync(homebrew) ? homebrew : 'az'
  const args = keyResourceGroup
    ? [
        'cognitiveservices',
        'account',
        'keys',
        'list',
        '--name',
        resource,
        '--resource-group',
        keyResourceGroup,
        '--query',
        'key1',
      ]
    : ['account', 'get-access-token', '--resource', audiences[kind], '--query', 'accessToken']
  const value = await new Promise<string>((done) => {
    childProcess.execFile(
      cli,
      [...args, '--output', 'tsv', '--only-show-errors'],
      { timeout: 15000, maxBuffer: 65536, encoding: 'utf8', signal },
      (error, stdout) => done(error ? '' : stdout.trim()),
    )
  }).catch(() => '')
  if (!printable(value) || (keyResourceGroup && !/^[!-~]{24,512}$/.test(value)))
    throw new Error('Foundry の認証に失敗しました。Azure CLI のログイン先と権限を確認してください。')
  return value
}

export async function aiCredential(kind: Kind, signal?: AbortSignal) {
  const pin = bindingOf(kind)
  if (pin) {
    const id = approvedRole(kind)
    if (!id) throw new Error('切替先の利用許可と承認済みの接続先を確認してください。')
    const auth =
      individualApi(id) === kind
        ? await customCredential(id, signal)
        : { ...(await profileCredential(kind, signal, true)), model: id }
    check(approvedRole(kind) === id && pin.binding === actualBinding(id))
    return auth
  }
  const id = kind === 'text' ? textId : (roleModel('voice') ?? liveId)
  if (individualApi(id) === kind) return customCredential(id, signal)
  return profileCredential(kind, signal)
}

// A profile-based advisor or asset always uses its own provisioned account,
// even when the primary chat connection has been switched to a different one.
async function profileCredential(
  kind: Kind,
  signal?: AbortSignal,
  independentlyAllowed = false,
): Promise<{
  url: string
  model: string
  headers: Record<string, string>
}> {
  const target =
    independentlyAllowed && kind === 'text' && config.text && 'resource' in config.text
      ? config.text
      : configured(kind)
  if (!target) throw new Error('利用できる AI 接続先がありません。')
  if ('url' in target) {
    const { keyHeader, keyEnv, url } = target
    const key = process.env[keyEnv]!
    return {
      url,
      model: target.deployment,
      headers: { [keyHeader]: keyHeader === 'Authorization' ? 'Bearer ' + key : key },
    }
  }
  const key = await azureCredential(kind, target, signal)
  const url = 'https://' + target.resource + '.openai.azure.com/openai/v1/' + paths[kind]
  const auth: Record<string, string> =
    target.keyResourceGroup && kind === 'text' ? { 'api-key': key } : { Authorization: 'Bearer ' + key }
  return { url, model: target.deployment, headers: auth }
}

export async function advisorCredential(model: AdvisorModel, signal?: AbortSignal) {
  const target = approvedAdvisor(model)
  if (!target) throw new Error('承認された高推論モデルを選んでください。')
  if (individualApi(target.deployment) === 'text') return customCredential(target.deployment, signal)
  return { ...(await profileCredential('text', signal, true)), model: target.deployment }
}

export async function decisionCredential(signal: AbortSignal, id = roleModel('decision')) {
  if (!id || !decisionEndpoint(id) || !decisionTargets().includes(id))
    throw new Error('Decision の接続先が未設定です。')
  if (individualApi(id) === 'decision') return customCredential(id, signal)
  const target = config.decision
  if (!target || id !== decisionId) throw new Error('Decision の接続先が未設定です。')
  check(availableForUse(id, target.deployment))
  signal.throwIfAborted()
  const key = await azureCredential('decision', target, signal)
  signal.throwIfAborted()
  const headers: Record<string, string> = target.keyResourceGroup
    ? { 'api-key': key }
    : { Authorization: 'Bearer ' + key }
  return {
    url: 'https://' + target.resource + '.services.ai.azure.com/providers/microsoft/v1/systemone',
    model: target.deployment,
    headers,
  }
}

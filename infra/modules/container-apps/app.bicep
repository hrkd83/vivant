targetScope = 'resourceGroup'

// The deployment receipt is the only input. Never accept credentials or an
// alternative endpoint from an individual employee's definition.
@export()
@sealed()
type SpecialistBinding = {
  role: '業務デザイナー' | '組織デザイナー' | '接続設計担当' | '分析担当' | 'ファクトチェッカー' | '独立レビュー担当' | 'CEO' | 'CAIO' | 'CTO' | 'CFO' | 'CRO'
  employeeId: string
  name: string
  endpoint: string
  tenantId: string
  objectId: string
  @minValue(1)
  @maxValue(9007199254740991)
  revision: int
  version: string
  imageDigest: string
}

// A commissioned or trial post uses a job-scoped role, never a headquarters
// role. Keep the kind explicit even when the names happen to coincide.
@export()
@sealed()
type WorkerBinding = {
  kind: 'worker' | 'trial'
  @minLength(1)
  @maxLength(256)
  scope: string
  @minLength(1)
  @maxLength(256)
  role: string
  employeeId: string
  name: string
  endpoint: string
  tenantId: string
  objectId: string
  @minValue(1)
  @maxValue(9007199254740991)
  revision: int
  version: string
  imageDigest: string
}

// Match the deployment IDs accepted by server/modelCatalog.ts. The CLI
// checks both parameter schemas against that catalog before deployment.
type ExecutionModel = 'gpt-6-luna' | 'gpt-6-terra' | 'gpt-6-sol' | 'gpt-6-astra' | 'gpt-6.1-luna' | 'gpt-6.1-terra' | 'gpt-6.1-sol' | 'gpt-6.1-astra' | 'gpt-6.2-sol' | 'gpt-6.2-astra' | 'gpt-6.3-astra'
type AssetModel = 'text-embedding-3-small' | 'text-embedding-3-large' | 'gpt-image-2.5-flare' | 'gpt-image-2.5-sunburst'

@sealed()
type ModelRoute = {
  resource: string
  deployment: string
}

@sealed()
type TextRoute = {
  resource: string
  deployment: string
  name: string?
}

@sealed()
type OrganizationGrants = {
  text: string
  voice: string
  sol: string?
  astra: string?
}

@sealed()
type ModelDefaults = {
  secretary: 'vivant-text'?
  design: 'vivant-text'?
  execution: 'vivant-text'?
}

@export()
@sealed()
type ModelProfile = {
  text: TextRoute?
  voice: ModelRoute?
  decision: ModelRoute?
  organization: OrganizationGrants?
  defaults: ModelDefaults?
  // Speech uses the shared text resource. Never accept a separate endpoint.
  speech: true?
  @minLength(1)
  executionModels: ExecutionModel[]?
  @minLength(1)
  assetModels: AssetModel[]?
  @minLength(1)
  unavailableModels: (ExecutionModel | AssetModel)[]?
}

@minLength(3)
@maxLength(17)
param prefix string
@minLength(13)
@maxLength(13)
param suffix string
param appResources object
@sealed()
type SingleReplicaScale = {
  minReplicas: 0 | 1
  maxReplicas: 1
}
param appScale SingleReplicaScale
@export()
type ScheduleInterval = 0 | 1 | 5 | 10 | 15 | 30
param scheduledJobMinutes ScheduleInterval = 0
@maxLength(261)
param gatewayOrigin string = ''
@secure()
param gatewayKey string = ''
param environmentId string
param defaultDomain string
param registryServer string
param appIdentityId string
param appClientId string
param appPrincipalId string
param knowledgeOrganization string
param knowledgeSyncIdentityId string
param knowledgeSyncClientId string
param projectEndpoint string
param projectPrincipalId string
@maxLength(64)
param copilotStudioBindings object[] = []
param copilotStudioClientId string = ''
param copilotStudioBlueprintId string = ''
param powerPlatformAppId string = ''
param knowledgeRetrieval object = {}
param enterpriseKnowledgeRetrieval object = {}
param modelProfile ModelProfile = {}
param hayatoBinding object = {}
@maxLength(11)
param specialistBindings SpecialistBinding[] = []
@maxLength(128)
param workerBindings WorkerBinding[] = []
param pgHost string

@description('専用ACRのvivantリポジトリにあるイメージのダイジェスト。タグは不可。')
@minLength(71)
@maxLength(71)
param imageDigest string

@minLength(36)
@maxLength(36)
param operatorObjectId string

@description('試用者が接続するIPv4アドレス1件。CIDR表記は不可。')
@minLength(7)
@maxLength(15)
param allowedIPv4 string

@minLength(36)
@maxLength(36)
param loginClientId string

@secure()
@minLength(1)
param loginClientSecret string

@description('初回は外部公開しない。Easy Authの構成確認後に同じアプリを更新する。')
param enableIngress bool = false

var name = resourceGroup().name == 'rg-${prefix}-svc'
  ? '${prefix}-${suffix}'
  : fail('試作用VIVANTのリソースグループと一致しません。')
var publicHost = '${name}.${defaultDomain}'
var port = 4317
var secretName = 'entra-client-secret'

func only(value string, alphabet string) bool => empty(filter(range(0, length(value)), i => !contains(alphabet, substring(value, i, 1))))
func digest(value string) bool => length(value) == 71 && take(value, 7) == 'sha256:' && only(skip(value, 7), '0123456789abcdef')
func uuid(value string) bool => !contains([
  length(value) == 36
  value != '00000000-0000-0000-0000-000000000000'
  length(replace(value, '-', '')) == 32
  only(replace(value, '-', ''), '0123456789abcdef')
  empty(filter([8, 13, 18, 23], i => take(skip(value, i), 1) != '-'))
], false)

var image = digest(imageDigest)
  ? '${registryServer}/vivant@${imageDigest}'
  : fail('sha256: に続く64桁の小文字16進数を指定してください。')
var ipv4Range = '${allowedIPv4}/32'
var singleHost = length(split(allowedIPv4, '.')) == 4 && parseCidr(ipv4Range).network == allowedIPv4
  ? ipv4Range
  : fail('送信元IPv4アドレスを1件指定してください。')

// Foundry's data-plane deployment is deliberately separate. Bind only after
// checking its output against this installation, not an arbitrary project URL.
var accountName = 'fd-${name}'
var projectName = 'prj-${prefix}'
// Only an explicitly approved Foundry profile can use the app UAMI.
// Gateway access is configured separately using an APIM subscription.
func fields(value object, allowed array) bool => empty(filter(items(value), entry => !contains(allowed, entry.key)))
var emptyRoute = { resource: '', deployment: '' }
var textRoute = modelProfile.?text ?? emptyRoute
var voiceRoute = modelProfile.?voice ?? emptyRoute
var decisionRoute = modelProfile.?decision ?? emptyRoute
var approval = modelProfile.?organization ?? { text: '', voice: '' }
var provider = textRoute.resource
var executionModels = modelProfile.?executionModels ?? []
var assetModels = modelProfile.?assetModels ?? []
var unavailableModels = modelProfile.?unavailableModels ?? []
var registrations = concat(executionModels, assetModels, unavailableModels)
var validProfile = !contains([
  fields(modelProfile, ['text', 'voice', 'decision', 'organization', 'defaults', 'speech', 'executionModels', 'assetModels', 'unavailableModels'])
  fields(textRoute, ['resource', 'deployment', 'name'])
  fields(voiceRoute, ['resource', 'deployment'])
  fields(decisionRoute, ['resource', 'deployment'])
  fields(approval, ['text', 'voice', 'sol', 'astra'])
  fields(modelProfile.?defaults ?? {}, ['secretary', 'design', 'execution'])
  !empty(provider) && provider != accountName
  voiceRoute.resource == provider
  !contains(modelProfile, 'speech') || (modelProfile.?speech ?? false)
  !contains(modelProfile, 'decision') || (decisionRoute.resource == provider && decisionRoute.deployment == 'decision-1-1')
  !contains(modelProfile, 'executionModels') || !empty(executionModels)
  !contains(modelProfile, 'assetModels') || !empty(assetModels)
  !contains(modelProfile, 'unavailableModels') || !empty(unavailableModels)
  !contains(unavailableModels, textRoute.deployment)
  length(union(registrations, registrations)) == length(registrations)
  approval.text == '${provider}/${textRoute.deployment}'
  approval.voice == '${provider}/${voiceRoute.deployment}'
], false)
func agentNameFor(id string) string => 'va-${replace(id, '-', '')}'
func validVersion(version string) bool => length(version) <= 16 && !empty(version) && !startsWith(version, '0') && only(version, '0123456789')
var receiptKeys = ['employeeId', 'name', 'endpoint', 'tenantId', 'objectId', 'revision', 'version', 'imageDigest']
var roles = map(specialistBindings, binding => binding.role)
var workerPosts = map(workerBindings, binding => string([binding.kind, binding.scope, binding.role]))
var bindings = concat([hayatoBinding], specialistBindings, workerBindings)
// Check both namespaces together, including Hayato, before any RBAC assignment.
var identifiers = flatten(map(bindings, binding => [string(binding.?employeeId ?? ''), string(binding.?objectId ?? '')]))
var validBindings = !contains([
  projectEndpoint == 'https://${accountName}.services.ai.azure.com/api/projects/${projectName}'
  length(hayatoBinding) == 8 && fields(hayatoBinding, receiptKeys)
  empty(filter(specialistBindings, binding => length(binding) != 9 || !fields(binding, concat(receiptKeys, ['role']))))
  // 120 KiB of UTF-8 JSON corresponds to 160 KiB in Base64.
  length(base64(string(workerBindings))) <= 163840
  empty(filter(workerBindings, binding => contains([
    length(binding) == 11
    fields(binding, concat(receiptKeys, ['kind', 'scope', 'role']))
    trim(binding.scope) == binding.scope
    trim(binding.role) == binding.role
    binding.kind == 'trial'
      ? binding.scope == 'trial' && binding.revision == 1 && take(binding.role, 6) == 'trial-' && length(binding.role) <= 10 && validVersion(skip(binding.role, 6))
      : binding.scope != 'platform' && binding.scope != 'trial'
  ], false)))
  length(union(workerPosts, workerPosts)) == length(workerPosts)
  length(union(roles, roles)) == length(roles)
  length(union(identifiers, identifiers)) == length(identifiers)
  empty(filter(bindings, binding => contains([
    uuid(string(binding.?employeeId ?? ''))
    uuid(string(binding.?objectId ?? ''))
    binding.?objectId != appPrincipalId && binding.?objectId != projectPrincipalId
    binding.?name == agentNameFor(string(binding.?employeeId ?? ''))
    binding.?endpoint == projectEndpoint
    binding.?tenantId == tenant().tenantId
    (binding.?revision ?? 0) > 0
    binding.?version == string(binding.?version ?? '') && validVersion(string(binding.?version ?? ''))
    digest(string(binding.?imageDigest ?? ''))
  ], false)))
], false)
var bound = empty(modelProfile) && empty(hayatoBinding) && empty(specialistBindings) && empty(workerBindings) ? false
  : (empty(modelProfile) ? !empty(gateway) : validProfile) && validBindings ? true
  : fail('本部の社員とEntra IDの対応、専用プロジェクト、モデル設定を確認してください。')
var approvedAgents = bound ? bindings : []

// Agent scope is an Azure RBAC path, not an ARM-managed agent deployment.
// This symbolic reference supplies the scope only. Never read/write this
// agent via the ARM API or grant access to other agents in the project.
// https://learn.microsoft.com/azure/foundry/concepts/rbac-foundry#agent-scope-role-assignments
#disable-next-line BCP081
resource employee 'Microsoft.CognitiveServices/accounts/projects/agents@2025-06-01' existing = [for binding in approvedAgents: {
  name: '${accountName}/${projectName}/${binding.name}'
}]
var consumerRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'eed3b665-ab3a-47b6-8f48-c9382fb1dad6')
resource invokeEmployee 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (_, i) in approvedAgents: {
  scope: employee[i]
  name: guid(employee[i].id, appPrincipalId, consumerRole)
  properties: {
    principalId: appPrincipalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: consumerRole
  }
}]

// The web app and one-shot scheduler must enforce exactly the same identities,
// registered model endpoints and approvals. Only Easy Auth uses the login secret.
var gatewayHost = skip(gatewayOrigin, 8)
var gateway = empty(gatewayOrigin) ? ''
  : startsWith(gatewayOrigin, 'https://') && contains(gatewayHost, '.') && only(gatewayHost, 'abcdefghijklmnopqrstuvwxyz0123456789-.') && !empty(gatewayKey)
    ? gatewayOrigin
    : fail('APIM の HTTPS オリジンと購読キーを確認してください。')
var gatewaySecret = 'gateway-subscription'
var gatewaySecrets = empty(gateway) ? [] : [
  { name: gatewaySecret, value: gatewayKey }
]
var knowledgeName = knowledgeOrganization == 'iq-${name}'
  ? knowledgeOrganization
  : fail('VIVANT の配備先と内部検索の名前が一致しません。')
var settings = [
  { name: 'VIVANT_RUNTIME', value: 'azure' }
  { name: 'PORT', value: string(port) }
  { name: 'VIVANT_PG_HOST', value: pgHost }
  { name: 'AZURE_CLIENT_ID', value: appClientId }
  { name: 'VIVANT_OPERATOR_ID', value: operatorObjectId }
  { name: 'VIVANT_HOST', value: publicHost }
  { name: 'VIVANT_TENANT_ID', value: tenant().tenantId }
  { name: 'VIVANT_AI_CONFIG', value: '' }
  { name: 'VIVANT_COPILOT_STUDIO_BINDINGS', value: !empty(copilotStudioBindings) ? string(copilotStudioBindings) : '' }
  { name: 'VIVANT_COPILOT_STUDIO_CLIENT_ID', value: copilotStudioClientId }
  { name: 'VIVANT_COPILOT_STUDIO_BLUEPRINT_ID', value: copilotStudioBlueprintId }
  { name: 'VIVANT_POWER_PLATFORM_APP_ID', value: powerPlatformAppId }
  { name: 'VIVANT_KNOWLEDGE_ENDPOINT', value: 'https://${knowledgeName}.search.windows.net' }
  { name: 'VIVANT_KNOWLEDGE_ORGANIZATION', value: knowledgeName }
  { name: 'VIVANT_KNOWLEDGE_RETRIEVAL', value: !empty(knowledgeRetrieval) ? string(knowledgeRetrieval) : '' }
  { name: 'VIVANT_ENTERPRISE_KNOWLEDGE_RETRIEVAL', value: !empty(enterpriseKnowledgeRetrieval) ? string(enterpriseKnowledgeRetrieval) : '' }
  { name: 'VIVANT_MODEL_PROFILE', value: !empty(modelProfile) && bound ? string(modelProfile) : '' }
  { name: 'VIVANT_HAYATO_BINDING', value: bound ? string(hayatoBinding) : '' }
  { name: 'VIVANT_SPECIALIST_BINDINGS', value: bound && !empty(specialistBindings) ? string(specialistBindings) : '' }
  { name: 'VIVANT_WORKER_BINDINGS', value: bound && !empty(workerBindings) ? string(workerBindings) : '' }
  { name: 'VIVANT_MODEL_GATEWAY_ORIGIN', value: gateway }
]
var runtimeEnv = concat(settings, empty(gateway) ? [] : [
  { name: 'VIVANT_APIM_KEY_MAIN', secretRef: gatewaySecret }
])

var scheduled = scheduledJobMinutes != 0
var timer = scheduled ? {
  triggerType: 'Schedule'
  scheduleTriggerConfig: {
    cronExpression: '*/${scheduledJobMinutes} * * * *'
    parallelism: 1
    replicaCompletionCount: 1
  }
} : {
  triggerType: 'Manual'
  manualTriggerConfig: {
    parallelism: 1
    replicaCompletionCount: 1
  }
}

// Keep declaring the Job when disabled. Removing it from an incremental
// deployment would leave its previous cron expression and secrets active.
resource scheduler 'Microsoft.App/jobs@2025-01-01' = {
  name: 'j-${replace(prefix, '-', '')}-${suffix}'
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${appIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      ...timer
      replicaTimeout: 86400
      replicaRetryLimit: 0
      registries: [
        {
          server: registryServer
          identity: appIdentityId
        }
      ]
      secrets: scheduled ? gatewaySecrets : []
    }
    template: {
      containers: [
        {
          name: 'scheduler'
          image: image
          resources: appResources
          command: ['node']
          args: scheduled ? ['server/main.ts', '--scheduled'] : ['--version']
          env: scheduled ? runtimeEnv : []
        }
      ]
    }
  }
  dependsOn: [app]
}

// Reuse vivant_app for TLS PostgreSQL and AcrPull. Only this job has
// the second identity needed for Search definition and document updates.
var syncSettings = filter(settings, setting => contains([
  'VIVANT_RUNTIME'
  'VIVANT_PG_HOST'
  'AZURE_CLIENT_ID'
  'VIVANT_OPERATOR_ID'
  'VIVANT_HOST'
  'VIVANT_TENANT_ID'
  'VIVANT_KNOWLEDGE_ENDPOINT'
  'VIVANT_KNOWLEDGE_ORGANIZATION'
  'VIVANT_KNOWLEDGE_RETRIEVAL'
], setting.name))

// Updating the existing job to Manual removes a previously deployed schedule.
var syncDisabled = knowledgeRetrieval.?mode == 'off'
resource knowledgeSync 'Microsoft.App/jobs@2025-01-01' = {
  name: 'k-${replace(prefix, '-', '')}-${suffix}'
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${appIdentityId}': {}
      '${knowledgeSyncIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: syncDisabled ? 'Manual' : 'Schedule'
      manualTriggerConfig: syncDisabled ? { parallelism: 1, replicaCompletionCount: 1 } : null
      scheduleTriggerConfig: syncDisabled ? null : {
        cronExpression: '*/15 * * * *'
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaTimeout: 840
      replicaRetryLimit: 0
      registries: [
        {
          server: registryServer
          identity: appIdentityId
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'knowledge-sync'
          image: image
          resources: appResources
          command: ['node']
          args: ['server/knowledgeIndexCli.ts', '--sync']
          env: concat(syncSettings, [
            { name: 'VIVANT_KNOWLEDGE_SYNC_CLIENT_ID', value: knowledgeSyncClientId }
          ])
        }
      ]
    }
  }
  dependsOn: [app]
}

resource app 'Microsoft.App/containerApps@2025-01-01' = {
  name: name
  location: resourceGroup().location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${appIdentityId}': {}
    }
  }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: enableIngress
        targetPort: port
        transport: 'auto'
        allowInsecure: false
        ipSecurityRestrictions: enableIngress ? [
          {
            name: 'operator'
            action: 'Allow'
            ipAddressRange: singleHost
          }
        ] : []
      }
      registries: [
        {
          server: registryServer
          identity: appIdentityId
        }
      ]
      secrets: [
        {
          name: secretName
          value: loginClientSecret
        }
        ...gatewaySecrets
      ]
    }
    template: {
      scale: appScale
      containers: [
        {
          name: 'vivant'
          image: image
          resources: appResources
          env: runtimeEnv
          probes: [
            {
              type: 'Startup'
              tcpSocket: { port: port }
              periodSeconds: 5
              failureThreshold: 24
            }
            {
              type: 'Readiness'
              tcpSocket: { port: port }
              periodSeconds: 5
            }
            {
              type: 'Liveness'
              tcpSocket: { port: port }
              periodSeconds: 15
            }
          ]
        }
      ]
    }
  }
  dependsOn: [invokeEmployee]
}

resource auth 'Microsoft.App/containerApps/authConfigs@2025-01-01' = {
  parent: app
  name: 'current'
  properties: {
    platform: { enabled: true }
    httpSettings: { requireHttps: true }
    globalValidation: {
      unauthenticatedClientAction: 'RedirectToLoginPage'
      redirectToProvider: 'azureActiveDirectory'
    }
    identityProviders: {
      azureActiveDirectory: {
        enabled: true
        registration: {
          clientId: loginClientId
          clientSecretSettingName: secretName
          openIdIssuer: uri(az.environment().authentication.loginEndpoint, '/${tenant().tenantId}/v2.0')
        }
        validation: {
          allowedAudiences: [loginClientId]
          defaultAuthorizationPolicy: {
            allowedPrincipals: {
              identities: [operatorObjectId]
            }
          }
        }
      }
    }
  }
}

// The external URL is needed to register the redirect before opening ingress.
output url string = 'https://${publicHost}'
output knowledgeSyncJob string = knowledgeSync.name

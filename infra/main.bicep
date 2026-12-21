targetScope = 'subscription'

import { ConfigFile, capacity } from './modules/capacity.bicep'
import { ModelProfile, ScheduleInterval, SpecialistBinding } from './modules/container-apps/app.bicep'
import { NetworkConfiguration } from './modules/network/network.bicep'

@sealed()
type DeploymentConfiguration = {
  '$schema': string?
  '$comment': string?
  schemaVersion: 1
  configFile: ConfigFile
  phase: 'foundation' | 'application' | 'access'
  scheduledJobMinutes: ScheduleInterval?
  @maxLength(261)
  gatewayOrigin: string?
  @minLength(1)
  @maxLength(12)
  productName: string
  @minLength(1)
  @maxLength(4)
  environmentName: string
  subscriptionId: string
  tenantId: string
  @minLength(1)
  location: string
  @minLength(1)
  @maxLength(64)
  installationId: string
  network: NetworkConfiguration
  @minLength(36)
  @maxLength(36)
  adminGroupObjectId: string
  @minLength(1)
  adminGroupName: string
  imageDigest: string
  operatorObjectId: string
  allowedIPv4: string
  loginClientId: string
  modelProfile: ModelProfile
  hayatoBinding: object
  @maxLength(11)
  specialistBindings: SpecialistBinding[]
}

param configuration DeploymentConfiguration
@secure()
param gatewayKey string = ''
@secure()
param loginClientSecret string = ''

var phase = configuration.phase
var gatewayOrigin = configuration.?gatewayOrigin ?? ''
var interval = configuration.?scheduledJobMinutes ?? 0
var sizing = capacity[configuration.configFile]
var targetMatches = configuration.subscriptionId =~ subscription().subscriptionId && configuration.tenantId =~ tenant().tenantId
var bindingsMatch = !contains([
  empty(configuration.modelProfile) == empty(configuration.hayatoBinding) || (!empty(gatewayOrigin) && empty(configuration.modelProfile))
  phase != 'foundation' || (empty(gatewayOrigin) && interval == 0)
  phase != 'foundation' || empty(configuration.hayatoBinding)
  empty(configuration.specialistBindings) || !empty(configuration.hayatoBinding)
], false)
var prefix = !targetMatches
  ? fail('サブスクリプションとテナントが配備設定に一致しません。')
  : !bindingsMatch
    ? fail('基盤の初期化後にモデル接続先、配備記録、定期実行の設定を確認してください。')
    : '${configuration.environmentName}-${configuration.productName}'
var suffix = uniqueString(subscription().id, prefix, configuration.location, configuration.installationId)
var stem = '${prefix}-${suffix}'

@onlyIfNotExists()
resource vivant 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: 'rg-${prefix}-svc'
  location: configuration.location
}

module network './modules/network/network.bicep' = {
  name: '${prefix}-subnets-${suffix}'
  scope: vivant
  params: {
    prefix: prefix
    suffix: suffix
    config: configuration.network
  }
}

module foundry './modules/services/foundry.bicep' = {
  name: '${prefix}-foundry-${suffix}'
  scope: vivant
  params: {
    prefix: prefix
    suffix: suffix
    vnetId: network.outputs.vnetId
    agentSubnetId: network.outputs.agentSubnetId
    endpointSubnetId: network.outputs.endpointSubnetId
  }
}

module postgres './modules/services/postgres.bicep' = {
  name: '${prefix}-postgres-${suffix}'
  scope: vivant
  params: {
    prefix: prefix
    suffix: suffix
    vnetId: network.outputs.vnetId
    dbSubnetId: network.outputs.dbSubnetId
    adminGroupObjectId: configuration.adminGroupObjectId
    adminGroupName: configuration.adminGroupName
    skuName: sizing.postgresSku
    skuTier: sizing.postgresTier
    storageSizeGB: sizing.postgresStorageSizeGB
    backupRetentionDays: sizing.postgresBackupRetentionDays
  }
}

module runtime './modules/container-apps/runtime.bicep' = {
  name: '${prefix}-host-${suffix}'
  scope: vivant
  params: {
    prefix: prefix
    suffix: suffix
    appSubnetId: network.outputs.appSubnetId
    registrySku: sizing.registrySku
    projectPrincipalId: foundry.outputs.projectPrincipalId
  }
}

module application './modules/container-apps/app.bicep' = if (phase != 'foundation') {
  name: '${prefix}-app-${suffix}'
  scope: vivant
  params: {
    prefix: prefix
    suffix: suffix
    environmentId: runtime.outputs.environmentId
    appResources: sizing.appResources
    appScale: sizing.appScale
    scheduledJobMinutes: interval
    gatewayOrigin: gatewayOrigin
    gatewayKey: gatewayKey
    defaultDomain: runtime.outputs.defaultDomain
    registryServer: runtime.outputs.registryServer
    appIdentityId: runtime.outputs.appIdentityId
    appClientId: runtime.outputs.appClientId
    appPrincipalId: runtime.outputs.appPrincipalId
    projectEndpoint: foundry.outputs.projectEndpoint
    projectPrincipalId: foundry.outputs.projectPrincipalId
    modelProfile: configuration.modelProfile
    hayatoBinding: configuration.hayatoBinding
    specialistBindings: configuration.specialistBindings
    pgHost: postgres.outputs.fqdn
    imageDigest: configuration.imageDigest
    operatorObjectId: configuration.operatorObjectId
    allowedIPv4: configuration.allowedIPv4
    loginClientId: configuration.loginClientId
    loginClientSecret: loginClientSecret
    enableIngress: phase == 'access'
  }
}

output resourceGroupName string = vivant.name
output fqdn string = postgres.outputs.fqdn
output databaseName string = postgres.outputs.databaseName
output databaseUser string = postgres.outputs.databaseUser
output appPrincipalId string = runtime.outputs.appPrincipalId
output registryServer string = runtime.outputs.registryServer
output loginRedirectUri string = 'https://${stem}.${runtime.outputs.defaultDomain}/.auth/login/aad/callback'
output projectEndpoint string = foundry.outputs.projectEndpoint
output appUrl string = phase == 'access' ? application!.outputs.url : ''

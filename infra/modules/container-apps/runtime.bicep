targetScope = 'resourceGroup'

@minLength(3)
@maxLength(17)
param prefix string
@minLength(13)
@maxLength(13)
param suffix string
param registrySku 'Basic' | 'Standard' | 'Premium'
param appSubnetId string
param projectPrincipalId string

var instance = resourceGroup().name == 'rg-${prefix}-svc'
  ? suffix
  : fail('試作用Vivantのリソースグループと一致しません。')
var name = '${prefix}-${instance}'

// Workload profiles supports subnet delegation even with only Consumption enabled.
@onlyIfNotExists()
resource apps 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: 'cae-${name}'
  location: resourceGroup().location
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: appSubnetId
      internal: false
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
    appLogsConfiguration: { destination: 'none' }
  }
}

@onlyIfNotExists()
resource appIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${name}'
  location: resourceGroup().location
}

// Both consumers need AcrPull. ABAC-enabled registries use different roles.
@onlyIfNotExists()
resource registry 'Microsoft.ContainerRegistry/registries@2025-11-01' = {
  name: 'acr${replace(prefix, '-', '')}${instance}'
  location: resourceGroup().location
  sku: { name: registrySku }
  properties: {
    adminUserEnabled: false
    anonymousPullEnabled: false
    publicNetworkAccess: 'Enabled'
    roleAssignmentMode: 'LegacyRegistryPermissions'
    policies: {
      azureADAuthenticationAsArmPolicy: { status: 'enabled' }
    }
  }
}

var acrPullRoleId = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')

resource appPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, appIdentity.id, acrPullRoleId)
  properties: {
    roleDefinitionId: acrPullRoleId
    principalId: appIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource foundryPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: registry
  name: guid(registry.id, projectPrincipalId, acrPullRoleId)
  properties: {
    roleDefinitionId: acrPullRoleId
    principalId: projectPrincipalId
    principalType: 'ServicePrincipal'
  }
}

output environmentId string = apps.id
output defaultDomain string = apps.properties.defaultDomain
output registryServer string = registry.properties.loginServer
output appIdentityId string = appIdentity.id
output appClientId string = appIdentity.properties.clientId
output appPrincipalId string = appIdentity.properties.principalId

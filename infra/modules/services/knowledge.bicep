targetScope = 'resourceGroup'

@minLength(3)
@maxLength(17)
param prefix string
@minLength(13)
@maxLength(13)
param suffix string
param vnetId string
param endpointSubnetId string
param appPrincipalId string
param searchSku 'basic' | 'standard'
@minValue(1)
@maxValue(3)
param searchReplicas int

var serviceName = resourceGroup().name == 'rg-${prefix}-svc'
  ? 'iq-${prefix}-${suffix}'
  : fail('VIVANT専用のリソースグループと一致しません。')

// A dedicated internal Foundry IQ service. No external knowledge source,
// project connection, API key or Azure OpenAI deployment is provisioned here.
resource search 'Microsoft.Search/searchServices@2025-05-01' = {
  name: serviceName
  location: resourceGroup().location
  sku: { name: searchSku }
  identity: { type: 'SystemAssigned' }
  properties: {
    publicNetworkAccess: 'Disabled'
    disableLocalAuth: true
    semanticSearch: 'standard'
    partitionCount: 1
    replicaCount: searchReplicas
  }
}

@onlyIfNotExists()
resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'pe-${serviceName}'
  location: resourceGroup().location
  properties: {
    subnet: { id: endpointSubnetId }
    privateLinkServiceConnections: [
      {
        name: 'internal-knowledge'
        properties: {
          privateLinkServiceId: search.id
          groupIds: ['searchService']
        }
      }
    ]
  }
}

@onlyIfNotExists()
resource zone 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink.search.windows.net'
  location: 'global'
}

@onlyIfNotExists()
resource link 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: zone
  name: 'vivant-${suffix}'
  location: 'global'
  properties: {
    virtualNetwork: { id: vnetId }
    registrationEnabled: false
    // A separate enterprise Search service may also have a Private Link CNAME.
    // Resolve only missing names via public DNS. Our service rejects public access.
    resolutionPolicy: 'NxDomainRedirect'
  }
}

@onlyIfNotExists()
resource zoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: endpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [
      {
        name: 'privatelink-search-windows-net'
        properties: { privateDnsZoneId: zone.id }
      }
    ]
  }
  dependsOn: [link]
}

@onlyIfNotExists()
resource syncIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${serviceName}-sync'
  location: resourceGroup().location
}

// https://learn.microsoft.com/azure/search/search-security-rbac
var reader = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '1407120a-92aa-4202-b7e9-c0e197c71c8f')
var definitions = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7ca78c08-252a-4471-8644-bb5ff32d4ba0')
var documents = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '8ebe5a00-799e-43f5-93ac-243d3dce84a7')

resource appRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: search
  name: guid(search.id, appPrincipalId, reader)
  properties: {
    roleDefinitionId: reader
    principalId: appPrincipalId
    principalType: 'ServicePrincipal'
  }
}

// The managed identity of the knowledge base must read its own backing index.
resource sourceRead 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: search
  name: guid(search.id, 'internal-source', reader)
  properties: {
    roleDefinitionId: reader
    principalId: search.identity.principalId
    principalType: 'ServicePrincipal'
  }
}

resource syncDefinitions 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: search
  name: guid(search.id, syncIdentity.id, definitions)
  properties: {
    roleDefinitionId: definitions
    principalId: syncIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource syncDocuments 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: search
  name: guid(search.id, syncIdentity.id, documents)
  properties: {
    roleDefinitionId: documents
    principalId: syncIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

output organization string = search.name
output syncIdentityId string = syncIdentity.id
output syncClientId string = syncIdentity.properties.clientId

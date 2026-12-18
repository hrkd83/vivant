targetScope = 'resourceGroup'

param environment 'dev' | 'test'
@minLength(13)
@maxLength(13)
param suffix string
param vnetId string
param agentSubnetId string
param endpointSubnetId string

var accountName = resourceGroup().name == 'rg-vivant-${environment}-${suffix}'
  ? 'fd-vivant-${environment}-${suffix}'
  : fail('Vivant専用のリソースグループと一致しません。')
var projectName = 'prj-vivant-${environment}'

@onlyIfNotExists()
resource account 'Microsoft.CognitiveServices/accounts@2025-06-01' = {
  name: accountName
  location: resourceGroup().location
  kind: 'AIServices'
  sku: {
    name: 'S0'
  }
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    allowProjectManagement: true
    customSubDomainName: accountName
    disableLocalAuth: true
    publicNetworkAccess: 'Disabled'
    // Configure injection at account creation. Basic setup uses the
    // platform-managed capability host and agent data resources.
    networkInjections: [
      {
        scenario: 'agent'
        subnetArmId: agentSubnetId
        useMicrosoftManagedNetwork: false
      }
    ]
  }
}

@onlyIfNotExists()
resource project 'Microsoft.CognitiveServices/accounts/projects@2025-06-01' = {
  parent: account
  name: projectName
  location: resourceGroup().location
  identity: {
    type: 'SystemAssigned'
  }
  properties: {}
}

@onlyIfNotExists()
resource endpoint 'Microsoft.Network/privateEndpoints@2024-05-01' = {
  name: 'pe-${accountName}'
  location: resourceGroup().location
  properties: {
    subnet: { id: endpointSubnetId }
    privateLinkServiceConnections: [
      {
        name: 'foundry'
        properties: {
          privateLinkServiceId: account.id
          groupIds: ['account']
        }
      }
    ]
  }
}

var zoneNames = [
  'privatelink.services.ai.azure.com'
  'privatelink.openai.azure.com'
  'privatelink.cognitiveservices.azure.com'
]

@onlyIfNotExists()
resource zones 'Microsoft.Network/privateDnsZones@2024-06-01' = [for zone in zoneNames: {
  name: zone
  location: 'global'
}]

@onlyIfNotExists()
resource links 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = [for (_, i) in zoneNames: {
  parent: zones[i]
  name: 'vivant-${suffix}'
  location: 'global'
  properties: {
    virtualNetwork: { id: vnetId }
    registrationEnabled: false
  }
}]

@onlyIfNotExists()
resource zoneGroup 'Microsoft.Network/privateEndpoints/privateDnsZoneGroups@2024-05-01' = {
  parent: endpoint
  name: 'default'
  properties: {
    privateDnsZoneConfigs: [for (zone, i) in zoneNames: {
      name: replace(zone, '.', '-')
      properties: { privateDnsZoneId: zones[i].id }
    }]
  }
  dependsOn: [links]
}

output projectPrincipalId string = project.identity.principalId
output projectId string = project.id
output projectEndpoint string = 'https://${accountName}.services.ai.azure.com/api/projects/${projectName}'
output accountId string = account.id

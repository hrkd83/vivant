targetScope = 'resourceGroup'

@minLength(3)
@maxLength(17)
param prefix string
@minLength(13)
@maxLength(13)
param suffix string
param skuName string
param skuTier 'Burstable' | 'GeneralPurpose' | 'MemoryOptimized'
@minValue(32)
param storageSizeGB int
@minValue(7)
@maxValue(35)
param backupRetentionDays int
param vnetId string
@description('Microsoft.DBforPostgreSQL/flexibleServers に委任した専用サブネットのリソースID')
param dbSubnetId string
@minLength(36)
@maxLength(36)
param adminGroupObjectId string
@minLength(1)
param adminGroupName string

var location = resourceGroup().location
var expected = '${prefix}-${suffix}'
var validNetwork = vnetId =~ resourceId('Microsoft.Network/virtualNetworks', 'vnet-${expected}')
var validSubnet = dbSubnetId =~ resourceId('Microsoft.Network/virtualNetworks/subnets', 'vnet-${expected}', 'snet-postgres')
var stem = resourceGroup().name == 'rg-${prefix}-svc' && validNetwork && validSubnet
  ? expected
  : fail('Vivant専用のリソースグループ、VNet、DBサブネットの組み合わせを確認してください。')

@onlyIfNotExists()
resource zone 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: '${stem}.postgres.database.azure.com'
  location: 'global'
}

@onlyIfNotExists()
resource link 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: zone
  name: 'link-pg-${stem}'
  location: 'global'
  properties: {
    registrationEnabled: false
    virtualNetwork: {
      id: vnetId
    }
  }
}

// The server identity never authenticates application traffic.
@onlyIfNotExists()
resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2025-08-01' = {
  name: 'pg-${stem}'
  location: location
  identity: {
    type: 'SystemAssigned'
  }
  sku: {
    name: skuName
    tier: skuTier
  }
  properties: {
    createMode: 'Default'
    version: '17'
    network: {
      delegatedSubnetResourceId: dbSubnetId
      privateDnsZoneArmResourceId: zone.id
      publicNetworkAccess: 'Disabled'
    }
    authConfig: {
      activeDirectoryAuth: 'Enabled'
      tenantId: tenant().tenantId
      passwordAuth: 'Disabled'
    }
    backup: {
      backupRetentionDays: backupRetentionDays
      geoRedundantBackup: 'Disabled'
    }
    highAvailability: {
      mode: 'Disabled'
    }
    storage: {
      storageSizeGB: storageSizeGB
      autoGrow: 'Disabled'
    }
  }
  dependsOn: [link]
}

@onlyIfNotExists()
resource admin 'Microsoft.DBforPostgreSQL/flexibleServers/administrators@2025-08-01' = {
  parent: server
  name: adminGroupObjectId
  properties: {
    principalType: 'Group'
    principalName: adminGroupName
    tenantId: tenant().tenantId
  }
}

@onlyIfNotExists()
resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2025-08-01' = {
  parent: server
  name: 'vivant'
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
  dependsOn: [admin]
}

output fqdn string = server.properties.fullyQualifiedDomainName
output databaseName string = database.name
output databaseUser string = 'vivant_app'
output serverId string = server.id

targetScope = 'resourceGroup'

@minLength(3)
@maxLength(17)
param prefix string
@minLength(13)
@maxLength(13)
param suffix string

@export()
@sealed()
type NetworkConfiguration = {
  @minLength(1)
  @maxLength(1)
  addressSpaces: string[]
  @sealed()
  subnetPrefixes: {
    agents: string
    containers: string
    postgres: string
    endpoints: string
  }
}

param config NetworkConfiguration

var networkPrefix = config.addressSpaces[0]
var networkName = resourceGroup().name == 'rg-${prefix}-svc'
  ? 'vnet-${prefix}-${suffix}'
  : fail('VIVANT専用のリソースグループと一致しません。')

var cidr = parseCidr(networkPrefix)
// Container Apps reserves 172.30.0.0/16 and 172.31.0.0/16.
var private10 = startsWith(cidr.network, '10.') && cidr.cidr >= 8
var private192 = startsWith(cidr.network, '192.168.') && cidr.cidr >= 16
var private172 = startsWith(cidr.network, '172.') && cidr.cidr >= 12 && int(split(cidr.network, '.')[1]) >= 16 && int(split(cidr.broadcast, '.')[1]) < 30
var isPrivate = private10 || private192 || private172
var vnetCidr = isPrivate && cidr.cidr <= 19 && networkPrefix == '${cidr.network}/${cidr.cidr}'
  ? networkPrefix
  : fail('予約範囲と重複せず、/19以上の広さがあるプライベートIPv4ネットワークを指定してください。')

var agentSubnet = 'snet-agents'
var appSubnet = 'snet-apps'
var dbSubnet = 'snet-postgres'
var endpointSubnet = 'snet-endpoints'

@onlyIfNotExists()
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: networkName
  location: resourceGroup().location
  properties: {
    addressSpace: {
      addressPrefixes: [vnetCidr]
    }
    subnets: [
      {
        name: agentSubnet
        properties: {
          addressPrefix: config.subnetPrefixes.agents
          delegations: [
            {
              name: 'foundry-agents'
              properties: { serviceName: 'Microsoft.App/environments' }
            }
          ]
        }
      }
      {
        name: appSubnet
        properties: {
          addressPrefix: config.subnetPrefixes.containers
          delegations: [
            {
              name: 'container-apps'
              properties: { serviceName: 'Microsoft.App/environments' }
            }
          ]
        }
      }
      {
        name: dbSubnet
        properties: {
          addressPrefix: config.subnetPrefixes.postgres
          delegations: [
            {
              name: 'postgres'
              properties: { serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers' }
            }
          ]
        }
      }
      {
        name: endpointSubnet
        properties: {
          addressPrefix: config.subnetPrefixes.endpoints
          privateEndpointNetworkPolicies: 'Disabled'
        }
      }
    ]
  }
}

output vnetId string = vnet.id
output appSubnetId string = resourceId('Microsoft.Network/virtualNetworks/subnets', vnet.name, appSubnet)
output dbSubnetId string = resourceId('Microsoft.Network/virtualNetworks/subnets', vnet.name, dbSubnet)
output endpointSubnetId string = resourceId('Microsoft.Network/virtualNetworks/subnets', vnet.name, endpointSubnet)
output agentSubnetId string = resourceId('Microsoft.Network/virtualNetworks/subnets', vnet.name, agentSubnet)

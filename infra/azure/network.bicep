targetScope = 'resourceGroup'

param environment 'dev' | 'test'
@minLength(13)
@maxLength(13)
param suffix string

@description('他の接続先と重複しないRFC 1918 IPv4ネットワーク。/19以上の広さが必要。例 10.80.0.0/16')
param networkPrefix string

var networkName = resourceGroup().name == 'rg-vivant-${environment}-${suffix}'
  ? 'vnet-vivant-${environment}-${suffix}'
  : fail('Vivant専用のリソースグループと一致しません。')

var cidr = parseCidr(networkPrefix)
// Container Apps reserves 172.30.0.0/16 and 172.31.0.0/16.
var private10 = startsWith(cidr.network, '10.') && cidr.cidr >= 8
var private192 = startsWith(cidr.network, '192.168.') && cidr.cidr >= 16
var private172 = startsWith(cidr.network, '172.') && cidr.cidr >= 12 && int(split(cidr.network, '.')[1]) >= 16 && int(split(cidr.broadcast, '.')[1]) < 30
var isPrivate = private10 || private192 || private172
var prefix = isPrivate && cidr.cidr <= 19 && networkPrefix == '${cidr.network}/${cidr.cidr}'
  ? networkPrefix
  : fail('予約範囲と重複せず、/19以上の広さがあるプライベートIPv4ネットワークを指定してください。')

var agentSubnet = 'snet-agents'
var appSubnet = 'snet-apps'
var dbSubnet = 'snet-postgres'
var endpointSubnet = 'snet-endpoints'

// The /20 occupies the first 16 /24 blocks. The app /23 uses blocks 16 and 17.
@onlyIfNotExists()
resource vnet 'Microsoft.Network/virtualNetworks@2024-05-01' = {
  name: networkName
  location: resourceGroup().location
  properties: {
    addressSpace: {
      addressPrefixes: [prefix]
    }
    subnets: [
      {
        name: agentSubnet
        properties: {
          addressPrefix: cidrSubnet(prefix, 20, 0)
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
          addressPrefix: cidrSubnet(prefix, 23, 8)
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
          addressPrefix: cidrSubnet(prefix, 24, 18)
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
          addressPrefix: cidrSubnet(prefix, 24, 19)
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

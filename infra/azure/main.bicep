targetScope = 'subscription'

import { ModelProfile, SpecialistBinding } from './app.bicep'

// Disposable prototype. Production topology, corporate routes, external model
// resources and Agent Service data-plane deployments are deliberately out of scope.
@description('既存のリソースと分離した試作環境の配置先。')
@minLength(1)
param location string
param environment 'dev' | 'test' = 'test'
@description('新設時に決める公開可能な識別子。各段階で同じ値を指定。')
@minLength(1)
param installationId string
@description('既存の接続先と重複しない試作用のプライベートIPv4ネットワーク。')
param networkPrefix string
@minLength(36)
@maxLength(36)
param adminGroupObjectId string
@minLength(1)
param adminGroupName string

@description('初回は基盤のみ。DBの初期設定とイメージ準備後、非公開アプリを作り、認証を検査して最後に利用者を接続。')
param phase 'foundation' | 'application' | 'access' = 'foundation'
param imageDigest string = ''
param operatorObjectId string = ''
param allowedIPv4 string = ''
param loginClientId string = ''
@description('既存の推論用Foundryの接続設定。実行用・画像と埋め込み用・利用不可のモデル一覧は任意。キーやトークンは含めない。')
param modelProfile ModelProfile = {}
@description('配備スクリプトがFoundryとEntraを照合した後に返すハヤトの登録情報。')
param hayatoBinding object = {}
@description('同じ専用プロジェクトで照合した本部の専門担当・品質管理担当・経営ボード。社員ごとに照合済みの登録情報を指定。')
@maxLength(11)
param specialistBindings SpecialistBinding[] = []
@secure()
param loginClientSecret string = ''

var suffix = uniqueString(subscription().id, environment, location, installationId)
var stem = empty(modelProfile) == empty(hayatoBinding) && (phase != 'foundation' || empty(hayatoBinding)) && (empty(specialistBindings) || !empty(hayatoBinding))
  ? 'vivant-${environment}-${suffix}'
  : fail('専門担当を含めるには、基盤の初期化後にmodelProfileとhayatoBindingを同時に設定してください。')

@onlyIfNotExists()
resource vivant 'Microsoft.Resources/resourceGroups@2025-04-01' = {
  name: 'rg-${stem}'
  location: location
}

module network './network.bicep' = {
  name: 'vivant-subnets-${suffix}'
  scope: vivant
  params: {
    environment: environment
    suffix: suffix
    networkPrefix: networkPrefix
  }
}

module foundry './foundry.bicep' = {
  name: 'vivant-foundry-${suffix}'
  scope: vivant
  params: {
    environment: environment
    suffix: suffix
    vnetId: network.outputs.vnetId
    agentSubnetId: network.outputs.agentSubnetId
    endpointSubnetId: network.outputs.endpointSubnetId
  }
}

module postgres './postgres.bicep' = {
  name: 'vivant-postgres-${suffix}'
  scope: vivant
  params: {
    environment: environment
    suffix: suffix
    vnetId: network.outputs.vnetId
    dbSubnetId: network.outputs.dbSubnetId
    adminGroupObjectId: adminGroupObjectId
    adminGroupName: adminGroupName
  }
}

module runtime './runtime.bicep' = {
  name: 'vivant-host-${suffix}'
  scope: vivant
  params: {
    environment: environment
    suffix: suffix
    appSubnetId: network.outputs.appSubnetId
    projectPrincipalId: foundry.outputs.projectPrincipalId
  }
}

module application './app.bicep' = if (phase != 'foundation') {
  name: 'vivant-app-${suffix}'
  scope: vivant
  params: {
    environment: environment
    suffix: suffix
    environmentId: runtime.outputs.environmentId
    defaultDomain: runtime.outputs.defaultDomain
    registryServer: runtime.outputs.registryServer
    appIdentityId: runtime.outputs.appIdentityId
    appClientId: runtime.outputs.appClientId
    appPrincipalId: runtime.outputs.appPrincipalId
    projectEndpoint: foundry.outputs.projectEndpoint
    projectPrincipalId: foundry.outputs.projectPrincipalId
    modelProfile: modelProfile
    hayatoBinding: hayatoBinding
    specialistBindings: specialistBindings
    pgHost: postgres.outputs.fqdn
    imageDigest: imageDigest
    operatorObjectId: operatorObjectId
    allowedIPv4: allowedIPv4
    loginClientId: loginClientId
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

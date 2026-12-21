using './main.bicep'

// 実値は選択中の環境に限定し、サインイン用シークレットはファイルに保存しません。
var environmentName = readEnvironmentVariable('AZURE_ENV_NAME')
var localSettings = loadJsonContent('../.local/${environmentName}/params.local.json')
var gatewayOrigin = union({ gatewayOrigin: '' }, localSettings).gatewayOrigin

param configuration = localSettings
param gatewayKey = localSettings.phase == 'foundation' || empty(gatewayOrigin) ? '' : readEnvironmentVariable('VIVANT_APIM_KEY_MAIN', '')
param loginClientSecret = localSettings.phase == 'foundation' ? '' : readEnvironmentVariable('VIVANT_LOGIN_CLIENT_SECRET', '')

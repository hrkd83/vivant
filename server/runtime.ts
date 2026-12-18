import { azureRuntime } from './azure.ts'

// Only Compose supplies this mode. It has neither a public database listener
// nor a local file fallback. Keep the default image strict for Container Apps.
export function runtimeConfig(env: Record<string, string | undefined> = process.env) {
  if (env.VIVANT_RUNTIME === 'local-container') {
    if (
      env.CONTAINER_APP_NAME ||
      env.CONTAINER_APP_ENV_DNS_SUFFIX ||
      env.IDENTITY_ENDPOINT ||
      env.VIVANT_DATABASE_URL ||
      env.VIVANT_DATA ||
      env.VIVANT_AI_CONFIG !== ''
    )
      throw Error('ローカルコンテナ専用の実行設定を確認してください。')
    return {
      azure: undefined,
      bind: '0.0.0.0',
      dedicatedPg: {
        host: '/var/run/postgresql',
        port: 5432,
        user: 'vivant_app',
        database: 'vivant',
        ssl: false,
        options: '-c search_path=vivant',
        max: 5,
        connectionTimeoutMillis: 5000,
        application_name: 'vivant',
      },
    }
  }
  const azure = azureRuntime(env)
  return { azure, bind: azure ? '0.0.0.0' : '127.0.0.1', dedicatedPg: azure?.database }
}

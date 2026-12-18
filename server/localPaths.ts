import { lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Paths are relative to the checkout even when started from another directory.
// Resolve only the files needed by the current command (including offline tests).
export function localPaths(
  env: NodeJS.ProcessEnv = process.env,
  root = resolve(import.meta.dirname, '..'),
) {
  const environment = env.AZURE_ENV_NAME ?? 'dev'
  if (!/^[a-z][a-z0-9]{0,3}$/.test(environment))
    throw Error('AZURE_ENV_NAME は英小文字で始まる英小文字・数字の1〜4文字で指定してください。')

  function local(...parts: string[]) {
    let path = root
    for (const part of ['.local', environment, ...parts]) {
      if (!/^[a-zA-Z0-9_.-]+$/.test(part) || part === '.' || part === '..')
        throw Error('ローカルの保存先を確認してください。')
      path = join(path, part)
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
        throw Error('.local 以下の保存先にシンボリックリンクを使用できません。')
    }
    return path
  }

  // Do not create an empty ledger or a replacement encryption key over a
  // partially migrated installation. An explicit storage override stays separate.
  function requireMigration(...parts: string[]) {
    if (lstatSync(join(root, ...parts), { throwIfNoEntry: false }))
      throw Error('旧保存先にデータがあります。docs/local-guide.md の移行手順を確認してください。')
  }

  return {
    get ledger() {
      if (env.VIVANT_DATA) return env.VIVANT_DATA
      requireMigration('.data', 'vivant')
      requireMigration('.data', 'vivant.plugin-keys')
      return local('state', 'vivant')
    },
    get legacyLedger() {
      if (env.VIVANT_LEGACY_DATA) return env.VIVANT_LEGACY_DATA
      requireMigration('examples', 'legacy-local', '.data', 'legacy')
      return local('state', 'legacy')
    },
    get aiConfig() {
      if (env.VIVANT_AI_CONFIG !== undefined) return env.VIVANT_AI_CONFIG
      requireMigration('.data', 'ai.json')
      return local('secrets', 'ai.json')
    },
    get pluginKeys() {
      if (env.VIVANT_DATA) return resolve(env.VIVANT_DATA) + '.plugin-keys'
      requireMigration('.data', 'vivant.plugin-keys')
      return local('secrets', 'plugin-keys')
    },
    evidence(...parts: string[]) {
      return local('evidence', ...parts)
    },
  }
}

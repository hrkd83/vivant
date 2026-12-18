// Local preflight only. The explicit --json mode writes non-secret settings
// to stdout for use as modelProfile. It does not fetch any credentials.
import { localPaths } from '../server/localPaths.ts'
import { readFile } from 'node:fs/promises'
import { deploymentProfile } from '../server/ai-config.ts'

const json = process.argv[2] === '--json'
if (process.argv.length !== (json ? 3 : 2)) throw Error('使用できる引数は --json です。')
const raw = await readFile(localPaths().aiConfig, 'utf8')
const profile = deploymentProfile(raw)
if (json) console.log(JSON.stringify(profile, null, 2))
else console.log('Azure用モデル構成を確認しました。認証情報の取得、通信、設定の書き込みはありません。')

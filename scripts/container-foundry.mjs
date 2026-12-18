// Run on the local Docker host, never in the image. The only credential transfer is a
// stdin pipe to a local container. Do not put the key in arguments or env.
import { localPaths } from '../server/localPaths.ts'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { readLocalFoundryKey } from '../server/ai-config.ts'
import { envelopeDigest } from '../server/localFoundry.ts'

const flags = process.argv.slice(2)
const realTest = flags.includes('--verify-real')
const hosted = flags.includes('--hosted')
if (flags.length !== Number(realTest) + Number(hosted))
  throw Error('オプションは --verify-real と --hosted のみです。')
const cwd = new URL('../', import.meta.url)
const project = realTest ? 'vivant-live-' + crypto.randomUUID() : 'vivant-local'
const profile = await readFile(localPaths().aiConfig, 'utf8')
if (Buffer.byteLength(profile) > 16384) throw Error('Foundryの設定サイズを確認してください。')

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = probe.address().port
  await new Promise((resolve) => probe.close(resolve))
  return port
}
const port = realTest ? await freePort() : Number(process.env.VIVANT_LOCAL_PORT || 4317)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('ポート番号を確認してください。')
const origin = 'http://127.0.0.1:' + port
const socket = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
  encoding: 'utf8',
}).trim()
if (!socket.startsWith('unix:///') || (process.env.DOCKER_HOST && process.env.DOCKER_HOST !== socket))
  throw Error('この操作はローカルのDocker専用です。')
const env = { ...process.env, VIVANT_LOCAL_PORT: String(port), COMPOSE_DISABLE_ENV_FILE: '1' }
delete env.DOCKER_CONTEXT
delete env.DOCKER_HOST
const docker = (args, input) =>
  execFileSync('docker', ['--host', socket, ...args], {
    cwd,
    env,
    timeout: 150000,
    input,
    stdio: ['pipe', 'pipe', input ? 'ignore' : 'inherit'],
    encoding: 'utf8',
  }).trim()
const compose = (args, input) =>
  docker(
    [
      'compose',
      '-f',
      'compose.yaml',
      ...(hosted ? ['-f', 'compose.hosted.yaml'] : []),
      '-p',
      project,
      ...args,
    ],
    input,
  )

const image = docker(['image', 'inspect', 'vivant:prototype-local', '--format', '{{.Id}}'])
const key = await readLocalFoundryKey(profile)
// Read-only deployment inventory. No user or subscription identifiers enter the app.
const { text } = JSON.parse(profile)
let inventory
try {
  inventory = JSON.parse(
    execFileSync(
      'az',
      [
        'cognitiveservices',
        'account',
        'deployment',
        'list',
        '--name',
        text.resource,
        '--resource-group',
        text.keyResourceGroup,
        '--query',
        '[].{name:name,id:properties.model.name,version:properties.model.version,sku:sku.name,state:properties.provisioningState}',
        '--output',
        'json',
        '--only-show-errors',
      ],
      { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] },
    ),
  )
  inventory = inventory
    .filter((d) => typeof d.name === 'string' && typeof d.id === 'string')
    .map((d) => ({ ...d, version: d.version ?? '', sku: d.sku ?? '', state: d.state ?? '' }))
  if (Buffer.byteLength(JSON.stringify(inventory)) > 14000) throw Error()
} catch {
  inventory = undefined
  console.warn('配備一覧を照合できません。既存の接続設定だけで起動します。')
}
const payload = Buffer.from(JSON.stringify({ profile, key, inventory }))
env.VIVANT_FOUNDRY_DIGEST = envelopeDigest(payload)
try {
  compose(['up', '-d', '--no-build', '--wait', '--wait-timeout', '100'])
  const id = compose(['ps', '-q', 'app'])
  if (!/^[0-9a-f]{64}$/.test(id) || docker(['inspect', id, '--format', '{{.Image}}']) !== image)
    throw Error('起動したイメージがビルド結果と一致しません。')
  try {
    docker(['exec', '-i', id, 'node', 'server/localFoundry.ts'], payload)
  } catch {
    throw Error('起動したコンテナに接続情報を渡せません。docker compose build app で再ビルドしてください。')
  } finally {
    payload.fill(0)
  }
  const read = async () => {
    const r = await fetch(origin + '/api/state', { redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (!r.ok) throw Error('コンテナの起動状態を確認してください。')
    return r.json()
  }
  let dashboard = await read()
  for (let n = 0; dashboard.state.modelGrants === undefined && n < 50; n++) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    dashboard = await read()
  }
  if (
    dashboard.state.modelGrants === undefined ||
    dashboard.hayato?.state === 'offline' ||
    !!dashboard.hayato?.hosted !== hosted
  )
    throw Error('初期設定と本部の起動状態を確認してください。')
  if (realTest) {
    // Only the disposable, explicitly requested voice + chat probe grants
    // itself the two connections under test. Never touch a user's grants.
    for (let n = 0; !dashboard.officialCatalog?.models.length && !dashboard.catalogIssue && n < 130; n++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      dashboard = await read()
    }
    for (const target of [text.deployment, JSON.parse(profile).voice.deployment]) {
      const model = dashboard.modelPlugins.find((m) => m.id === target)
      if (!model?.deployments.includes(target)) throw Error('検証用の配備と公式台帳を確認してください。')
      for (const operation of ['register', 'enable']) {
        const r = await fetch(origin + '/api/command', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-vivant': 'local' },
          body: JSON.stringify({
            action: 'modelPlugin',
            target,
            operation,
            deployment: target,
            requestId: crypto.randomUUID(),
            expectedSeq: dashboard.seq,
          }),
        })
        if (!r.ok) throw Error('検証用の配備を許可できませんでした。')
        dashboard = await r.json()
      }
    }
  }
  const ready =
    dashboard.voice?.configured &&
    dashboard.organization?.voice &&
    dashboard.organization.model === 'vivant-text' &&
    dashboard.defaults?.secretary === 'vivant-text'
  if (realTest && !ready) throw Error('テキスト・音声・組織知識の接続設定を確認してください。')
  console.log(
    ready
      ? 'ハヤトのテキスト・音声・記憶共有を設定しました。'
      : '接続設定を受け取りました。AIモデル画面から利用を許可できます。',
    origin + (ready ? '/#liaison' : '/#connections'),
  )
  if (realTest) {
    execFileSync(process.execPath, ['scripts/check-foundry-call.mjs', '--real', String(port)], {
      cwd,
      stdio: 'inherit',
      timeout: 160000,
    })
    if (hosted) {
      const state = await (
        await fetch(origin + '/api/state', { redirect: 'error', signal: AbortSignal.timeout(10000) })
      ).json()
      if (!state.hayato?.hosted || !(state.hayato.runs >= 3) || state.hayato.pid)
        throw Error('分離したハヤトでの実行を確認できません。')
      console.log('独立コンテナでの実行回数', state.hayato.runs)
    }
  }
} finally {
  payload.fill(0)
  if (realTest) compose(['down', '--volumes'])
}

// Read only. The snapshot intentionally omits account, subscription, SKU and quota data.
import { localPaths } from '../server/localPaths.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

if (process.argv.length !== 3 || !['--read-azure', '--from-scan'].includes(process.argv[2]))
  throw Error(
    'Azure の提供状況の確認は --read-azure、取得済み情報の再集計は --from-scan を指定してください。',
  )

const exec = promisify(execFile)
async function az(args, query) {
  const { stdout } = await exec(
    'az',
    [...args, '--query', query, '--only-show-errors', '--output', 'json'],
    {
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  return JSON.parse(stdout)
}
const directory = localPaths().evidence('foundry-scan')
async function collect() {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const available = await az(
    ['provider', 'show', '--namespace', 'Microsoft.CognitiveServices'],
    "resourceTypes[?resourceType=='accounts'].locations[]",
  )
  const queue = [...new Set(available.map((name) => name.toLowerCase().replace(/ /g, '')))]
    .filter((name) => name !== 'global' && /^[a-z0-9]+$/.test(name))
    .sort()
  const regions = [...queue]
  const failures = []
  const query =
    '[].model.{id:name,provider:format,capabilities:capabilities,status:lifecycleStatus,expiry:deprecation.inference}'
  async function scan() {
    while (queue.length) {
      const location = queue.shift()
      try {
        const items = await az(['cognitiveservices', 'model', 'list', '--location', location], query)
        await writeFile(join(directory, location + '.json'), JSON.stringify(items), { mode: 0o600 })
        console.log(location, items.length)
      } catch (error) {
        console.error(location, error.stderr?.match(/\([A-Za-z0-9]+\)/)?.[0] ?? '取得エラー')
        failures.push(location)
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, scan))
  await writeFile(
    join(directory, 'scan.json'),
    JSON.stringify({ asOf: new Date().toISOString().slice(0, 10), regions, failures }),
    { mode: 0o600 },
  )
}

function purpose(id, capabilities) {
  const has = (key) => String(capabilities?.[key]) === 'true'
  if (has('embeddings') || /embed/i.test(id)) return '埋め込み'
  if (/decision/i.test(id)) return '意思決定・分類'
  if (/rerank/i.test(id)) return '検索結果の再順位付け'
  if (/ocr|document-ai|parse/i.test(id)) return '文書解析・文字認識'
  if (/realtime-translate/i.test(id)) return '音声翻訳'
  if (/transcribe|whisper/i.test(id)) return '音声認識'
  if (/tts/i.test(id)) return '音声合成'
  if (/realtime|audio|gpt-live/i.test(id)) return '音声会話'
  if (has('imageGenerations') || /image-|flux/i.test(id)) return '画像生成'
  if (has('videoGenerations') || /sora/i.test(id)) return '動画生成'
  if (/codex|code/i.test(id)) return 'コード生成'
  if (/model-router/i.test(id)) return 'モデルの振り分け'
  if (/muse-glimmer/i.test(id)) return 'マルチモーダル'
  return 'テキスト生成'
}

// Display only operations that the service advertised. Do not infer a valid
// authorization scope, request schema or working endpoint from this list.
const protocols = {
  responses: 'Responses API',
  chatCompletion: 'Chat Completions',
  audioTranscriptions: 'Audio Transcriptions',
  audioTranslations: 'Audio Translations',
  embeddings: 'Embeddings',
  imageGenerations: 'Image Generations',
  imageEdits: 'Image Edits',
  videoGenerations: 'Video Generations',
  decision: 'Decision API',
  realtime: 'Realtime',
  realtimeTranslation: 'Realtime Translation',
  realtimeTranscription: 'Realtime Transcription',
  realtimeLive: 'Live',
  audioSpeech: 'Audio Speech',
}
if (process.argv[2] === '--read-azure') await collect()
const read = async (name) => JSON.parse(await readFile(join(directory, name + '.json'), 'utf8'))
const { asOf, regions, failures } = await read('scan')
if (failures.length || !regions.includes('eastus2'))
  throw Error('地域の取得が不完全なため、カタログを維持します。')
const models = new Map()
for (const region of regions) {
  if (!/^[a-z0-9]+$/.test(region)) throw Error('地域名が不正です。')
  for (const { id, provider, capabilities, status, expiry } of await read(region)) {
    if (status === 'Deprecated' || (expiry && Date.parse(expiry) <= Date.parse(asOf))) continue
    if (!id || !provider) throw Error('モデルの識別子または提供元がありません。')
    const item = models.get(id) ?? {
      id,
      provider,
      purpose: purpose(id, capabilities),
      regions: [],
      interfaces: [],
    }
    for (const [key, label] of Object.entries(protocols)) {
      if (String(capabilities?.[key]) === 'true' && !item.interfaces.includes(label))
        item.interfaces.push(label)
    }
    if (item.provider !== provider) throw Error('同一IDの提供元が異なります。')
    if (!item.regions.includes(region)) item.regions.push(region)
    models.set(id, item)
  }
}
if (!models.size) throw Error('公開モデルが取得できません。')
const entries = [...models.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'))
const snapshot = { asOf, region: 'eastus2', models: entries }
await writeFile(new URL('../server/foundrySnapshot.json', import.meta.url), JSON.stringify(snapshot) + '\n')
console.log(
  asOf,
  regions.length,
  'regions',
  entries.length,
  'models',
  entries.filter((m) => m.regions.includes('eastus2')).length,
  'in East US 2',
)

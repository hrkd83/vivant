import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger, Conflict } from './ledger.ts'
import { localPaths } from '../../../server/localPaths.ts'
import {
  initial,
  initialExercise,
  transition,
  requireValue,
  Invalid,
  type Company,
  type Command,
} from './workflow.ts'
import { collectNews } from './feed.ts'
import { draftEnabled, generateDraft } from './draft.ts'

const root = fileURLToPath(new URL('../dist/', import.meta.url))
const mime: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.html': 'text/html',
}
const port = Number(process.env.VIVANT_LEGACY_PORT || 4417)
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error('VIVANT_LEGACY_PORT が不正です。')
const ledgers = await openLedger<Company>({
  dir: process.env.VIVANT_LEGACY_DATABASE_URL ? '' : localPaths().legacyLedger,
  url: process.env.VIVANT_LEGACY_DATABASE_URL,
})
if (!(await ledgers.read())) await ledgers.change('init', 0, initial)

async function readCommand(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    requireValue(size <= 32000, '入力が長すぎます。')
    chunks.push(chunk)
  }
  const input = JSON.parse(Buffer.concat(chunks).toString())
  requireValue(
    input &&
      typeof input === 'object' &&
      typeof input.requestId === 'string' &&
      /^[a-z0-9-]{16,64}$/i.test(input.requestId) &&
      Number.isSafeInteger(input.expectedSeq) &&
      input.expectedSeq > 0 &&
      (!('target' in input) || (typeof input.target === 'string' && input.target.length <= 90)),
    '操作の形式が不正です。',
  )
  return input as Command & { expectedSeq: number; requestId: string }
}
const inFlight = new Set<string>()
const localActions = new Set<Command['action']>(['org', 'collect', 'edit', 'approve', 'draft'])
async function apply(cmd: Awaited<ReturnType<typeof readCommand>>, demo: boolean) {
  const { expectedSeq, requestId, action } = cmd
  // Reject exercise actions before any RSS request or worker invocation.
  requireValue(demo || localActions.has(action), '通常の台帳では実行できない操作です。')
  const db = demo ? ledgers.demo : ledgers
  const update = (extra?: Parameters<typeof transition>[2]) =>
    db.change(requestId, expectedSeq, (prev) => transition(prev!, cmd, extra))
  if (action !== 'draft' && action !== 'collect' && action !== 'morning') return update()
  // Network calls never hold the database lock. Use the same version check after the response.
  const resource = (demo ? 'demo/' : 'local/') + (action === 'morning' ? 'collect' : action)
  requireValue(!inFlight.has(resource), '同じ処理を実行しています。')
  inFlight.add(resource)
  try {
    const current = (await db.read())!
    if (current.seq !== expectedSeq) throw new Conflict('内容が更新されました。もう一度確認してください。')
    requireValue(!current.state.paused, '業務は停止中です。')
    if (action === 'morning') return await update({ items: await collectNews().catch(() => undefined) })
    if (action === 'collect') return await update({ items: await collectNews() })
    const story = current.state.articles.find((a) => a.id === cmd.target)
    requireValue(
      story && story.revision === cmd.revision && !story.approved,
      '未承認の最新版を選んでください。',
    )
    requireValue(draftEnabled(), 'Azure OpenAIの接続設定が必要です。')
    const start = await db.change('reserve:' + requestId, expectedSeq, (state) => ({
      state: state!,
      event: {
        action: 'request',
        actor: '経営責任者',
        target: story.id,
        label: story.source + '　公開情報を使った草稿生成を依頼',
      },
    }))
    requireValue(start.seq === expectedSeq + 1, 'この依頼はすでに受け付けました。')
    const draft = await generateDraft(story)
    return await db.change(requestId, start.seq, (prev) => transition(prev!, cmd, { draft }))
  } catch (error) {
    if (error instanceof Conflict || error instanceof Invalid) throw error
    throw new Invalid(
      error instanceof Error && /[ぁ-ん一-龠]/.test(error.message)
        ? error.message
        : '外部への接続に失敗しました。',
    )
  } finally {
    inFlight.delete(resource)
  }
}

const app = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
  const json = (code: number, obj: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  }
  try {
    const host = req.headers.host
    const origin = req.headers.origin
    if (
      !host ||
      !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
      (origin && origin !== 'http://' + host && origin !== 'http://127.0.0.1:5273')
    )
      return json(403, { error: 'ローカル接続専用です。' })
    const path = req.url?.split('?')[0] || '/'
    const demo = path.startsWith('/api/demo/')
    const api = demo ? '/api/demo' : '/api'
    if (path === api + '/state' && req.method === 'GET') {
      const data = demo
        ? ((await ledgers.demo.read()) ?? (await ledgers.demo.change('init', 0, initialExercise)))
        : (await ledgers.read())!
      return json(200, { ...data, demo, draftEnabled: draftEnabled() })
    }
    if (path === api + '/command' && req.method === 'POST') {
      if (
        req.headers['x-vivant'] !== 'local' ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return json(403, { error: '操作を確認できません。' })
      const data = await apply(await readCommand(req), demo)
      return json(200, { ...data, demo, draftEnabled: draftEnabled() })
    }
    if (
      req.method === 'GET' &&
      (path === '/' || path === '/index.html' || /^\/assets\/[a-zA-Z0-9_-]+\.(js|png|svg|css)$/.test(path))
    ) {
      const filename = path === '/' ? 'index.html' : path
      const file = await readFile(join(root, filename)).catch(() => null)
      if (file) {
        res.writeHead(200, { 'Content-Type': mime[extname(filename)] })
        res.end(file)
        return
      }
    }
    json(404, { error: '該当するページがありません。' })
  } catch (e) {
    if (e instanceof Conflict || e instanceof Invalid)
      return json(e instanceof Conflict ? 409 : 422, { error: e.message })
    if (e instanceof SyntaxError) return json(400, { error: 'データを読み取れません。' })
    console.error('処理エラー', e instanceof Error ? e.name : 'unknown')
    json(500, { error: '処理に失敗しました。最新の状態を確認してください。' })
  }
})
app.listen(port, '127.0.0.1', () => console.log('VIVANT   http://127.0.0.1:' + port))
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () =>
    app.close(async () => {
      await ledgers.close()
      process.exit(0)
    }),
  )

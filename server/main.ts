import { pluginVault } from './pluginSecrets.ts'
import { checkModelConnection } from './modelConnectionCheck.ts'
import { runAzureService } from './azureServiceCall.ts'
import { localPaths } from './localPaths.ts'
import { directKeys, registerKeyStore } from './pluginBindings.ts'
import { gatewayOrigin } from './modelGateway.ts'
import { createPresets } from './presets.ts'
import { publishedBlog } from './blog.ts'
import {
  installDefaults,
  discoveryDue,
  initialDiscovery,
  retrySetupRates,
  savePlugin,
  saveSetup,
} from './installation.ts'
import { costScope, recordCharges, flushCharges } from './usage.ts'
import { limits } from './limits.ts'
import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openLedger, Conflict, RuntimeBusy, type LedgerRecord } from './ledger.ts'
import { shareWebPacing } from './webTransport.ts'
import { createOperations, initialResponse } from './operations.ts'
import { boardScheduler } from './boardScheduler.ts'
import { lifecycleView, renewModel } from './modelLifecycle.ts'
import { portfolioTargets, portfolioDueAt } from './portfolioOperations.ts'
import { organizeMaterials } from './narrativeImport.ts'
import { streamCompany } from './companyImport.ts'
import { reviewCompany } from './companyResearch.ts'
import { documentReader } from './companyServices.ts'
import { extractSource } from './narrativeSources.ts'
import { runtimeConfig } from './runtime.ts'
import { hostedTarget } from './hostedHayato.ts'
import { listenLocalFoundry } from './localFoundry.ts'
import { initial, apply, check, recoverActive, Invalid } from './platform.ts'
import { createSummarizer, handleMemory, InvalidMemory, liaisonScope, recallVoice } from './memory.ts'
import { endpoints, sourceEndpoints } from './gateway.ts'
import { callKnowledge, liveKnowledge, planningKnowledge } from './knowledge.ts'
import { visibleDirectory } from './organization.ts'
import { conversations, generalId, threadIdFor, resolveThread } from './threads.ts'
import { createLiveAdvice } from './liveAdvice.ts'
import { streamVoiceTurn } from './voiceStream.ts'
import { logVoiceAdviceFailure, type VoiceAdviceTiming } from './voiceDiagnostics.ts'
import { createHandoffs } from './handoff.ts'
import {
  boardRoute,
  modelCatalog,
  modelPlugins,
  setupOptions,
  applyGrants,
  speechConfigured,
  advisorModels,
  advisorName,
  aiCredential,
  configuredDefaults,
  decisionEndpoint,
  initAIConfig,
  organizationAccess,
  voiceConfigured,
  voiceNameForDisplay,
} from './ai-config.ts'
import { createVoiceService, localOrigin } from './voice.ts'
import type { Session, Command, Dashboard } from './schema.ts'

import { createCopilotStudio, CopilotStudioError } from './copilotStudio.ts'
import { knowledgeSearchView } from './knowledgeSettings.ts'
import { knowledgeHealth } from './knowledgeHealth.ts'
import { studioRoute } from './copilotStudioRoute.ts'

const { azure, bind, dedicatedPg } = runtimeConfig()
const studio = azure && studioRoute(createCopilotStudio())
const scheduled = process.argv.includes('--scheduled')
if (scheduled && (!azure || !dedicatedPg)) throw Error('定期ジョブにはAzure専用台帳が必要です。')
initAIConfig()
applyGrants([])
const voice = createVoiceService({
  configured: voiceConfigured,
  assignmentOf: async (ref) => {
    const state = (await db.read())?.state
    return state ? resolveThread(state, ref.target)?.job?.id : undefined
  },
  credential: async () => {
    await db.directory.binding('platform', 'AIハヤト')
    return aiCredential('voice')
  },
  async prepare(ref, signal) {
    const result = await db.hayato.run(
      { scope: liaisonScope(ref), epoch: ref.epoch },
      {
        mode: 'connect',
        async recall() {
          const context = await recallVoice(db, ref)
          const facts = await callKnowledge(db, ref)
          return { context, facts }
        },
      },
      signal,
    )
    return JSON.parse(result.value)
  },
  issueAdvisor: (ref) => liveAdvice.issue(ref),
})
const capabilities = () => ({
  runtime: azure ? ('azure' as const) : ('local' as const),
  endpoints: sourceEndpoints(),
  modelCatalog: modelCatalog(),
  speech: speechConfigured(),
  defaults: configuredDefaults(),
  organization: organizationAccess(),
  advisors: advisorModels().map(advisorName),
  boardRoute: boardRoute(),
  hayato: db.hayato.status(),
  decision: decisionEndpoint(),
  voice: { ...voice.status(), name: voiceNameForDisplay() },
})
const root = fileURLToPath(new URL('../dist/', import.meta.url))
const mime: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.html': 'text/html',
}
const port = Number(process.env.PORT || 4317)
if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error('PORT が不正です。')
const db = await openLedger<Session>({
  dir: dedicatedPg || process.env.VIVANT_DATABASE_URL ? '' : localPaths().ledger,
  url: process.env.VIVANT_DATABASE_URL,
  dedicatedPg,
  hosted: hostedTarget(),
}).catch((error) => {
  // A live app (or an earlier scheduled invocation) already owns this clock.
  if (scheduled && error instanceof RuntimeBusy) process.exit(0)
  throw error
})
shareWebPacing(db.webPacing)
registerKeyStore(await pluginVault(), db.readPluginKey)
const presets = createPresets(db.presets)
const priorPermissions = await db.presets.priorPermissions()
await presets.init(true)
const discover = initialDiscovery(db)
recordCharges(db.usage.write)
await db.memory.recoverDesigns()
const summaries = createSummarizer(db.memory)
const handoffs = createHandoffs(
  db.memory,
  undefined,
  undefined,
  undefined,
  db.headquarters,
  db.hayato,
  (ref, query) => planningKnowledge(db, ref, query),
)
const liveAdvice = createLiveAdvice(db)
const operations = createOperations()
const board = boardScheduler(db, operations, apply, async (state) => {
  if (process.env.VIVANT_OFFLINE === '1') return
  const id = crypto.randomUUID()
  if (discoveryDue(state)) await operations.start(id, (signal) => discover(id, signal))
  else if (state.narrative && !state.active && !state.concurrentChat)
    await operations.start(id, (signal) => renewModel(db, id, signal))
})
const saved = await db.read()
if (!saved) await db.change('init', 0, initial)
else await recoverActive(db, saved)

// Hosted mode only loads the employee binding. Health checks never allocate a sandbox.
if (!scheduled)
  await db.hayato
    .start()
    .catch(() => console.error('AIハヤトを起動できません。実行環境と社員の登録を確認してください。'))

async function bytes(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    check(size <= limit, '入力が長すぎます。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function readBody(req: IncomingMessage, limit = 64000) {
  return JSON.parse((await bytes(req, limit)).toString())
}
async function readCommand(req: IncomingMessage) {
  const audioLimit = Math.ceil((limits.materials.fileMiB * 1024 * 1024) / 3) * 4
  const buffer = await bytes(req, limits.messageBytes + audioLimit)
  const input = JSON.parse(buffer.toString())
  const audio =
    typeof input?.audio === 'string' && ['trial', 'run'].includes(input.action) ? input.audio : ''
  check(
    audio.length <= audioLimit && buffer.length - audio.length <= limits.messageBytes,
    '入力が長すぎます。',
  )
  check(
    input &&
      typeof input === 'object' &&
      typeof input.requestId === 'string' &&
      /^[a-z0-9-]{16,64}$/i.test(input.requestId) &&
      Number.isSafeInteger(input.expectedSeq) &&
      input.expectedSeq > 0 &&
      (!('target' in input) ||
        (typeof input.target === 'string' &&
          input.target.length <=
            (input.action === 'modelPlugin' ? 160 : input.action === 'setConnectionTags' ? 166 : 90))),
    '操作の形式が不正です。',
  )
  return input as Command & { expectedSeq: number; requestId: string }
}
async function dashboard(record: LedgerRecord<Session>): Promise<Dashboard> {
  const { state } = record
  const directory = visibleDirectory(state, await db.directory.list())
  const threadActivity = await db.memory.threadActivity()
  if (state.trash?.length) {
    const visible = new Set(conversations(state).map(({ id }) => id))
    for (const id of Object.keys(threadActivity)) if (!visible.has(id)) delete threadActivity[id]
  }
  const targets = portfolioTargets(state)
  const checks = await db.modelChecks()
  return {
    ...record,
    ...(await presets.dashboard(state, portfolioDueAt(state, targets))),
    blog: publishedBlog(state),
    costs: await db.usage.summary(state),
    state: {
      ...state,
      portfolioInputs: undefined,
      scheduledWork: undefined,
      roleBindings: undefined,
      modelAttempts: undefined,
      modelReviews: undefined,
    },
    modelLifecycle: lifecycleView(state),
    portfolioTargets: targets,
    portfolioDueAt: portfolioDueAt(state, targets),
    ...capabilities(),
    modelPlugins: modelPlugins(state.modelGrants ?? []).map((p) =>
      p.status !== 'candidate' && checks.has(p.id) ? { ...p, check: checks.get(p.id) } : p,
    ),
    ...(studio?.enabled && { copilotStudioEnabled: true }),
    ...(azure && { knowledgeSearch: knowledgeSearchView(state.modelGrants) }),
    modelConnectionDefaults: { directKey: directKeys(), gateway: gatewayOrigin() },
    setupOptions: setupOptions(),
    catalogIssue: state.catalogIssue,
    directory,
    threadActivity,
    boardKnowledge: await db.boardKnowledge(),
  }
}
let checkingConnection = false
const readerDomain = process.env.VIVANT_READER_SUBDOMAIN
const readerFrame =
  readerDomain && /^(?!xn--)[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/i.test(readerDomain)
    ? ' https://' + readerDomain + '.cognitiveservices.azure.com/immersivereader/webapp/v1.0/'
    : ''
const app = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(self)')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob:" +
      (studio?.delegated ? ' https://login.microsoftonline.com' : '') +
      "; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; frame-src 'self'" +
      readerFrame,
  )
  const json = (code: number, obj: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(obj))
  }
  let adviceTiming: VoiceAdviceTiming | undefined
  try {
    const host = req.headers.host
    const origin = req.headers.origin
    if (azure && !azure.permits(req.headers, req.method))
      return json(403, { error: 'アクセスを許可されていません。' })
    if (
      !azure &&
      (!host ||
        !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (origin && !localOrigin(req.headers)))
    )
      return json(403, { error: 'ローカル接続専用です。' })
    const path = req.url?.split('?')[0] || '/'
    // Older browser tabs must never submit a command to the live ledger
    // using a retired workspace, even if the request version happens to match.
    if (req.headers['x-vivant-organization'] !== undefined)
      return json(404, { error: 'この接続先は廃止されました。作戦室を開き直してください。' })
    if (studio?.enabled && path === '/api/copilot-studio') {
      const lifetime = new AbortController()
      res.once('close', () => lifetime.abort())
      const result = await studio.handle(req.method, req.headers, () => readBody(req, 96_000), lifetime.signal)
      if (!res.destroyed) json(200, result)
      return
    }
    // MSAL's same-origin popup landing page must leave the response fragment intact.
    if (studio?.delegated && path === '/copilot-auth.html' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<!doctype html><html lang="ja"><title>VIVANT</title><body>サインインを確認中です。</body></html>')
      return
    }
    const serviceRun = path === '/api/azure-service/run'
    if (req.method === 'POST' && (path === '/api/model-connection/check' || serviceRun)) {
      if (
        !localOrigin(req.headers) ||
        req.headers['x-vivant'] !== 'local' ||
        req.headers['x-vivant-external'] !== 'confirmed' ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json'
      )
        return json(403, { ok: false, message: '接続定義の画面で送信先を確認してください。' })
      if (checkingConnection) return json(409, { ok: false, message: 'ほかの接続を処理中です。' })
      checkingConnection = true
      const lifetime = new AbortController()
      res.once('close', () => lifetime.abort())
      try {
        const input = await readBody(req, serviceRun ? 6 * 1024 * 1024 : 8192)
        const record = await db.read()
        const grants = record?.state.modelGrants ?? []
        const signal = AbortSignal.any([
          lifetime.signal,
          AbortSignal.timeout(serviceRun ? 180_000 : 90_000),
        ])
        if (serviceRun) {
          const result = await costScope({ phase: 'Azure AI サービス' }, () =>
            runAzureService(input, grants, signal),
          )
          return json(result.ok ? 200 : 422, result)
        }
        const result = await checkModelConnection(input, grants, signal)
        // Drafts and partial document probes must never attest a saved route.
        if (
          record &&
          !signal.aborted &&
          input &&
          typeof input.target === 'string' &&
          Object.keys(input).every((k) => k === 'target') &&
          grants.some((g) => g.id === input.target && (g.connection || g.deployment))
        ) {
          await db.recordModelCheck(input.target, result.ok, record.seq)
        }
        return json(result.ok ? 200 : 422, result)
      } finally {
        checkingConnection = false
      }
    }
    if (!azure && req.method === 'GET' && (path === '/experiment/' || path === '/experiment')) {
      res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(
        '<!doctype html><html lang="ja"><meta name="viewport" content="width=device-width,initial-scale=1"><title>VIVANT</title><p>このページの提供は終了しました。</p><a href="/#home">VIVANTの作戦室を開く</a></html>',
      )
    }
    if (
      req.method === 'POST' &&
      [
        '/api/narrative/extract',
        '/api/narrative/organize',
        '/api/narrative/site',
        '/api/narrative/review',
      ].includes(path)
    ) {
      if (!localOrigin(req.headers) || req.headers['x-vivant'] !== 'local')
        return json(403, { error: '企業の原則から操作してください。' })
      const format = req.headers['content-type']?.split(';')[0].trim()
      const lifetime = new AbortController()
      res.once('close', () => lifetime.abort())
      if (path.endsWith('/review')) {
        if (format !== 'application/json' || req.headers['x-vivant-external'] !== 'confirmed')
          return json(403, { error: '更新を確認するサイトを確認してください。' })
        const input = await readBody(req, 1024)
        const value = (await db.read())?.state.narrative
        if (!value?.research || input?.version !== value.version || input?.at !== value.at)
          return json(409, { error: '最新版の原則を確認してください。' })
        try {
          return json(200, await reviewCompany(value, lifetime.signal))
        } catch {
          if (!res.destroyed) return json(422, { error: '出典を確認できませんでした。' })
          return
        }
      }
      if (path.endsWith('/site')) {
        if (format !== 'application/json' || req.headers['x-vivant-external'] !== 'confirmed')
          return json(403, { error: '企業サイトと送信先を確認してください。' })
        const input = await readBody(req, 8192)
        return await costScope({ phase: '企業情報' }, () => streamCompany(input, lifetime.signal, res))
      }
      if (path.endsWith('/organize')) {
        if (format !== 'application/json' || req.headers['x-vivant-external'] !== 'confirmed')
          return json(403, { error: '整理する資料と送信先を確認してください。' })
        const input = await readBody(req, 256 * 1024)
        try {
          const summary = await costScope({ phase: '企業情報' }, () =>
            organizeMaterials(input, lifetime.signal),
          )
          if (!res.destroyed) return json(200, summary)
        } catch {
          if (!res.destroyed)
            return json(422, {
              error:
                '引用できる根拠を取得できませんでした。資料の内容・分量とモデル接続を確認してください。',
            })
        }
        return
      }
      const ocr = req.headers['x-vivant-ocr'] === 'confirmed'
      const analysis = req.headers['x-vivant-document-analysis']
      if (
        (analysis !== undefined && (ocr || (analysis !== 'preview' && analysis !== 'confirmed'))) ||
        (analysis === 'preview' && format !== 'application/octet-stream') ||
        ((ocr || analysis === 'confirmed') && req.headers['x-vivant-external'] !== 'confirmed')
      )
        return json(403, { error: '文書解析への資料送信を確認してください。' })
      try {
        const source =
          format === 'application/octet-stream'
            ? {
                name: decodeURIComponent(String(req.headers['x-vivant-filename'] ?? '')),
                bytes: await bytes(req, limits.materials.fileMiB * 1024 * 1024),
              }
            : format === 'application/json'
              ? { url: (await readBody(req, 8192)).url }
              : undefined
        check(source, '資料を確認してください。')
        const result = await costScope({ phase: '企業情報' }, () => {
          const mode =
            analysis === 'confirmed' ? { analyze: documentReader() } : ocr ? documentReader() : analysis
          return extractSource(source, lifetime.signal, mode)
        })
        if (!res.destroyed) return json(200, result)
      } catch {
        if (!res.destroyed)
          return json(422, {
            error:
              ocr || analysis === 'confirmed'
                ? '本文を取得できませんでした。文書解析の利用許可・接続と資料の形式を確認してください。'
                : `本文を取得できませんでした。${limits.materials.fileMiB} MiB以内の文字入り資料、またはログイン不要の公開HTTPSページを指定してください。`,
          })
      }
      return
    }
    if (path === '/api/state' && req.method === 'GET') {
      return json(200, await dashboard((await db.read())!))
    }
    if (path === '/api/knowledge-status' && req.method === 'GET') {
      if (!azure || req.headers['x-vivant'] !== 'local')
        return json(403, { error: 'Azure の作戦室から知識基盤を確認してください。' })
      const lifetime = new AbortController()
      res.once('close', () => lifetime.abort())
      const health = await knowledgeHealth(db.knowledgeSyncStatus, lifetime.signal)
      if (!res.destroyed) json(200, health)
      return
    }
    if (path === '/api/board' && req.method === 'GET') {
      if (req.headers['x-vivant'] !== 'local')
        return json(403, { error: '作戦室から議事録を参照してください。' })
      const before = Number(new URL(req.url!, 'http://localhost').searchParams.get('before'))
      check(
        Number.isSafeInteger(before) && before > 0 && before <= 2147483647,
        '議事録の範囲を確認してください。',
      )
      return json(200, await db.boardKnowledge(before))
    }
    if (path === '/api/hosted-plan-input' && req.method === 'GET') {
      if (azure || !localOrigin(req.headers) || req.headers['x-vivant'] !== 'local')
        return json(403, { error: 'ローカル接続専用です。' })
      const employees = (await db.directory.list()).map(({ id, status, agent, entra }) => ({
        id,
        status,
        agent,
        entra,
      }))
      return json(200, { employees })
    }
    if (path === '/api/memory' && req.method === 'POST') {
      if (
        !localOrigin(req.headers) ||
        req.headers['x-vivant'] !== 'local' ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return json(403, { error: 'ローカル接続専用です。' })
      const result = await handleMemory(
        db,
        summaries,
        await readBody(req),
        req.headers['x-vivant-external'] === 'confirmed',
        handoffs,
      )
      return json(200, result)
    }
    if (
      (path === '/api/voice/knowledge' || path === '/api/voice/advice' || path === '/api/voice/prepare') &&
      req.method === 'POST'
    ) {
      if (
        !localOrigin(req.headers) ||
        req.headers['x-vivant'] !== 'local' ||
        req.headers['x-vivant-external'] !== 'confirmed' ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return json(403, {
          error: '通話の接続先を確認してください。',
          issue: path === '/api/voice/advice' ? 'connection' : undefined,
        })
      if (path === '/api/voice/prepare') {
        const ok = await liveAdvice.prepare(req.headers['x-vivant-voice-advisor'], await readBody(req))
        return json(ok ? 200 : 403, { ok })
      }
      if (path === '/api/voice/advice') {
        adviceTiming = { startedAt: performance.now() }
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const input = await readBody(req)
        adviceTiming.turn = input?.turn
        const stream = req.headers.accept === 'application/x-ndjson'
        const tagged = stream && req.headers['x-vivant-voice-flow'] === 'turn-v1'
        const writeLine = (line: string) => {
          if (res.destroyed || res.writableEnded) return
          if (!res.headersSent)
            res.writeHead(200, {
              'Content-Type': 'application/x-ndjson; charset=utf-8',
              'Cache-Control': 'no-store',
              ...(tagged && { 'X-Vivant-Voice-Flow': 'turn-v1' }),
            })
          res.write(line + '\n')
        }
        // Keep the progress channel responsive during a long model call.
        // These empty lines never call the model or extend a Foundry session.
        const heartbeat = stream
          ? setInterval(() => {
              if (!res.writableNeedDrain) writeLine('')
            }, 20_000)
          : undefined
        try {
          if (tagged) {
            const handled = await streamVoiceTurn(
              liveAdvice,
              req.headers['x-vivant-voice-advisor'],
              input,
              controller.signal,
              adviceTiming,
              writeLine,
            )
            if (res.destroyed) return
            if (handled) return res.end()
            const issue = logVoiceAdviceFailure(adviceTiming)
            if (res.headersSent) return res.end()
            return json(403, { error: 'この通話ではハヤトに相談できません。', issue })
          }
          const result = await liveAdvice.lookup(
            req.headers['x-vivant-voice-advisor'],
            input,
            controller.signal,
            (text) => {
              if (stream) return writeLine(JSON.stringify({ progress: text }))
              if (res.destroyed || res.headersSent) return
              res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'X-Vivant-Voice-Progress': encodeURIComponent(text),
              })
              res.write(' ')
            },
          )
          if (res.destroyed) return
          const issue =
            !result && !controller.signal.aborted ? logVoiceAdviceFailure(adviceTiming) : undefined
          if (stream && (res.headersSent || result)) {
            writeLine(JSON.stringify(result ?? { error: true, issue }))
            return res.end()
          }
          if (res.headersSent) return res.end(JSON.stringify(result ?? { error: true, issue }))
          return result
            ? json(200, result)
            : json(403, { error: 'この通話ではハヤトに相談できません。', issue })
        } finally {
          clearInterval(heartbeat)
        }
      }
      const result = await liveKnowledge(db, await readBody(req))
      return result ? json(200, result) : json(403, { error: 'この通話には共有できません。' })
    }
    if (path === '/api/voice/duration' && req.method === 'POST') {
      const ok = await voice.duration(req.headers, await readBody(req))
      return json(ok ? 200 : 400, { ok })
    }
    if (path === '/api/voice' && req.method === 'POST') {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const result = await voice.connect(
        req.headers,
        req.iterator({ destroyOnReturn: false }),
        controller.signal,
      )
      if (res.destroyed) return
      if ('sdp' in result) {
        if (result.liveStatus) res.setHeader('X-Vivant-Voice-Status', 'enabled')
        if (result.measurement) res.setHeader('X-Vivant-Voice-Measurement', result.measurement)
        if (result.advisor) res.setHeader('X-Vivant-Voice-Advisor', result.advisor)
        res.writeHead(200, { 'Content-Type': 'application/sdp' })
        return res.end(result.sdp)
      }
      const { status, ...body } = result
      if (body.retryAfterSeconds) res.setHeader('Retry-After', String(body.retryAfterSeconds))
      return json(status, body)
    }
    if ((path === '/api/command/status' || path === '/api/command/cancel') && req.method === 'POST') {
      if (
        !localOrigin(req.headers) ||
        req.headers['x-vivant'] !== 'local' ||
        req.headers['content-type']?.split(';')[0].trim() !== 'application/json'
      )
        return json(403, { error: '操作を確認できません。' })
      const input = await readBody(req)
      const id = input?.requestId
      check(
        typeof id === 'string' && /^[a-z0-9-]{16,64}$/i.test(id) && Object.keys(input).length === 1,
        '処理の識別子が不正です。',
      )
      if (path.endsWith('/cancel'))
        return operations.cancel(id)
          ? json(200, { ok: true })
          : json(409, { error: '処理はすでに終了しています。' })
      if (operations.pending(id)) return json(202, { requestId: id })
      const action = await db.completion(id)
      if (!action)
        return json(409, {
          error: '処理の完了を確認できません。履歴を確認してください。再送はしていません。',
        })
      if (action === 'failed')
        return json(422, { error: '処理を中止しました。履歴を確認してください。再送はしていません。' })
      return json(200, await dashboard((await db.read())!))
    }
    if (path === '/api/command' && req.method === 'POST') {
      if (
        req.headers['x-vivant'] !== 'local' ||
        !req.headers['content-type']?.startsWith('application/json')
      )
        return json(403, { error: '操作を確認できません。' })
      const cmd = await readCommand(req)
      // Only a reviewed Hayato handoff can create an assignment. Reject old
      // browser builds that still post free-form commissions or blind intake.
      check(cmd.action !== 'commission', '新規の委託は連絡官との会話から登録してください。')
      if (cmd.action === 'chat')
        check(cmd.memoryEpoch !== undefined, '記憶の世代がありません。画面を再読み込みしてください。')
      if (cmd.action === 'intake') {
        check(
          cmd.handoffThrough !== undefined && cmd.reviewed === true,
          '連絡官の画面で引き継ぎ内容を確認してください。',
        )
      }
      if (
        [
          'setup',
          'modelPlugin',
          'refreshCatalog',
          'refreshSetupRates',
          'setConnectionTags',
          'setValueGroup',
          'schedule',
          'forget',
          'intake',
          'newThread',
          'archiveThread',
          'renameThread',
          'nameTeam',
          'nameJob',
          'humanDecision',
          'trial',
          'resolvePortfolio',
          'reviewPortfolio',
          'narrative',
          'trashJob',
          'restoreJob',
        ].includes(cmd.action) &&
        !localOrigin(req.headers)
      )
        return json(403, { error: 'ローカル接続専用です。' })
      const confirmed = req.headers['x-vivant-external'] === 'confirmed'
      const run = async (owner?: AbortSignal) => {
        if (cmd.action === 'setup') {
          const result = await saveSetup(db, cmd, cmd.requestId, cmd.expectedSeq, confirmed)
          if (cmd.operation === 'start') setImmediate(board.wake)
          return result
        }
        if (cmd.action === 'modelPlugin') {
          const result = await savePlugin(db, cmd, cmd.requestId, cmd.expectedSeq)
          await presets.bind()
          setImmediate(board.wake)
          return result
        }
        if (cmd.action === 'refreshCatalog')
          return discover(cmd.requestId, owner ?? new AbortController().signal, cmd.expectedSeq)
        if (cmd.action === 'refreshSetupRates') {
          check(confirmed, '公開単価の取得を確認してください。')
          return retrySetupRates(db, cmd.requestId, cmd.expectedSeq, owner ?? new AbortController().signal)
        }
        const data = await apply(
          db,
          cmd,
          cmd.requestId,
          cmd.expectedSeq,
          confirmed,
          (ref, linked) => handoffs.schedule(ref, true, linked),
          owner,
        )
        if (cmd.action === 'chat' && cmd.memoryEpoch !== undefined && data.events[0]?.action === 'chat')
          summaries.schedule({ model: cmd.model, target: cmd.target, epoch: cmd.memoryEpoch }, true)
        if (
          cmd.action === 'narrative' ||
          (cmd.action !== 'setConnectionTags' && data.state.assignments.some((job) => job.boardQueue))
        )
          setImmediate(board.wake)
        return data
      }
      if (
        [
          'refreshCatalog',
          'refreshSetupRates',
          'chat',
          'design',
          'nameTeam',
          'nameJob',
          'run',
          'approve',
          'trial',
          'reviewBoard',
          'reviewPortfolio',
          'resolvePortfolio',
        ].includes(cmd.action)
      ) {
        const work = operations.start(cmd.requestId, run)
        // A dropped chat before acceptance is cancelled. After 202, the
        // receipt owns the work, independent of any individual status request.
        if (cmd.action === 'chat')
          res.once('close', () => {
            if (!res.writableFinished) operations.cancel(cmd.requestId)
          })
        const first =
          req.headers.prefer === 'respond-async' ? await initialResponse(work) : { result: await work }
        if (res.destroyed) return
        if (!first) return json(202, { requestId: cmd.requestId })
        return json(200, await dashboard(first.result))
      }
      const data = await run()
      if (cmd.action === 'forget' && data.events[0]?.action === 'forget') {
        summaries.cancel(liaisonScope(cmd))
        handoffs.cancel(liaisonScope(cmd))
      }
      if (cmd.action === 'trashJob') {
        const entry = data.state.trash?.find(({ job }) => job.id === cmd.target)
        if (entry) {
          const id = threadIdFor(data.state, entry.job)
          const target = id === generalId ? undefined : id
          liveAdvice.revoke(target)
          for (const model of endpoints()) {
            if (model.protocol !== 'LLM') continue
            const scope = liaisonScope({ target, model: model.id })
            summaries.cancel(scope)
            handoffs.cancel(scope)
          }
        }
      }
      return json(200, await dashboard(data))
    }
    if (
      req.method === 'GET' &&
      (path === '/' ||
        path === '/index.html' ||
        path === '/preview.wav' ||
        /^\/assets\/[a-zA-Z0-9_-]+\.(js|png|svg|css)$/.test(path))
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
    if (res.destroyed) return
    const issue = adviceTiming ? logVoiceAdviceFailure(adviceTiming, e) : undefined
    if (res.headersSent) return res.end(JSON.stringify({ error: true, issue }))
    if (e instanceof CopilotStudioError) return json(e.status, { error: e.message })
    if (e instanceof Conflict || e instanceof Invalid || e instanceof InvalidMemory)
      return json(e instanceof Conflict ? 409 : 422, { error: e.message, issue })
    if (e instanceof SyntaxError) return json(400, { error: 'データを読み取れません。', issue })
    if (!adviceTiming) console.error('処理エラー', e instanceof Error ? e.name : 'unknown')
    json(500, { error: '処理に失敗しました。最新の状態を確認してください。', issue })
  }
})
async function startJobs() {
  // A container receives its approved model binding on the private socket.
  // Do not schedule anything until all protected designs exist.
  await installDefaults(db, priorPermissions)
  await presets.bind()
  if (scheduled) await board.check()
  else board.start()
}
const foundryChannel = process.env.VIVANT_FOUNDRY_DIGEST
  ? listenLocalFoundry(process.env.VIVANT_FOUNDRY_DIGEST, () => {
      void startJobs().catch(() => console.error('定例業務を登録できず、自動運用を停止しました。'))
    })
  : undefined
app.once('close', () => foundryChannel?.close())
// Local credentials arrive over a private socket after the HTTP app starts.
// Don't treat the gap as a changed binding and revoke an overdue job.
if (scheduled) {
  const stop = () => {
    void board.close()
    void operations.close()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    await startJobs()
  } finally {
    await board.close()
    await operations.close()
    await flushCharges()
    await db.close()
  }
  process.exit(0)
}
if (!foundryChannel) await startJobs()
app.listen(port, bind, () =>
  console.log(azure ? 'VIVANT Azure ready' : 'VIVANT   http://127.0.0.1:' + port),
)
let closing = false
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    if (closing) return
    closing = true
    // Don't wait for a long-running HTTP request before dispatching :stop.
    const draining = operations.close()
    const reviewing = board.close()
    liveAdvice.close()
    summaries.close()
    handoffs.close()
    const stopped = db.hayato.close()
    app.close(async () => {
      await Promise.all([draining, stopped, reviewing])
      await flushCharges()
      await db.close()
      process.exit(0)
    })
  })

import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aiTextId, boardRoute, textTarget } from '../../../server/ai-config.ts'
import { consultBoard } from '../../../server/boardAgent.ts'
import { complete } from '../../../server/gateway.ts'
import { maxRounds, seats } from '../../../server/boardPolicy.ts'
import { runLab, type RunLab } from './labProcess.ts'
import { labScenario, orderDigest } from './labScenario.ts'
import { LabError, type LabRun, type LabState, type LabInfer } from './labTypes.ts'

// 5 existing and at most 8 new steps with draft/review, plus the
// three complete reviews and a shared allowance for tool turns/corrections.
const limit = (4 + seats.length) * maxRounds + (5 + 8) * 2 + 11
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const interrupted = '実験が中断されました。自動で再実行はしません。'
function available() {
  return !!boardRoute() && textTarget()?.[1] === 'gpt-6-luna'
}
type Options = {
  run?: RunLab
  live?: typeof available
  infer?: (signal: AbortSignal, ...args: Parameters<LabInfer>) => ReturnType<LabInfer>
}
type Response = { code: number; body: LabState | { error: string } }
const error = (code: number, error: string): Response => ({ code, body: { error } })

// One CLI process owns each run and its receipts. No HTTP or application ledger access.
export function createLab(directory?: string, options: Options = {}) {
  const run = options.run ?? runLab
  const live = options.live ?? available
  const boardModel = () => (options.infer ? 'GPT-6.1 Sol' : (boardRoute()?.name ?? '未接続'))
  const request: NonNullable<Options['infer']> =
    options.infer ??
    ((signal, instructions, input, schema, channel) =>
      channel === 'board'
        ? consultBoard(instructions, input, signal, schema)
        : complete(aiTextId, instructions, input, { signal, schema }))
  let active: { id: string; controller: AbortController; done: Promise<void> } | undefined
  let closing = false
  let version: string = crypto.randomUUID()
  let history: LabRun[] | undefined
  const ids = new Set<string>()
  const recent = 20
  function record(item: LabRun) {
    if (directory) {
      const path = join(directory, item.startedAt.replace(/\D/g, '') + '-' + item.id + '.json')
      writeFileSync(path + '.part', JSON.stringify(item), { mode: 0o600 })
      renameSync(path + '.part', path)
    }
    ids.add(item.id)
    version = crypto.randomUUID()
  }
  function load() {
    if (history) return history
    const items: LabRun[] = []
    if (directory) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const files = readdirSync(directory)
        .filter((file) => /^\d{17}-[a-f0-9-]{36}\.json$/.test(file))
        .sort()
        .reverse()
      for (const file of files) {
        const id = file.slice(18, -5)
        ids.add(id)
        if (items.length >= recent) continue
        const item: LabRun = JSON.parse(readFileSync(join(directory, file), 'utf8'))
        if (!uuid.test(id) || item.id !== id || item.startedAt.replace(/\D/g, '') !== file.slice(0, 17))
          throw Error('Invalid lab receipt')
        if (item.status === 'running') {
          item.status = 'failed'
          item.progress = interrupted
          item.error = interrupted
          item.endedAt = new Date().toISOString()
          record(item)
        }
        items.push(item)
      }
    }
    history = items
    return items
  }
  function state(): LabState {
    const runs = load()
    return {
      scenario: labScenario,
      live: live(),
      model: 'GPT-6 Luna',
      boardModel: boardModel(),
      limit,
      version,
      runs,
    }
  }
  async function execute(item: LabRun, controller: AbortController) {
    const { signal } = controller
    let modelFailed = ''
    let failedSeat = ''
    let reachedLimit = false
    const infer: LabInfer = async (instructions, input, schema, channel = 'work') => {
      signal.throwIfAborted()
      reachedLimit = item.calls >= limit
      if (
        item.mode !== 'live' ||
        !live() ||
        boardModel() !== item.boardModel ||
        item.calls >= limit ||
        !instructions ||
        !input ||
        schema?.type !== 'object'
      )
        throw Error('Model unavailable')
      item.calls++
      if (channel === 'board') item.boardCalls = (item.boardCalls ?? 0) + 1
      record(item)
      try {
        return await request(signal, instructions, input, schema, channel)
      } catch {
        if (!modelFailed && channel === 'board') {
          try {
            const seat = JSON.parse(input).担当
            if (typeof seat === 'string' && seats.some((role) => role === seat)) failedSeat = seat
          } catch {
            /* Keep errors free of untrusted model input. */
          }
        }
        modelFailed ||= channel === 'board' ? 'Sol' : 'Luna'
        throw Error('Model failed')
      }
    }
    try {
      const result = await run(
        item.mode,
        signal,
        infer,
        (label) => {
          signal.throwIfAborted()
          item.progress = label
          version = crypto.randomUUID()
        },
        (round) => {
          signal.throwIfAborted()
          item.rounds.push(round)
          record(item)
        },
        item.boardModel!,
      )
      signal.throwIfAborted()
      item.result = result
      item.status = 'completed'
      item.progress = '実験が完了しました。'
    } catch (error) {
      const cancelled = signal.aborted
      const lastStep = failedSeat
        ? '第' + (item.rounds.length + 1) + '回 · ' + failedSeat + '（投票）'
        : item.progress
      item.status = cancelled ? 'cancelled' : 'failed'
      item.progress = cancelled
        ? '実験を中止しました。'
        : reachedLimit
          ? '呼び出し上限に達したため停止しました。'
          : modelFailed
            ? modelFailed + 'から応答を取得できませんでした。自動で再送はしません。'
            : error instanceof LabError
              ? error.message
              : '実験を完了できませんでした。'
      if (!cancelled) item.error = item.progress + '　最後の処理　' + lastStep
    } finally {
      controller.abort()
      item.endedAt = new Date().toISOString()
      active = undefined
      try {
        record(item)
      } catch {
        item.error = '実験履歴を保存できませんでした。'
        item.status = 'failed'
        version = crypto.randomUUID()
      }
    }
  }
  async function submit(action: 'run' | 'cancel', body: unknown, confirmed: boolean): Promise<Response> {
    if (closing) return error(503, '終了処理中です。')
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return error(400, '実験の指定が不正です。')
    const fields = body as Record<string, unknown>
    if (action === 'cancel') {
      if (Object.keys(body).length !== 1 || typeof fields.id !== 'string' || !uuid.test(fields.id))
        return error(400, '実験IDが不正です。')
      if (!active || active.id !== fields.id) return error(409, 'この実験は実行中ではありません。')
      active.controller.abort()
      await active.done
      return { code: 200, body: state() }
    }
    const { requestId: id, mode } = fields
    if (
      Object.keys(fields).length !== 3 ||
      typeof id !== 'string' ||
      !uuid.test(id) ||
      typeof fields.version !== 'string' ||
      mode !== 'live'
    )
      return error(400, '実験の指定が不正です。')
    if (mode === 'live' && !confirmed) return error(403, '実モデルの利用を確認してください。')
    const items = load()
    if (ids.has(id)) {
      if (!items.some((r) => r.id === id && r.mode === mode)) return error(409, '使用済みの実験IDです。')
      return { code: 200, body: state() }
    }
    if (active || fields.version !== version)
      return error(409, '実験状況が変わりました。最新の履歴を確認してください。')
    if (mode === 'live' && !live()) return error(422, '承認済みのLunaとSolの両方の接続が必要です。')
    const item: LabRun = {
      id,
      mode,
      engine: 'autonomous',
      staffing: 'redeploy',
      boardModel: boardModel(),
      boardCalls: 0,
      origin: 'cli',
      source: { scenario: labScenario, digest: orderDigest(labScenario) },
      startedAt: new Date().toISOString(),
      status: 'running',
      calls: 0,
      rounds: [],
      progress: '独立した実験用台帳を準備しています。',
    }
    record(item)
    items.unshift(item)
    items.length = Math.min(items.length, recent)
    const controller = new AbortController()
    active = { id, controller, done: Promise.resolve().then(() => execute(item, controller)) }
    return { code: 202, body: state() }
  }
  return {
    state,
    submit,
    async close() {
      closing = true
      active?.controller.abort()
      await active?.done
    },
  }
}

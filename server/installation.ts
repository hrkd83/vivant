import {
  setSetup,
  setRoleBindings,
  initialVersionBindings,
  setupOptions,
  organizationAccess,
  boardRoute,
  applyGrants,
  changeGrants,
  legacyGrants,
  withProposedGrants,
  withSetupConversation,
} from './ai-config.ts'
import { connectionDigest, pluginOperation, protectKey } from './pluginBindings.ts'
import { designDigest, reviewInterval } from './boardPolicy.ts'
import { currentCatalog, currentRates, publishCatalog } from './modelRegistry.ts'
import { fetchAzureServices } from './azureServiceCatalog.ts'
import { serviceOperations } from './azureServices.ts'
import { preparePreset, presetSources } from './presetWork.ts'
import { publishFeed } from './presets.ts'
import { ensurePresetAssignments, presetSeats } from './presetAssignments.ts'
import { restoreFollowUps } from './improvementFollowUp.ts'
import { standardDesign } from './presetDesign.ts'
import type { Assignment, Command, Session } from './schema.ts'
import type { openLedger } from './ledger.ts'
import { check } from './platform.ts'

type DB = Awaited<ReturnType<typeof openLedger<Session>>>
type ModelCommand = Extract<Command, { action: 'modelPlugin' }>
const managed = (state: Session) =>
  state.assignments.filter((j) => j.approved && j.presetApproval && !j.board)
const legacy = (s: Session) => s.assignments.some((j) => j.presetId) && currentCatalog().models.length > 0

export async function installDefaults(db: DB, prior?: Set<string>) {
  const current = (await db.read())!
  const state = current.state
  const first = state.modelGrants === undefined
  // Start the wizard only for a fresh installation. An upgrade must never
  // interrupt a running organization or invalidate its individual decisions.
  if (first && !state.assignments.length && !state.narrative) state.setup = {}
  setSetup(state.setup)
  setRoleBindings(state.roleBindings)
  // Only installations predating the permission editor inherit previously
  // configured connections. Never re-enable a disabled model at restart.
  if (first && legacy(state)) {
    const permissions = prior ?? (await db.presets.priorPermissions())
    state.modelGrants = legacyGrants().filter((entry) => permissions.has(entry.id))
  }
  state.modelGrants ??= []
  applyGrants(state.modelGrants)
  const roles = initialVersionBindings(state.modelGrants, state.roleBindings)
  const pinned = JSON.stringify(roles) !== JSON.stringify(state.roleBindings ?? {})
  if (pinned) {
    state.roleBindings = roles
    setRoleBindings(roles)
  }
  const installed = ensurePresetAssignments(state, await presetSeats(db.headquarters))
  const restored = await restoreFollowUps(state, db)
  if (!installed && !first && !pinned && !restored.length) return current
  return db.change('install-presets:' + crypto.randomUUID(), current.seq, () => ({
    state,
    ...((installed || first || pinned) && { teamChanges: managed(state) }),
    event: {
      action: 'presets',
      target: 'platform',
      actor: 'VIVANT',
      label: restored.length
        ? '継続承認を議事録で照合し、定例業務' +
          restored.length +
          '件を現行版で継続。改善案は新しい実績で再点検します。'
        : '標準承認済みの定例業務と専用スレッドを設定。既存の運用判断は維持しました。',
    },
  }))
}

export async function savePlugin(db: DB, cmd: ModelCommand, requestId: string, seq: number) {
  const seats = await presetSeats(db.headquarters)
  const record = await db.change(requestId, seq, (prev) => {
    check(
      prev?.modelGrants && !prev.active && !prev.concurrentChat,
      '処理中です。終了後に接続を変更してください。',
    )
    const next = changeGrants(prev.modelGrants, cmd)
    check(next, '対象のモデル、配備名と現在の利用許可を確認してください。')
    const grant = next.find((g) => g.id === cmd.target)
    let cipher: string | undefined
    if (cmd.apiKey !== undefined) {
      cipher = grant && protectKey(grant, cmd.apiKey)
      check(cipher, 'APIキーの形式と安全な保存先を確認してください。')
    }
    const state = { ...prev, modelGrants: next }
    if (
      state.setup &&
      !state.setup.completedAt &&
      state.setup.bindings?.[cmd.target] &&
      cmd.operation === 'disable'
    ) {
      // Keep the explicitly selected destination pinned even when access
      // is revoked. A different account requires an explicit reselection.
      state.setup = state.setup.conversation ? { conversation: state.setup.conversation } : {}
    }
    const changed = withProposedGrants(next, () => {
      const roles = initialVersionBindings(next, state.roleBindings)
      if (Object.keys(roles).length || state.roleBindings) state.roleBindings = roles
      return ensurePresetAssignments(state, seats)
    })
    const labels = {
      register: '接続定義を登録（無効）',
      update: '接続定義を変更（無効）',
      enable: 'モデルの利用を許可',
      disable: 'モデルの利用を停止',
      remove: '接続定義の登録を解除',
    }
    const subject =
      cmd.target === serviceOperations.read.id
        ? 'Azure Document Intelligence（Read・Layout・Invoice）'
        : cmd.target
    return {
      state,
      ...(changed && { teamChanges: managed(state) }),
      ...(['register', 'update', 'remove'].includes(cmd.operation) && {
        pluginKey: { id: cmd.target, cipher },
      }),
      event: {
        action: 'modelPlugin',
        target: cmd.target,
        actor: 'あなた',
        label: subject + ' の' + labels[cmd.operation],
      },
    }
  })
  setSetup(record.state.setup)
  setRoleBindings(record.state.roleBindings)
  applyGrants(record.state.modelGrants!)
  return record
}

type SetupCommand = Extract<Command, { action: 'setup' }>
export async function saveSetup(
  db: DB,
  cmd: SetupCommand,
  requestId: string,
  seq: number,
  confirmed: boolean,
) {
  const seats = cmd.operation === 'conversation' ? await presetSeats(db.headquarters) : []
  const record = await db.change(requestId, seq, (prev) => {
    check(prev?.setup && !prev.setup.completedAt && prev.modelGrants, '初期設定はすでに完了しています。')
    check(!prev.active && !prev.concurrentChat, '処理が終了してから設定してください。')
    if (cmd.operation === 'conversation') {
      check(!prev.roleBindings?.text, '承認済みの会話用モデルは初期設定で変更できません。')
      const grant = prev.modelGrants.find((g) => g.id === cmd.text)
      check(
        grant?.enabled &&
          grant.connection &&
          grant.binding &&
          pluginOperation(grant.id, grant.connection) === 'text' &&
          connectionDigest(grant.id) === grant.binding,
        '有効な個別接続のテキストモデルを選んでください。',
      )
      const conversation = { model: grant.id, binding: grant.binding }
      const keep = setupOptions().text === grant.id && prev.setup.bindings?.[grant.id] === grant.binding
      const state: Session = { ...prev, setup: { ...(keep && prev.setup), conversation } }
      const changed = withSetupConversation(conversation, () => {
        check(organizationAccess().model, '会話用の接続と利用許可を確認してください。')
        return ensurePresetAssignments(state, seats)
      })
      return {
        state,
        ...(changed && { teamChanges: managed(state) }),
        event: {
          action: 'setup',
          target: 'platform',
          actor: 'あなた',
          label: '初期設定の会話用モデルを選択　' + grant.id,
        },
      }
    }
    check(cmd.operation === 'select' || cmd.operation === 'start', '初期設定の操作を確認してください。')
    const start = cmd.operation === 'start'
    const options = setupOptions()
    const { execution, board } = start ? prev.setup : cmd
    check(
      execution && options.execution.includes(execution),
      '定例業務に使用するテキストモデルを有効にしてください。',
    )
    check(
      board && options.board.some((id) => id === board),
      '経営ボードに使用するテキストモデルを有効にしてください。',
    )
    check(organizationAccess().model, 'ハヤトの会話用モデルを有効にしてください。')
    const bindings: Record<string, string> = {}
    for (const id of [options.text, execution, board]) {
      const grant = prev.modelGrants.find((g) => g.id === id && g.enabled)
      check(grant?.binding, '初期設定に使用する配備を確認してください。')
      check(
        !start || prev.setup.bindings?.[id] === grant.binding,
        '接続先が変わりました。利用モデルを選び直してください。',
      )
      bindings[id] = grant.binding
    }
    const state: Session = { ...prev, setup: { ...prev.setup, execution, board, bindings } }
    if (start) {
      check(confirmed, '運用開始とモデル利用を確認してください。')
      check(state.narrative && currentCatalog().models.length, '企業の原則とモデル台帳を確認してください。')
      const now = Date.now()
      state.setup!.completedAt = new Date(now).toISOString()
      // Only untouched, signed product routines can leave setup. Queues,
      // individual decisions and operational history never get overwritten.
      for (const j of managed(state)) {
        check(
          standardDesign(j) &&
            !j.results.length &&
            !j.boardHistory?.length &&
            !j.presetAttemptAt &&
            !j.boardQueue &&
            !j.candidate &&
            !j.lastReview,
          '定例業務の設計と審議状況を確認してください。',
        )
        j.presetApproval!.charter = state.narrative.version
        j.presetApproval!.fingerprint = designDigest(j)
        j.nextReviewAt = new Date(now + reviewInterval).toISOString()
      }
    }
    return {
      state,
      event: {
        action: 'setup',
        target: 'platform',
        actor: 'あなた',
        label:
          (start ? '初期設定を完了し、自動運用を開始' : '初期設定の利用モデルを保存') +
          '　定例業務 ' +
          execution +
          ' ／ 経営ボード ' +
          board +
          '（high）',
      },
    }
  })
  setSetup(record.state.setup)
  return record
}

// During setup, keep public candidates current without requiring an LLM.
// Once the first normal run is attempted, only the reviewed workflow can
// update the catalog, even if its model permissions are later revoked.
export function discoveryDue(state: Session, manual = false) {
  const job = state.assignments.find((j) => j.presetId === 'catalog')
  if (
    !job?.approved ||
    !job.presetApproval ||
    job.board ||
    job.boardHistory?.length ||
    job.presetAttemptAt ||
    job.results.length ||
    job.lastReview ||
    job.boardQueue ||
    job.candidate ||
    !standardDesign(job) ||
    state.active ||
    state.concurrentChat
  )
    return false
  if (
    currentCatalog().models.length &&
    (!job.presetBootstrapAt ||
      (state.narrative && boardRoute() && (!state.setup || state.setup.completedAt)))
  )
    return false
  if (manual && state.catalogIssue && !job.presetBootstrapAt) return true
  const last = state.catalogAttemptAt ?? job.presetBootstrapAt
  return !last || Date.now() - Date.parse(last) >= reviewInterval
}

// Only the untouched product routine may supply a setup estimate. It has
// no execution model or board decision yet, and this read must not create one.
function setupPriceJob(state: Session) {
  if (
    !state.setup ||
    state.setup.completedAt ||
    state.active ||
    state.concurrentChat ||
    state.setupRates?.data.length ||
    currentRates().length
  )
    return
  const job = state.assignments.find((j) => j.presetId === 'prices')
  if (
    job?.approved &&
    job.presetApproval?.version === 1 &&
    !job.board &&
    !job.boardHistory?.length &&
    !job.boardQueue &&
    !job.candidate &&
    !job.lastReview &&
    !job.presetAttemptAt &&
    !job.results.length &&
    standardDesign(job) &&
    job.presetApproval.fingerprint === designDigest(job)
  )
    return job
}

async function readSetupRates(
  state: Session,
  job: Assignment,
  signal: AbortSignal,
  source?: Parameters<typeof preparePreset>[3],
): Promise<Session['setupRates']> {
  signal.throwIfAborted()
  const packet = await preparePreset(state, job, signal, source).catch(() => undefined)
  signal.throwIfAborted()
  const feed = packet?.publication?.feed
  if (feed?.id === 'prices') return { asOf: feed.asOf, data: feed.data }
}

function saveSetupRates(state: Session, rates: Session['setupRates']) {
  if (rates) {
    state.setupRates = rates
    delete state.setupRatesIssue
  } else state.setupRatesIssue = 'Azure の公開単価を取得・検証できませんでした。'
}

export async function retrySetupRates(
  db: DB,
  id: string,
  seq: number,
  signal: AbortSignal,
  source?: Parameters<typeof preparePreset>[3],
) {
  const current = (await db.read())!
  const job = setupPriceJob(current.state)
  check(
    current.seq === seq && currentCatalog().models.length && job,
    '初期設定の単価取得の対象ではありません。最新の状態を確認してください。',
  )
  const rates = await readSetupRates(current.state, job, signal, source)
  return db.change(id, seq, (prev) => {
    signal.throwIfAborted()
    const state = prev!
    check(setupPriceJob(state)?.id === job.id, '単価の取得状態が変わりました。')
    saveSetupRates(state, rates)
    return {
      state,
      event: {
        action: 'refreshSetupRates',
        target: job.id,
        actor: 'VIVANT',
        label: rates ? '初期設定の費用概算用に公開単価を取得しました。' : state.setupRatesIssue!,
      },
    }
  })
}

// The very first collection has no authorized LLM. Execute only the standard
// preset's public read and parser checks. Its output is an inert candidate
// list. No invented quality verdict, operational result or board vote.
export function initialDiscovery(
  db: DB,
  source?: Parameters<typeof preparePreset>[3],
  services = fetchAzureServices,
) {
  let busy = false
  return async function collect(id: string, signal: AbortSignal, seq?: number) {
    const current = (await db.read())!
    const job = current.state.assignments.find((j) => j.presetId === 'catalog')
    const catalog = currentCatalog()
    if (
      seq !== undefined &&
      catalog.models.length &&
      (!catalog.services?.length || catalog.servicesWarning)
    ) {
      check(
        !busy &&
          current.seq === seq &&
          job?.approved &&
          !current.state.active &&
          !current.state.concurrentChat,
        '他の処理が終わってからサービス一覧を取得してください。',
      )
      busy = true
      try {
        const update = await services(signal).catch(() => undefined)
        signal.throwIfAborted()
        check(update, 'サービス一覧の取得に失敗しました。前回の台帳を維持します。')
        const result = await db.change(id, seq, (prev) => ({
          state: prev!,
          serviceDiscovery: update,
          event: {
            action: 'serviceDiscovery',
            target: job.id,
            actor: 'VIVANT',
            label:
              'Microsoft公式のAzure AIサービス一覧を取得。提供中 ' +
              update.services.filter((s) => s.state === 'available').length +
              '件。利用許可の変更なし。',
          },
        }))
        if (result.events[0]?.action === 'serviceDiscovery' && result.seq === seq + 1)
          publishCatalog({ ...catalog, ...update, servicesWarning: undefined })
        return result
      } finally {
        busy = false
      }
    }
    check(
      !busy &&
        (seq === undefined || current.seq === seq) &&
        job &&
        discoveryDue(current.state, seq !== undefined),
      '初回取得の対象ではないか、取得中です。',
    )
    busy = true
    try {
      const captured = await preparePreset(current.state, job, signal, source).catch(() => undefined)
      signal.throwIfAborted()
      const update = captured?.publication
      // Collect both public sources before exposing candidate models. Prices
      // remain provisional until the normal, independently reviewed run.
      const prices =
        update?.feed.id === 'catalog' && !job.presetBootstrapAt ? setupPriceJob(current.state) : undefined
      const rates =
        prices && update?.feed.id === 'catalog'
          ? await readSetupRates(current.state, prices, signal, source ?? presetSources(update.feed.data))
          : undefined
      const issue =
        '公式台帳を取得できませんでした。公開元の応答とネットワークを確認して、再取得してください。'
      const record = await db.change(
        id,
        (prev) =>
          discoveryDue(prev, seq !== undefined) &&
          prev.assignments.some(
            (j) =>
              j.id === job.id && j.presetId === 'catalog' && j.presetBootstrapAt === job.presetBootstrapAt,
          ),
        (prev) => {
          const state = prev!
          state.catalogAttemptAt = new Date().toISOString()
          const entry = state.assignments.find((j) => j.id === job.id)!
          const event = { action: 'catalogDiscovery', actor: 'VIVANT', target: job.id, label: issue }
          if (!update || update.feed.id !== 'catalog') {
            state.catalogIssue = issue
            return { state, event }
          }
          delete state.catalogIssue
          if (prices && setupPriceJob(state)?.id === prices.id) saveSetupRates(state, rates)
          entry.presetBootstrapAt = new Date().toISOString()
          event.label = '初期設定の候補収集（公式表の形式検査・利用許可なし） ' + update.summary
          return { state, event, discovery: update.feed }
        },
      )
      if (
        update &&
        record.state.assignments.find((j) => j.id === job.id)?.presetBootstrapAt !== job.presetBootstrapAt
      )
        publishFeed(update.feed)
      return record
    } finally {
      busy = false
    }
  }
}

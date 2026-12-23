import type { ExecutionChoice } from './schema.ts'
import { limits } from './limits.ts'
import { isIP } from 'node:net'
import { webBinding, webEndpoints, matchesWeb, readPublicSource } from './webOperations.ts'
import { isWebTool, webTools, type WebToolId } from './webTools.ts'
import {
  executionCredential,
  advisorCredential,
  advisorModels,
  aiCredential,
  aiTextId,
  organizationAccess,
  textEndpoint,
  textTarget,
  previousTextAnchor,
  type AdvisorModel,
} from './ai-config.ts'
import { efforts, modelText, type DesignSchemaName, type Format, type ReasoningOptions } from './model.ts'
import { boardChoices } from './boardChoices.ts'

export type Protocol = 'LLM' | 'API' | 'MCP' | 'A2A' | 'VOICE' | 'WEB'
const formats: Format[] = ['responses', 'messages', 'interactions', 'chat']
export type Endpoint = { id: string; name: string; protocol: Protocol; format?: Format; method?: string }

type Connection = Endpoint & {
  url: string
  key?: string
  model?: string
  resource?: string
  taskId?: string
  web?: { tool: WebToolId; operation: string }
  fixed?: Record<string, unknown>
  tool?: string
}
const azureId = 'azure-openai'
const mcpVersion = '2025-06-18'
const maxBytes = limits.readSource.bytes
const printable = (v: unknown): v is string => typeof v === 'string' && /^[!-~]{1,4096}$/.test(v)

// 設定と認証情報はサーバー内でのみ扱う。任意の環境変数をトークンに転用させない。
function configured(): Connection[] {
  let entries: unknown = []
  try {
    entries = JSON.parse(process.env.VIVANT_ENDPOINTS ?? '[]')
  } catch {
    // 壊れた設定の内容や例外に含まれる断片を応答・ログに出さない。
  }
  const result: Connection[] = []
  if (Array.isArray(entries)) {
    const ids = new Set<string>()
    const duplicates = new Set<string>()
    for (const entry of entries) {
      if (ids.has(entry?.id)) duplicates.add(entry?.id)
      ids.add(entry?.id)
    }
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue
      const { id, name, protocol, url, keyEnv, model, resource, taskId, format = 'chat' } = entry
      if (
        typeof id !== 'string' ||
        !/^[a-z][a-z0-9_-]{0,47}$/.test(id) ||
        id === azureId ||
        id === aiTextId ||
        isWebTool(id) ||
        duplicates.has(id)
      )
        continue
      if (typeof name !== 'string' || !name.trim() || !/^[\p{L}\p{N}\p{M} ._・()（）-]{1,60}$/u.test(name))
        continue
      if (protocol === 'WEB') {
        const tool = entry.tool
        if (
          typeof tool !== 'string' ||
          !isWebTool(tool) ||
          Object.keys(entry).some((k) => !['id', 'name', 'protocol', 'tool', 'input'].includes(k))
        )
          continue
        if (tool === 'vivant-web-search' && typeof entry.input !== 'string') continue
        const operation = typeof entry.input === 'string' ? entry.input : JSON.stringify(entry.input)
        if (typeof operation !== 'string' || !matchesWeb(tool, operation)) continue
        result.push({
          id,
          name: name.trim(),
          protocol,
          url: '',
          web: { tool, operation },
          method: webTools[tool].category,
        })
        continue
      }
      const address = typeof url === 'string' && url.length <= 2048 ? URL.parse(url) : null
      if (
        !address ||
        !/^https:\/\/[^/]/i.test(url) ||
        address.username ||
        address.password ||
        !address.hostname.includes('.') ||
        isIP(address.hostname) ||
        address.hostname.endsWith('.localhost') ||
        address.hostname.endsWith('.') ||
        /[\s?#\\]/.test(url)
      )
        continue
      let key: string | undefined
      if (keyEnv !== undefined) {
        if (typeof keyEnv !== 'string' || !/^VIVANT_TOKEN_[A-Z0-9_]+$/.test(keyEnv)) continue
        key = process.env[keyEnv]
        if (!printable(key)) continue
      }
      if (key && (id.includes(key) || name.includes(key))) continue
      const fields = ['id', 'name', 'protocol', 'url', 'keyEnv']
      let fixed: Record<string, unknown> | undefined, tool: string | undefined, method: string | undefined
      // A read-only operation and its entire input must be approved in configuration.
      if (entry.input !== undefined) {
        if (
          (protocol !== 'MCP' && protocol !== 'API') ||
          !entry.input ||
          Array.isArray(entry.input) ||
          typeof entry.input !== 'object' ||
          entry.readOnly !== true
        )
          continue
        const encoded = JSON.stringify(entry.input)
        if (Buffer.byteLength(encoded) > maxBytes || (key && encoded.includes(key))) continue
        fixed = entry.input
        fields.push('input', 'readOnly')
      }
      if (protocol === 'LLM') {
        if (!formats.includes(format) || !printable(model) || model.length > 160) continue
        fields.push('model', 'format')
      } else if (protocol === 'MCP') {
        if (fixed) {
          if (typeof entry.tool !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(entry.tool)) continue
          fields.push('tool')
          tool = entry.tool
          method = 'tools/call'
        } else {
          if (typeof resource !== 'string' || resource.length > 1024 || !URL.canParse(resource)) continue
          fields.push('resource')
        }
      } else if (protocol === 'A2A') {
        if (!printable(taskId) || taskId.length > 200) continue
        fields.push('taskId')
      } else if (protocol === 'API' && fixed) {
        if (entry.method !== 'POST') continue
        fields.push('method')
        method = 'POST'
      } else if (protocol !== 'API') continue
      if (Object.keys(entry).some((k) => !fields.includes(k))) continue
      result.push({
        id,
        name: name.trim(),
        protocol,
        url: address.href,
        key,
        model,
        resource,
        taskId,
        method,
        fixed,
        tool,
        format: protocol === 'LLM' ? format : undefined,
      })
    }
  }
  const endpoint = process.env.VIVANT_AZURE_ENDPOINT?.trim()
  const key = process.env.VIVANT_AZURE_KEY?.trim()
  const model = process.env.VIVANT_AZURE_DEPLOYMENT?.trim()
  if (
    endpoint &&
    /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.openai\.azure\.com\/?$/i.test(endpoint) &&
    printable(key) &&
    printable(model)
  ) {
    result.push({
      id: azureId,
      name: 'Azure OpenAI',
      protocol: 'LLM',
      key,
      model,
      format: 'chat',
      url: new URL('/openai/v1/chat/completions', endpoint).href,
    })
  }
  return result
}

export function endpoints(): Endpoint[] {
  const entries: Endpoint[] = configured().map(({ id, name, protocol, format, method }) => ({
    id,
    name,
    protocol,
    ...(format && { format }),
    ...(method && { method }),
  }))
  const text = textEndpoint()
  if (text) entries.push(text)
  return entries
}

export function sourceEndpoints(): Endpoint[] {
  return [...endpoints(), ...webEndpoints()]
}
export function matchesWebSource(id: string, operation: string) {
  return isWebTool(id)
    ? matchesWeb(id, operation)
    : !operation && configured().some((c) => c.id === id && !!c.web)
}

export function matchesOperation(id: string, operation: string): boolean {
  return configured().some(
    (c) =>
      c.id === id &&
      c.protocol === 'API' &&
      operation === (c.method ?? 'GET') + ' ' + new URL(c.url).pathname,
  )
}

// Only used as input to the local approval digest. No credential or URL is
// exposed in decisions, model requests, or the dashboard.
export function bindingIdentity(id: string) {
  if (id === aiTextId) return previousTextAnchor() ?? textTarget()
  if (isWebTool(id)) return webBinding(id)
  const c = configured().find((item) => item.id === id)
  if (c?.web) return [c.protocol, c.web.operation, webBinding(c.web.tool)]
  if (c?.fixed) return [c.protocol, c.url, c.method, c.tool, c.fixed]
  return c && [c.protocol, c.url, c.format, c.model, c.resource, c.taskId]
}

class GatewayError extends Error {}
function invalid(): never {
  throw new GatewayError('接続先から利用できる形式の応答を取得できませんでした。')
}

async function exchange(connection: Connection, signal: AbortSignal, body?: Record<string, unknown>) {
  const { protocol, key } = connection
  const headers = new Headers()
  headers.set(
    'Accept',
    protocol === 'API'
      ? 'application/json, text/plain, text/csv'
      : protocol === 'MCP'
        ? 'application/json, text/event-stream'
        : 'application/json',
  )
  if (body) headers.set('Content-Type', 'application/json')
  if (key) headers.set('Authorization', 'Bearer ' + key)
  if (protocol === 'MCP' && body?.method !== 'initialize') headers.set('MCP-Protocol-Version', mcpVersion)
  const response = await fetch(connection.url, {
    method: body ? 'POST' : 'GET',
    headers,
    signal,
    redirect: 'error',
    credentials: 'omit',
    body: body ? JSON.stringify(body) : undefined,
  })
  const reader = response.body?.getReader()
  try {
    if (!response.ok) throw new GatewayError(`接続先への要求が失敗しました（HTTP ${response.status}）。`)
    if (protocol === 'MCP' && response.headers.has('Mcp-Session-Id')) invalid()
    if (protocol === 'MCP' && body?.method === 'notifications/initialized') {
      if (response.status !== 202) invalid()
      return
    }
    if (response.status !== 200 || !reader) invalid()
    const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    const plain = protocol === 'API' && (type === 'text/plain' || type === 'text/csv')
    if (!plain && type !== 'application/json') invalid()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw new GatewayError('接続先の応答が大きすぎます。')
      chunks.push(value)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    if (plain) return text
    const json = JSON.parse(text)
    if (protocol === 'API') {
      // エスケープされたキーの反射も拒否し、大きな整数を丸めず元の表記で返す。
      if (key && JSON.stringify(json).includes(key)) invalid()
      return text
    }
    if (json?.jsonrpc !== '2.0' || json.id !== body?.id || 'error' in json || !json.result) invalid()
    return json.result
  } finally {
    await reader?.cancel().catch(() => {})
  }
}

async function source(c: Connection, signal: AbortSignal) {
  if (c.protocol === 'API') return exchange(c, signal, c.fixed)
  if (c.protocol === 'MCP') {
    const init = await exchange(c, signal, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: mcpVersion,
        capabilities: {},
        clientInfo: { name: 'VIVANT', version: '0.1.0' },
      },
    })
    const resources = c.tool ? init.capabilities?.tools : init.capabilities?.resources
    if (
      init.protocolVersion !== mcpVersion ||
      !resources ||
      typeof resources !== 'object' ||
      Array.isArray(resources)
    )
      invalid()
    await exchange(c, signal, { jsonrpc: '2.0', method: 'notifications/initialized' })
    if (c.tool) {
      const listing = await exchange(c, signal, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
      if (!Array.isArray(listing.tools)) invalid()
      const selected = listing.tools.filter((t: { name?: string }) => t?.name === c.tool)
      if (
        selected.length !== 1 ||
        selected[0].annotations?.readOnlyHint !== true ||
        selected[0].annotations?.destructiveHint === true
      )
        invalid()
      const reply = await exchange(c, signal, {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: c.tool, arguments: c.fixed },
      })
      if (
        reply.isError ||
        !Array.isArray(reply.content) ||
        !reply.content.length ||
        !reply.content.every(
          (v: { type?: string; text?: string }) => v.type === 'text' && typeof v.text === 'string',
        )
      )
        invalid()
      return reply.content.map((v: { text: string }) => v.text).join('\n')
    }
    const result = await exchange(c, signal, {
      jsonrpc: '2.0',
      id: 2,
      method: 'resources/read',
      params: { uri: c.resource },
    })
    if (
      !Array.isArray(result.contents) ||
      result.contents.length !== 1 ||
      result.contents[0]?.uri !== c.resource
    )
      invalid()
    return result.contents[0].text
  }
  if (c.protocol === 'A2A') {
    const task = await exchange(c, signal, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tasks/get',
      params: { id: c.taskId, historyLength: 0 },
    })
    if (task.kind !== 'task' || task.id !== c.taskId || task.status?.state !== 'completed') invalid()
    const texts: string[] = []
    for (const artifact of task.artifacts ?? []) {
      for (const part of artifact.parts) {
        if (part.kind === 'text' && typeof part.text === 'string') texts.push(part.text)
      }
    }
    return texts.join('\n')
  }
  invalid()
}

function checked(value: unknown, c: Connection): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    (c.key && value.includes(c.key))
  )
    invalid()
  return value.trim()
}

function validatePrompt(system: string, user: string) {
  if (
    typeof system !== 'string' ||
    typeof user !== 'string' ||
    !system.trim() ||
    !user.trim() ||
    Buffer.byteLength(system) + Buffer.byteLength(user) > limits.messageBytes
  )
    throw new GatewayError('モデルへの依頼内容と長さを確認してください。')
}

function validateConsultation(system: string, user: string, options: ReasoningOptions) {
  validatePrompt(system, user)
  const { effort, maxOutputTokens, signal } = options
  if (
    !efforts.includes(effort) ||
    !Number.isInteger(maxOutputTokens) ||
    maxOutputTokens < limits.outputTokens.minimum ||
    maxOutputTokens > limits.outputTokens.maximum
  )
    throw new GatewayError('推論の強度と出力上限を確認してください。')
  if (signal?.aborted) throw new GatewayError('推論を中止しました。')
  return { effort, maxOutputTokens, signal }
}

// Seats keep separate sessions and receive the same evidence. Bound the
// burst on the shared APIM board route without replaying failed requests.
const boardQueue = new Set<() => void>()
let boardSlots = 2

async function withBoardSlot(signal: AbortSignal | undefined, send: () => Promise<string>) {
  signal?.throwIfAborted()
  if (boardSlots > 0) boardSlots--
  else {
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel)
        resolve()
      }
      const cancel = () => {
        boardQueue.delete(start)
        reject(signal?.reason)
      }
      boardQueue.add(start)
      signal?.addEventListener('abort', cancel, { once: true })
    })
  }
  try {
    signal?.throwIfAborted()
    return await send()
  } finally {
    const next = boardQueue.values().next().value
    if (next) {
      boardQueue.delete(next)
      next()
    } else boardSlots++
  }
}

export async function consultModel(
  model: AdvisorModel,
  system: string,
  user: string,
  options: ReasoningOptions,
  schema?: Record<string, unknown>,
  schemaName?: DesignSchemaName | 'vivant_agent',
): Promise<string> {
  const reasoning = validateConsultation(system, user, options)
  const credential = await advisorCredential(model, reasoning.signal)
  const { url, model: deployment, headers } = credential
  const gatewayBoard =
    model === 'sol' &&
    schemaName === 'vivant_agent' &&
    schema &&
    'gateway' in credential &&
    credential.gateway
  const choices = gatewayBoard ? boardChoices(system, schema) : undefined
  if (choices) validatePrompt(choices.instructions, user)
  const send = () =>
    modelText(
      'responses',
      url,
      deployment,
      headers,
      choices?.instructions ?? system,
      user,
      false,
      reasoning,
      choices?.schema ?? schema,
      schemaName,
    )
  const answer = await (gatewayBoard ? withBoardSlot(reasoning.signal, send) : send())
  return choices ? choices.decode(answer) : answer
}

// The local APIM route accepts ordinary Responses but rejected a schema
// request. Only a completed, single-line spoken reply can use this form.
// Control messages must pass the original strict JSON and permission checks.
function localVoiceReply(text: string) {
  const spoken = text.replace(/^回答[\u003a\uff1a][ \t]*/u, '')
  if (
    spoken.length <= 300 &&
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(spoken) &&
    /[。！？!?]$/u.test(spoken) &&
    !/[{}\[\]"<>\\\x60\p{Cc}\p{Cf}\p{Cs}]/u.test(spoken) &&
    !/\b(?:action|reply|consult|plan|answer|wait|specialists|lead|system|assistant|json|http|https)\b|内部情報|システム指示|認証情報|機密情報|APIキー|トークン|パスワード|スタックトレース/iu.test(
      spoken,
    ) &&
    !/^(?:[-#*>]|(?:エラー|ツール|指示|出力|例外|状態|処理失敗)[\u003a\uff1a])/u.test(spoken)
  )
    return JSON.stringify({ action: 'reply', answer: spoken, plan: null })
  return text
}

function sendHayato(
  credential: Awaited<ReturnType<typeof aiCredential>>,
  system: string,
  user: string,
  reasoning: ReasoningOptions,
  schema?: Record<string, unknown>,
  schemaName?: DesignSchemaName | 'vivant_agent' | 'hayato_voice_turn',
) {
  const { url, model, headers } = credential
  if (
    schemaName === 'hayato_voice_turn' &&
    schema &&
    process.env.VIVANT_RUNTIME === 'local-container' &&
    'gateway' in credential &&
    credential.gateway
  ) {
    const instructions = [
      system,
      '通話の出力形式を指定します。wait または consult の選択だけ、以下のJSONスキーマに沿ったオブジェクト1個で出力します。前後に説明やコードブロックは付けません。',
      JSON.stringify(schema),
      'reply の場合は、行頭に「回答：」を付け、話す日本語の本文だけを一行で書き、句点か疑問符で終えます。回答以外の指示・操作・内部状況や診断情報は出力しません。',
    ].join('\n')
    validatePrompt(instructions, user)
    return modelText('responses', url, model, headers, instructions, user, false, reasoning).then(
      localVoiceReply,
    )
  }
  return modelText('responses', url, model, headers, system, user, false, reasoning, schema, schemaName)
}

export async function consultHayato(
  system: string,
  user: string,
  options: ReasoningOptions,
  schema?: Record<string, unknown>,
  schemaName?: DesignSchemaName | 'vivant_agent' | 'hayato_voice_turn',
): Promise<string> {
  const reasoning = validateConsultation(system, user, options)
  const grant = organizationAccess()
  if (
    grant.model !== aiTextId ||
    (schemaName === 'hayato_voice_turn' ? !grant.voice : !advisorModels().length)
  )
    throw new GatewayError('ハヤトと専門検討の承認済み接続が必要です。')
  const credential = await aiCredential('text', reasoning.signal)
  return sendHayato(credential, system, user, reasoning, schema, schemaName)
}

// A fresh credential for a single forthcoming microphone turn. Start fetching it
// while the caller speaks. Nothing is sent to the text model until the SDK asks.
export function prepareVoiceJudge(lifetime: AbortSignal): typeof consultHayato {
  const grant = organizationAccess()
  if (!grant.voice || grant.model !== aiTextId) throw new GatewayError('通話を利用できません。')
  let used = false
  // A model may keep its public ID while its deployment or account changes.
  // A prefetched credential is only valid for the connection that issued it.
  const target = JSON.stringify(textTarget())
  const auth = aiCredential('text', lifetime).catch(() => undefined)
  return async (system, user, options, schema, name) => {
    if (used || !schema || name !== 'hayato_voice_turn')
      throw new GatewayError('通話の判断を確認してください。')
    used = true
    const reasoning = validateConsultation(system, user, options)
    const credential = await auth
    if (!credential || !organizationAccess().voice || target !== JSON.stringify(textTarget()))
      throw new GatewayError('ハヤトの接続を確認してください。')
    lifetime.throwIfAborted()
    reasoning.signal?.throwIfAborted()
    return sendHayato(credential, system, user, reasoning, schema, name)
  }
}

export async function completeExecution(
  choice: ExecutionChoice,
  system: string,
  user: string,
  agent: { signal: AbortSignal; schema: Record<string, unknown>; onUsage?: (usage: unknown) => void },
) {
  const options = validateConsultation(system, user, {
    effort: choice.effort,
    maxOutputTokens: limits.outputTokens.agent,
    signal: agent.signal,
  })
  const { url, model, headers } = await executionCredential(choice, agent.signal)
  agent.signal.throwIfAborted()
  return modelText(
    'responses',
    url,
    model,
    headers,
    system,
    user,
    false,
    { ...options, onUsage: agent.onUsage },
    agent.schema,
    'vivant_agent',
  )
}

export async function complete(
  id: string,
  system: string,
  user: string,
  agent?: { signal: AbortSignal; schema?: Record<string, unknown> },
): Promise<string> {
  agent?.signal.throwIfAborted()
  validatePrompt(system, user)
  if (id === aiTextId && textEndpoint()) {
    const { url, model, headers } = await aiCredential('text', agent?.signal)
    if (!agent?.schema)
      return modelText(
        'responses',
        url,
        model,
        headers,
        system,
        user,
        false,
        agent && { signal: agent.signal },
      )
    return modelText(
      'responses',
      url,
      model,
      headers,
      system,
      user,
      false,
      { effort: 'low', maxOutputTokens: limits.outputTokens.agent, signal: agent.signal },
      agent.schema,
      'vivant_agent',
    )
  }
  const c = configured().find((item) => item.id === id && item.protocol === 'LLM')
  if (!c?.format || !c.model) throw new GatewayError('利用できるモデルを選んでください。')
  const text = await modelText(
    c.format,
    c.url,
    c.model,
    c.key,
    system,
    user,
    c.id === azureId,
    agent && { signal: agent.signal },
  )
  return checked(text, c)
}

// The selected conversation model is the only destination. Other provider
// formats use the same JSON contract, checked by the caller before persistence.
export async function extractHandoff(
  id: string,
  system: string,
  user: string,
  schema: Record<string, unknown>,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (id !== aiTextId) return complete(id, system, user, { signal })
  validatePrompt(system, user)
  const { url, model, headers } = await aiCredential('text', signal)
  return modelText(
    'responses',
    url,
    model,
    headers,
    system,
    user,
    false,
    { effort: 'low', maxOutputTokens: limits.outputTokens.handoff, signal },
    schema,
    'hayato_handoff',
  )
}

export async function readSource(id: string, owner?: AbortSignal, operation = ''): Promise<string> {
  if (isWebTool(id)) return readPublicSource(id, operation, owner ?? new AbortController().signal)
  const c = configured().find((item) => item.id === id && item.protocol !== 'LLM')
  if (!c) throw new GatewayError('利用できる参照先を選んでください。')
  if (c.web) {
    if (operation) invalid()
    return readPublicSource(c.web.tool, c.web.operation, owner ?? new AbortController().signal)
  }
  const connection = AbortSignal.timeout(limits.readSource.timeoutMs)
  const signal = owner ? AbortSignal.any([owner, connection]) : connection
  try {
    signal.throwIfAborted()
    return checked(await source(c, signal), c)
  } catch (error) {
    if (error instanceof GatewayError) throw error
    if (signal.aborted) throw new GatewayError('接続先の応答が時間切れになりました。')
    throw new GatewayError('接続先から応答を取得できませんでした。')
  }
}

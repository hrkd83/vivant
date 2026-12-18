type Operation = { id: string; label: string; method: string; path: string; needsInput: boolean }
type Fields = Record<string, unknown>

const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace']
const object = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// 候補は表示専用。URL やクエリの切り詰め、デコード、パスの正規化は行わない。
function safePath(path: string): boolean {
  if (path === '/') return true
  if (!path.startsWith('/') || path.length > 256 || path.includes('//') || path.includes('..')) return false
  const segments = path.slice(1).replace(/\/$/, '').split('/')
  return segments.every(
    (segment) =>
      segment !== '.' &&
      /^(?:[\p{L}\p{M}\p{N}_.~-]|\{[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_.-]*\})+$/u.test(segment),
  )
}

function safeLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const label = value.trim()
  if (!/^[\p{L}\p{M}\p{N} ._・()（）「」【】、。-]{1,96}$/u.test(label)) return
  if (/\b(?:bearer|basic|password|token|api[-_ ]?key|secret)\s+\S/i.test(label)) return
  return label
}

function requiresParameters(shared: unknown, local: unknown): boolean {
  // 同名・同じ場所のパラメーターは操作側が優先。参照先を読まない場合は要確認とする。
  const required = new Map<string, boolean>()
  for (const list of [shared, local]) {
    if (list === undefined) continue
    if (!Array.isArray(list)) return true
    for (const p of list) {
      if (!object(p) || '$ref' in p || typeof p.name !== 'string' || typeof p.in !== 'string') return true
      required.set(JSON.stringify([p.in, p.name]), p.in === 'path' || p.required === true)
    }
  }
  return Array.from(required.values()).includes(true)
}

function requiresAuth(security: unknown): boolean {
  if (security === undefined) return false
  if (!Array.isArray(security)) return true
  // security: [] で継承を解除でき、選択肢に {} があれば匿名アクセスも定義されている。
  return security.length > 0 && !security.some((item) => object(item) && Object.keys(item).length === 0)
}

export function operations(json: string): Operation[] {
  let spec: unknown
  try {
    spec = JSON.parse(json)
  } catch {
    // パーサーの例外には貼り付けた内容が含まれることがある。
    throw new Error('JSONを読み取れません。OpenAPI 3.x の定義をJSON形式で貼り付けてください。')
  }
  if (!object(spec) || typeof spec.openapi !== 'string' || !/^3\.\d+\.\d+$/.test(spec.openapi)) {
    throw new Error('OpenAPI 3.x のバージョンを確認してください。')
  }
  if (!object(spec.paths)) throw new Error('操作を定義する paths が見つかりません。')

  const result: Operation[] = []
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!safePath(path) || !object(item) || '$ref' in item) continue
    for (const verb of methods) {
      const op = item[verb]
      if (!object(op) || '$ref' in op) continue
      const method = verb.toUpperCase()
      const id = method + ' ' + path
      const label = safeLabel(op.summary) ?? safeLabel(op.operationId) ?? id
      const body = op.requestBody
      const needsInput =
        path.includes('{') ||
        requiresParameters(item.parameters, op.parameters) ||
        (body !== undefined && (!object(body) || '$ref' in body || body.required === true)) ||
        requiresAuth('security' in op ? op.security : spec.security)
      result.push({ id, label, method, path, needsInput })
    }
  }
  if (!result.length)
    throw new Error('表示できる操作がありません。paths の相対パスと操作を確認してください。')
  return result
}

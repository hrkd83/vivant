import { billingModel } from './pluginBindings.ts'
// Only a fixed, public query is eligible. The gateway binds it to the approved
// design. The caller never passes user messages, job text, or tool outputs.
// https://learn.microsoft.com/azure/foundry/openai/how-to/web-search
import { aiCredential } from './ai-config.ts'
import { limits } from './limits.ts'
import { ModelError, searchModel } from './model.ts'
import { captureUsage } from './usage.ts'

export function validSearchIntent(query: unknown): query is string {
  return (
    typeof query === 'string' &&
    !!query &&
    Buffer.byteLength(query) <= limits.readSource.bytes &&
    query === query.trim() &&
    !/^[{[]/.test(query) &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(query) &&
    !/(?:\$\{|\{\{|<%|\b(?:Bearer\s+|(?:api[-_]?key|access[-_]?token|password|secret|sig)\s*[:=])|@[^\s@]+\.)/i.test(
      query,
    )
  )
}

type Citation = { title: string; url: string }

// Citations are returned for attribution only. Never dereference an address
// from the search provider or treat it as permission to access a new host.
function citation(entry: Record<string, unknown>): Citation {
  const { title, url } = entry
  const parsed = typeof url === 'string' ? URL.parse(url) : null
  if (
    typeof url !== 'string' ||
    !/^https:\/\//i.test(url) ||
    /[\\\s\p{Cc}\p{Cf}]/u.test(url) ||
    !parsed ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(parsed.hostname) ||
    /\.(?:localhost|local|internal|private|intranet|lan|onion|arpa|svc|localdomain)$/.test(
      parsed.hostname,
    ) ||
    typeof title !== 'string' ||
    !title.trim() ||
    /[\p{Cc}]/u.test(title)
  )
    throw new ModelError('Web検索結果の引用先を確認できません。')
  return { title: title.trim(), url: parsed.href }
}

function extract(model: string, query: string, data: Record<string, unknown>) {
  const output = Array.isArray(data?.output) ? data.output : []
  const calls = output.filter((item) => item?.type === 'web_search_call')
  const usage = data?.tool_usage as { web_search?: { num_requests?: number } } | undefined
  const count = usage?.web_search?.num_requests
  const requests = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : null
  // num_requests is the only billable counter. Neither message count nor
  // the number of web_search_call actions is a substitute. Record even a
  // rejected answer since the provider may already have charged for it.
  captureUsage(model, data?.usage, requests ?? (calls.length ? null : undefined))
  if (
    data?.status !== 'completed' ||
    data.error ||
    !calls.some((item) => item.status === 'completed' && item.action?.type === 'search') ||
    calls.some((item) => item.status !== 'completed')
  )
    throw new ModelError('Web検索の完了を確認できません。')
  const texts: string[] = []
  const sources = new Map<string, Citation>()
  for (const item of output) {
    if (
      item?.type !== 'message' ||
      item.role !== 'assistant' ||
      item.phase === 'commentary' ||
      item.status !== 'completed' ||
      !Array.isArray(item.content)
    )
      continue
    for (const part of item.content) {
      if (part?.type !== 'output_text' || typeof part.text !== 'string' || !part.text.trim())
        throw new ModelError('Web検索結果の本文を確認できません。')
      texts.push(part.text)
      for (const annotation of part.annotations ?? []) {
        if (annotation?.type !== 'url_citation') continue
        const source = citation(annotation)
        sources.set(source.url, source)
      }
    }
  }
  if (!sources.size || !texts.length) throw new ModelError('Web検索結果に引用元がありません。')
  const content = JSON.stringify({
    検索条件: query,
    取得日時: new Date().toISOString(),
    要約: texts.join('\n'),
    出典: [...sources.values()],
    検索回数: requests,
  })
  if (Buffer.byteLength(content) > limits.readSource.bytes)
    throw new ModelError('Web検索結果が大きすぎます。')
  return content
}

export async function readWebSearch(query: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  if (!validSearchIntent(query)) throw new ModelError('承認した公開検索語を確認してください。')
  const target = await aiCredential('text', signal)
  if (Object.values(target.headers).some((value) => query.includes(value.replace(/^Bearer /, ''))))
    throw new ModelError('公開検索語に認証情報を含めることはできません。')
  return searchModel(target, query, signal, (raw) => extract(billingModel(target.headers,target.model), query, raw))
}

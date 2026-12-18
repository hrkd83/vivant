import { generalId, resolveThread, conversations, type Conversation } from '../server/threads.ts'
import type { Dashboard } from '../server/schema'
export { jobTitle } from '../server/schema.ts'

export const threadHref = (id: string) => '#liaison/' + id
export const lastConversation = 'vivant.activeThread.v1'

const started = new Intl.DateTimeFormat('ja-JP', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
export function threadTitle(thread: Conversation, draft?: string, firstText?: string) {
  if (thread.id === generalId && !thread.job) return '全体相談'
  const first = thread.turns[0]?.question.trim().replace(/\s+/gu, ' ') || firstText
  return (
    thread.job?.title ||
    thread.meta?.title ||
    thread.job?.brief ||
    draft ||
    (thread.id === generalId
      ? '全体相談'
      : first
        ? Array.from(first).slice(0, 40).join('')
        : thread.meta?.createdAt
          ? '会話　' + started.format(new Date(thread.meta.createdAt))
          : '新しい会話')
  )
}

export function selectedThread(data: Dashboard, id?: string) {
  let key = id
  if (!key) {
    try {
      key = sessionStorage.getItem(lastConversation) ?? undefined
    } catch {
      /* Browser storage may be disabled. */
    }
  }
  const thread = resolveThread(data.state, key === generalId ? undefined : key)
  if (id || (thread && !thread.meta?.archived && !thread.job?.supersededBy)) return thread
  // Only the menu shortcut may choose a fallback. A stale deep link must
  // never put the user in a different chat without telling them.
  const available = conversations(data.state)
  return available.find((t) => !t.meta?.archived && !t.job?.supersededBy) ?? thread ?? available[0]
}

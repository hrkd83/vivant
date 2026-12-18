import type { Assignment, Session, Turn } from './schema.ts'

// Keep the original model-scoped memory keys. Linking a job never moves a
// message, changes a Live session or copies the contents of a different chat.
export const generalId = 'general'
export type Thread = {
  id: string
  title?: string
  archived?: boolean
  createdAt?: string
  jobId?: string
  discussion?: Turn[]
}
export type Conversation = {
  id: string
  target?: string
  job?: Assignment
  meta?: Thread
  turns: Turn[]
}

export function newThread(state: Session) {
  const thread: Thread = {
    id: 't-' + crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    discussion: [],
  }
  state.threads ??= []
  state.threads.unshift(thread)
  return thread
}

// An intake in the global inbox must not permanently turn it into a job.
// In a dedicated thread, on the other hand, keep that thread's memory key.
export function linkAssignment(state: Session, from: Conversation, job: Assignment) {
  const meta = from.id === generalId ? newThread(state) : editThread(state, from)
  meta.jobId = job.id
  if (job.title) meta.title = job.title
}

export function nameAssignment(state: Session, job: Assignment, title: string) {
  job.title = title
  const linked = state.threads?.find((t) => (t.jobId ?? t.id) === job.id)
  if (linked && linked.id !== generalId) linked.title = title
}

export function resolveThread(state: Session, target?: string): Conversation | undefined {
  if (target !== undefined && (!target || target === generalId)) return
  const id = target ?? generalId
  const meta = state.threads?.find((item) => item.id === id)
  const jobId = meta?.jobId ?? target
  const job = jobId ? state.assignments.find((a) => a.id === jobId) : undefined
  if (target && state.threads?.some((item) => item.jobId === target && item.id !== id)) return
  return conversation(state, id, meta, job)
}

// Resolve all rows once for the persistent list, including legacy conversations.
// A linked job must never also appear under its raw assignment ID.
export function conversations(state: Session) {
  const meta = new Map(state.threads?.map((t) => [t.id, t]))
  const jobs = new Map(state.assignments.map((j) => [j.id, j]))
  const linked = new Set(state.threads?.filter((t) => t.id !== t.jobId).map((t) => t.jobId))
  const rows: Conversation[] = []
  for (const id of new Set([generalId, ...meta.keys(), ...jobs.keys()])) {
    if (linked.has(id)) continue
    const item = meta.get(id)
    const row = conversation(state, id, item, jobs.get(item?.jobId ?? id))
    if (row) rows.push(row)
  }
  return rows
}

function conversation(
  state: Session,
  id: string,
  meta?: Thread,
  job?: Assignment,
): Conversation | undefined {
  const target = id === generalId ? undefined : id
  if (meta?.jobId && !job) return
  if (target === undefined) return { id, meta, job, turns: state.chat }
  if (meta?.discussion) return { id, meta, target, job, turns: meta.discussion }
  if (!job) return
  return { id, target, meta, job, turns: job.discussion }
}

export function editThread(state: Session, conversation: Conversation) {
  if (conversation.meta) return conversation.meta
  const meta: Thread = { id: conversation.id }
  if (conversation.job) meta.jobId = conversation.job.id
  state.threads ??= []
  state.threads.push(meta)
  return meta
}

export function threadIdFor(state: Session, job: Assignment) {
  return state.threads?.find((item) => item.jobId === job.id)?.id ?? job.id
}

import { Conflict } from './memoryStore.ts'
export class RuntimeShutdown extends DOMException {
  constructor() {
    super('VIVANT is stopping', 'AbortError')
  }
}

// An HTTP response may end before the operation. Only the in-flight handles
// live here. The reservation and terminal event live in the ledger.
export function createOperations() {
  const jobs = new Map<string, { owner: AbortController; work: Promise<unknown> }>()
  let closing = false
  function start<T>(id: string, run: (signal: AbortSignal) => Promise<T>) {
    if (closing || jobs.has(id)) throw new Conflict('この処理は開始できません。履歴を確認してください。')
    const owner = new AbortController()
    const work = Promise.resolve()
      .then(() => run(owner.signal))
      .finally(() => jobs.delete(id))
    jobs.set(id, { owner, work })
    return work
  }
  function cancel(id: string) {
    const job = jobs.get(id)
    if (!job) return false
    job.owner.abort()
    return true
  }
  return {
    start,
    cancel,
    pending: (id: string) => jobs.has(id),
    async close() {
      closing = true
      const active = [...jobs.values()]
      for (const { owner } of active) owner.abort(new RuntimeShutdown())
      await Promise.allSettled(active.map(({ work }) => work))
    },
  }
}

// A brief synchronous fast path, not an execution deadline. Race keeps its
// rejection handler after the 202, so even a late failure is consumed.
export async function initialResponse<T>(work: Promise<T>, waitMs = 10_000) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work.then((result) => ({ result })),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

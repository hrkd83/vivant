import type { Assignment, BlogPost, Result, Session } from './schema.ts'
import { boardNames, isBoardRole } from './headquarters.ts'
import { businessDay } from './businessDay.ts'
import { qualityPassed } from './boardPolicy.ts'

// The immutable, reviewed final output is the article. Do not keep a second,
// editable copy, run an LLM after review, or derive a byline from generated text.
export function articleText(text: string) {
  const [first, ...lines] = text.trim().split(/\r?\n/)
  const title = first.trim()
  const body = lines.join('\n').trim()
  if (!title || !body || /^(?:#|\*\*|タイトル[：:]|題名[：:])/.test(title)) return
  return { title, body }
}

export function postedToday(job: Assignment, now: number) {
  return job.results.some((r) => r.blogAuthor && businessDay(Date.parse(r.at)) >= businessDay(now))
}

// Only the successful production transaction records the author. The board
// and quality signatures remain tied to the versions used for that edition.
export function publishedPost(job: Assignment, result: Result): BlogPost | undefined {
  const author = result.blogAuthor
  if (
    job.presetId !== 'blog' ||
    !author ||
    !result.reference ||
    !isBoardRole(author.role) ||
    author.name !== boardNames[author.role] ||
    !author.agent.employeeId ||
    author.agent.role !== author.role ||
    !author.agent.runtime?.sessionId ||
    author.agent.state !== 'released' ||
    author.agent.outcome !== 'completed' ||
    !result.factCheck?.required ||
    !result.quality?.every((q) => q.agent && q.agent.employeeId !== author.agent.employeeId) ||
    !qualityPassed(
      {
        quality: result.quality,
        agents: result.quality.map((q) => q.agent),
        factCheck: result.factCheck,
        executionPlan: result.executionPlan,
      },
      [result],
    )
  )
    return
  const content = articleText(result.steps.at(-1)?.output ?? '')
  if (!content) return
  return {
    id: result.reference,
    jobId: job.id,
    publishedAt: result.at,
    name: author.name,
    role: author.role,
    ...content,
  }
}

export function publishedBlog(state: Session): BlogPost[] {
  const job = state.assignments.find((j) => j.presetId === 'blog')
  if (!job) return []
  return job.results.flatMap((r) => publishedPost(job, r) ?? [])
}

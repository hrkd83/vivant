import type { Assignment } from '../server/schema'
import { productLabel } from '../server/productName.ts'
import type { Work } from './overview'

export type ValueTeam<T> = {
  key: string
  group?: NonNullable<Assignment['valueGroup']>
  items: T[]
}

const assignment = (item: Assignment | Work) => ('job' in item ? item.job : item)

// Group only by the saved ID. Identical titles may refer to different
// outcomes, and each ungrouped assignment remains independent.
export function groupByValue<T extends Assignment | Work>(items: readonly T[]): ValueTeam<T>[] {
  const teams = new Map<string, ValueTeam<T>>()
  for (const item of items) {
    const job = assignment(item)
    const saved = job.valueGroup
    const group = saved?.id === 'vivant-operations' ? { ...saved, title: productLabel(saved.title) } : saved
    const key = group ? 'group:' + group.id : 'job:' + job.id
    const existing = teams.get(key)
    if (existing) existing.items.push(item)
    else teams.set(key, { key, group, items: [item] })
  }
  return [...teams.values()]
}

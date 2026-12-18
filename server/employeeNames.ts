import type { Employee } from './agentTypes.ts'
import { qualityPosts } from './headquarters.ts'

// Names are display attributes. They never replace the employee UUID.
export function isEmployeeName(value: unknown): value is string {
  return typeof value === 'string' && /^AI[ァ-ヶ][ァ-ヶー]{1,7}$/u.test(value) && value !== 'AIハヤト'
}

// Prior teams may share a name with a new quality post. Keep their history
// and use employee IDs for access, but avoid the overlap on new assignments.
const reserved = new Set<string>(Object.values(qualityPosts))
export function isNewEmployeeName(value: unknown): value is string {
  return isEmployeeName(value) && !reserved.has(value)
}

// Older results may predate naming. Resolve only by the recorded employee,
// never by a role which might since have been reassigned to someone else.
export function nameLookup(directory?: Employee[]) {
  const byId = new Map(directory?.map((employee) => [employee.id, employee]))
  return (entry: { role: string; name?: string; employeeId?: string }) => {
    const staff = entry.employeeId ? byId.get(entry.employeeId) : undefined
    const name = entry.name ?? (staff?.role === entry.role ? staff.name : undefined)
    return isEmployeeName(name) ? name : undefined
  }
}

export function employeeMatch(query: string) {
  const kana = query.normalize('NFKC').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 96))
  return (name?: string) => (isEmployeeName(name) && kana.includes(name.slice(2)) ? 100 + name.length : 0)
}

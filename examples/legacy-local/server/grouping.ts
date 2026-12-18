import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'

type Signal = { id: string; caseId: string; time: string; text: string }
type Group = { caseId: string; signalIds: string[] }
type Result = { engine: 'rust' | 'typescript'; groups: Group[] }

const binary =
  fileURLToPath(new URL('../../../worker/target/release/vivant-group', import.meta.url)) +
  (process.platform === 'win32' ? '.exe' : '')
const maxSignals = 4096
const validId = (id: string) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)

function groupLocally(owners: Map<string, string>): Group[] {
  const groups = new Map<string, string[]>()
  for (const [id, caseId] of owners) {
    if (!groups.has(caseId)) groups.set(caseId, [])
    groups.get(caseId)!.push(id)
  }
  return Array.from(groups, ([caseId, signalIds]) => ({ caseId, signalIds }))
}

function readGroups(stdout: string, owners: Map<string, string>): Group[] {
  // 各通知が元の案件に一度だけ現れたことを確認する。
  const seen = new Set<string>()
  const groups: Group[] = []
  const invalid = new Error('通知の集約結果が入力と一致しません。')
  const rows = stdout.split('\n')
  if (rows.pop() !== '') throw invalid
  for (const row of rows) {
    const [caseId, ...signalIds] = row.split('\t')
    if (seen.has(caseId) || !signalIds.length) throw invalid
    seen.add(caseId)
    for (const id of signalIds) {
      if (owners.get(id) !== caseId) throw invalid
      owners.delete(id)
    }
    groups.push({ caseId, signalIds })
  }
  if (owners.size) throw invalid
  return groups
}

export function groupSignals(signals: Signal[]): Result {
  if (signals.length > maxSignals) throw new RangeError('一度に集約できる通知は4096件までです。')
  const owners = new Map<string, string>()
  let input = ''
  for (const { id, caseId } of signals) {
    if (!validId(id) || !validId(caseId)) throw new Error('通知IDまたは案件IDが不正です。')
    if (owners.has(id) && owners.get(id) !== caseId)
      throw new Error('同じ通知IDが複数の案件に属しています。')
    owners.set(id, caseId)
    input += `${caseId}\t${id}\n`
  }
  const result = childProcess.spawnSync(binary, [], {
    input,
    encoding: 'utf8',
    shell: false,
    env: {},
    timeout: 2000,
    killSignal: 'SIGKILL',
    maxBuffer: maxSignals * 130,
  })
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOEXEC') {
    return { engine: 'typescript', groups: groupLocally(owners) }
  }
  if (result.error || result.status !== 0) throw new Error('通知の集約処理に失敗しました。')
  return { engine: 'rust', groups: readGroups(result.stdout, owners) }
}

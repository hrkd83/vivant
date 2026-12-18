import type { Employee } from '../server/agentTypes.ts'
import {
  employeeGroup,
  headquartersNames,
  qualityMandates,
  type EmployeeGroup,
} from '../server/headquarters.ts'

export const headquartersDuties: Readonly<Record<string, string>> = {
  AIハヤト: '業務を横断して相談を受け、要件を整理し、必要に応じて専門担当を呼びます。',
  業務デザイナー: '成果と完了条件を定め、業務の工程、判断基準、検証方法を設計します。',
  組織デザイナー: '必要な職務を設計し、AI社員の命名、配置、異動を提案します。',
  接続設計担当: '業務に必要な情報源と、許可された範囲で利用できる接続先を確認します。',
  分析担当: '試行の結果や運用実績を分析し、経営ボードに論点と改善の根拠を報告します。',
  ...qualityMandates,
}

export function groupMembers(directory: Employee[], group: EmployeeGroup) {
  const members = directory.filter((e) => employeeGroup(e) === group)
  if (group === 'employees') return members
  // The fixed rosters describe seats, not historical occupants.
  const seats = new Map(members.filter((e) => e.status !== 'retired').map((e) => [e.role, e]))
  return Object.keys(headquartersNames).flatMap((role) => seats.get(role) ?? [])
}

export function roleTitle(employee: Employee) {
  return employee.scope === 'platform' && employee.role === 'AIハヤト' ? '連絡官' : employee.role
}

export function employeeMatches(employee: Employee, term: string, unit: string) {
  return (
    !term ||
    [
      employee.name,
      roleTitle(employee),
      employee.id,
      employee.agent?.name,
      employee.entra?.objectId,
      unit,
      employee.scope === 'platform' ? headquartersDuties[employee.role] : '',
    ].some((value) => value?.toLocaleLowerCase().includes(term))
  )
}

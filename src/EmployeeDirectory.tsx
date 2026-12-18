import { useState } from 'react'
import {
  ArrowLeftRight,
  Cable,
  ChartNoAxesCombined,
  ChevronDown,
  Headset,
  Network,
  ScanSearch,
  Search,
  ShieldCheck,
  Workflow,
} from 'lucide-react'
import type { AgentView, Employee } from '../server/agentTypes'
import { jobTitle, type Assignment, type Dashboard } from '../server/schema'
import { isQualityRole, type HostedPost, type BoardRole } from '../server/headquarters'
import { employeeMatches, groupMembers, headquartersDuties, roleTitle } from './employeeGroups'
import './EmployeeDirectory.css'
import { HayatoRuntimeFacts, HayatoState } from './HayatoRuntime'
import { StaffLabel } from './StaffLabel'
import type { Work } from './overview'

export const employeeStatus = { active: '在籍', suspended: '休止', retired: '退役' }
const pageSize = 50
const created = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export type DirectoryProps = Pick<Dashboard, 'directory' | 'hayato' | 'runtime'> & {
  jobs: Work[]
  agents?: AgentView[]
}

type HeadquartersRole = Exclude<HostedPost, BoardRole> | 'AIハヤト'
const posts: Record<HeadquartersRole, [typeof Headset, string]> = {
  AIハヤト: [Headset, '相談・要件整理'],
  業務デザイナー: [Workflow, '工程設計'],
  組織デザイナー: [Network, '人員配置'],
  接続設計担当: [Cable, '外部連携'],
  分析担当: [ChartNoAxesCombined, '運用分析'],
  ファクトチェッカー: [ScanSearch, '事実照合'],
  独立レビュー担当: [ShieldCheck, '品質・リスク管理'],
}

export function EmployeeFacts({
  employee,
  unit,
  agents,
  hayato,
  runtime: site,
  job,
  duty,
  dutyTitle = '担当範囲',
}: Pick<DirectoryProps, 'agents' | 'hayato' | 'runtime'> & {
  employee: Employee
  unit: string
  job?: boolean
  duty?: string
  dutyTitle?: string
}) {
  const { id, scope, status, agent } = employee
  const runtime = scope === 'platform' && hayato?.employeeId === id ? hayato : undefined
  const execution = agents?.find((a) => a.employeeId === id && a.state !== 'released')
  return (
    <dl>
      <dt>在籍状況</dt>
      <dd>{employeeStatus[status]}</dd>
      <dt>社員ID</dt>
      <dd>
        <code>{id}</code>
      </dd>
      <dt>{employee.entra ? '登録名' : '登録予定名'}</dt>
      <dd>{agent ? <code>{agent.name}</code> : '未設定'}</dd>
      <dt>Vivantの定義</dt>
      <dd>{agent ? `第${agent.revision}版` : '未登録'}</dd>
      {runtime?.hosted ? (
        <>
          <dt>実行先</dt>
          <dd>{site === 'azure' ? 'Microsoft Foundry' : 'ローカルの独立コンテナ'}</dd>
        </>
      ) : (
        <>
          <dt>本体での起動</dt>
          <dd>{status === 'active' && agent ? '起動可' : '起動不可'}</dd>
        </>
      )}
      <dt>Microsoft Entra Agent ID</dt>
      <dd>{employee.entra ? <code>{employee.entra.objectId}</code> : '未連携'}</dd>
      <dt>所属</dt>
      <dd>{job ? <a href={'#job/' + scope}>{unit}</a> : unit}</dd>
      {duty && (
        <>
          <dt>{dutyTitle}</dt>
          <dd>{duty}</dd>
        </>
      )}
      <dt>登録日</dt>
      <dd>
        <time dateTime={employee.createdAt}>{created.format(new Date(employee.createdAt))}</time>
      </dd>
      {runtime && (
        <>
          <dt>{runtime.hosted ? '呼び出し状態' : '専用プロセス'}</dt>
          <dd>
            <HayatoState state={runtime.state} />
          </dd>
          <HayatoRuntimeFacts runtime={runtime} />
        </>
      )}
      {execution && (
        <>
          <dt>現在の実行ID</dt>
          <dd>
            <code>{execution.id}</code>
          </dd>
        </>
      )}
      <dt>人事システム</dt>
      <dd>{employee.hrId ? 'ID登録あり' : '未連携'}</dd>
    </dl>
  )
}

export function EmployeeDirectory({
  jobs,
  previous,
  directory: all,
  group = 'employees',
  agents,
  hayato,
  runtime: site,
}: DirectoryProps & { previous: Assignment[]; group?: 'employees' | 'headquarters' }) {
  const [limit, setLimit] = useState(pageSize)
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const headquarters = group === 'headquarters'
  const title = headquarters ? '本部メンバー' : 'AI社員名簿'
  if (!all) return <p className="directory-empty">{title}の情報を取得できていません。</p>
  const directory = groupMembers(all, group)
  const linked = directory.filter((e) => e.agent && e.entra).length

  const scopes = new Map(jobs.map(({ job }) => [job.id, jobTitle(job)]))
  for (const job of previous) scopes.set(job.id, '再編前 · ' + jobTitle(job))
  function team(employee: Employee) {
    if (headquarters) return 'Vivant本部 · ' + posts[employee.role as HeadquartersRole][1]
    return scopes.get(employee.scope) ?? employee.scope
  }
  const term = query.trim().toLocaleLowerCase()
  const entries = directory.filter(
    (e) => (!status || e.status === status) && employeeMatches(e, term, team(e)),
  )
  return (
    <section className="employee-directory" data-group={group} aria-label={title}>
      <div className="directory-tools">
        <label>
          <Search aria-hidden />
          <input
            type="search"
            aria-label={
              linked
                ? '名前・職務・所属・社員ID・Hosted Agent名で検索'
                : '名前・職務・所属・社員ID・Hosted Agentの登録予定名で検索'
            }
            placeholder="名前・職務・所属・社員ID・登録名"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setLimit(pageSize)
            }}
          />
        </label>
        <select
          aria-label="社員の状態"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value)
            setLimit(pageSize)
          }}
        >
          <option value="">全状態</option>
          {Object.entries(employeeStatus).map(([value, name]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </select>
        <small role="status">
          {entries.length} / {directory.length}体
        </small>
      </div>
      <div className="directory-mapping">
        <span>
          {headquarters ? '本部メンバー' : '業務のAI社員'} 1名 <ArrowLeftRight aria-hidden /> Hosted Agent
          1件
        </span>
        <span>{linked ? `Hosted Agent ${linked}件連携済み` : 'Hosted Agent 未配備'}</span>
      </div>
      <div className="directory-list" key={JSON.stringify([status, term])}>
        {!entries.length && (
          <p className="directory-empty">
            {directory.length
              ? '条件に合うAI社員はいません。'
              : headquarters
                ? '本部メンバーの登録情報がありません。'
                : '業務が承認されると、担当のAI社員がここに表示されます。'}
          </p>
        )}
        {entries.slice(0, limit).map((employee) => {
          const { id, scope, status, name } = employee
          const unit = team(employee)
          const Icon = headquarters ? posts[employee.role as HeadquartersRole][0] : undefined
          const active =
            agents?.some((a) => a.employeeId === id && a.state !== 'released' && a.state !== 'waiting') ||
            (hayato?.employeeId === id && hayato.state === 'working')
          return (
            <details key={id} className="directory-entry" data-status={status}>
              <summary>
                <span className="employee-role">
                  {Icon && (
                    <span className="post-icon" data-quality={isQualityRole(employee.role)}>
                      <Icon aria-hidden />
                    </span>
                  )}
                  <StaffLabel name={name} role={roleTitle(employee)} />
                </span>
                <span className="employee-unit" title={unit}>
                  {unit}
                </span>
                <small>
                  社員ID <code>{id.slice(0, 8)}…</code>
                </small>
                <span className="employee-status" data-active={active}>
                  {active ? '稼働中' : employeeStatus[status]}
                </span>
                <ChevronDown aria-hidden />
              </summary>
              <EmployeeFacts
                employee={employee}
                unit={unit}
                job={!headquarters && scopes.has(scope)}
                agents={agents}
                runtime={site}
                hayato={hayato}
                duty={headquarters ? headquartersDuties[employee.role] : undefined}
              />
            </details>
          )
        })}
        {entries.length > limit && (
          <button className="directory-next" onClick={() => setLimit(limit + pageSize)}>
            次の{Math.min(entries.length - limit, pageSize)}名を表示
          </button>
        )}
      </div>
      {!headquarters && (
        <small className="directory-note">
          委託業務で編成したAI社員を表示します。処理の終了後も社員IDと定義は残ります。
        </small>
      )}
    </section>
  )
}

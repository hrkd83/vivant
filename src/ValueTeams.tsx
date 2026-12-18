import { useId, useState } from 'react'
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Hexagon, Layers3 } from 'lucide-react'
import { jobTitle } from '../server/schema'
import { boardApproved, type Work } from './overview'
import { hasBranches } from './ExecutionModels'
import { qualitySteps } from './WorkflowDiagram'
import type { ValueTeam } from './valueGroups'
import './ValueTeams.css'

type Cursor = { id: string; step: number }
const pageSize = 5

function TeamRow({
  work,
  view,
  selected,
  select,
}: {
  work: Work
  view: number
  selected?: number
  select: (cursor: Cursor) => void
}) {
  const { job, roles, label, activeStep, status } = work
  const approved = boardApproved(job)
  const flow = view === 2
  const people = view === 1 ? roles : job.steps.map((step, i) => ({ ...step, indices: [i] }))
  const checks = flow && qualitySteps(job.factCheck)
  return (
    <div className={'value-row ' + status} data-selected={selected !== undefined} data-approved={approved}>
      <a href={'#job/' + job.id} title={jobTitle(job)}>
        <span>{jobTitle(job)}</span>
        <ArrowUpRight aria-hidden />
      </a>
      <div className="value-staff" data-linear={flow && !hasBranches(job.executionPlan)}>
        {!approved && <small>設計案</small>}
        {people.length === 0 ? (
          <button aria-pressed={selected === -1} onClick={() => select({ id: job.id, step: -1 })}>
            要件を確認
          </button>
        ) : (
          people.map(({ name, role, indices }) => {
            const running = indices.includes(activeStep)
            const step = running ? activeStep : indices[0]
            const description = ['工程' + indices.map((i) => i + 1).join('・'), role, name]
              .filter(Boolean)
              .join(' ')
            return (
              <button
                key={indices[0]}
                title={description}
                aria-label={description}
                aria-pressed={selected !== undefined && indices.includes(selected)}
                className={running ? 'executing' : ''}
                onClick={() => select({ id: job.id, step })}
              >
                {flow ? <i>{step + 1}</i> : view === 0 && <Hexagon aria-hidden />}
                {name || role}
                {view !== 0 && name && <span>{role}</span>}
              </button>
            )
          })
        )}
        {checks && people.length > 0 && (
          <span className="value-checks" title={checks.map((c) => c.name + ' · ' + c.role).join('、')}>
            共通確認 {checks.length}工程
          </span>
        )}
      </div>
      <span className="phase">{label}</span>
    </div>
  )
}

export function ValueTeamPanel({
  team,
  view,
  cursor,
  select,
  initial,
}: {
  team: ValueTeam<Work>
  view: number
  cursor: Cursor
  select: (cursor: Cursor) => void
  initial: boolean
}) {
  const { group, items } = team
  const id = useId()
  const selected = items.findIndex(({ job }) => job.id === cursor.id)
  const [expanded, setExpanded] = useState(initial || selected >= 0)
  const [offset, setOffset] = useState<number>()
  if (!group) return null
  const approved = items.filter(({ job }) => boardApproved(job)).length
  const running = items.filter((w) => w.status === 'running').length
  const pages = Math.ceil(items.length / pageSize)
  const page = Math.min(pages - 1, offset ?? Math.floor(Math.max(selected, 0) / pageSize))
  const start = page * pageSize
  return (
    <section
      className="value-team"
      aria-label={group.title}
      data-value-group={group.id}
      data-selected={selected >= 0}
    >
      <button
        type="button"
        className="value-toggle"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <Layers3 aria-hidden />
        <strong>{group.title}</strong>
        <span className="value-totals">
          <span>{items.length}業務</span>
          <span>
            承認済み {approved}/{items.length}
          </span>
          <span data-active={running > 0}>実行中 {running}</span>
        </span>
        <ChevronDown aria-hidden />
      </button>
      <div id={id} hidden={!expanded} className="value-members">
        <p>{group.outcome}</p>
        {items.slice(start, start + pageSize).map((w) => (
          <TeamRow
            key={w.job.id}
            work={w}
            view={view}
            selected={cursor.id === w.job.id ? cursor.step : undefined}
            select={select}
          />
        ))}
        {pages > 1 && (
          <div className="value-pages">
            <button aria-label="前の業務" disabled={page === 0} onClick={() => setOffset(page - 1)}>
              <ChevronLeft />
            </button>
            <span aria-live="polite">
              {start + 1}–{Math.min(start + pageSize, items.length)} / {items.length}業務
            </span>
            <button aria-label="次の業務" disabled={page === pages - 1} onClick={() => setOffset(page + 1)}>
              <ChevronRight />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

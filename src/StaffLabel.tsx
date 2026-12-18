import './StaffLabel.css'

// Older plans may only have a job title.
export function StaffLabel({ name, role }: { name?: string; role: string }) {
  if (!name || name === role) return <>{role}</>
  return (
    <span className="staff-label">
      <strong>{name}</strong>
      <span>{role}</span>
    </span>
  )
}

import { Icon } from './Icon.js'

interface DisclosureToggleProps {
  expanded: boolean
  onToggle: () => void
  label: string
  count?: number | undefined
}

export function DisclosureToggle({ expanded, onToggle, label, count }: DisclosureToggleProps) {
  return (
    <button className={expanded ? 'disclosure-toggle is-expanded' : 'disclosure-toggle'} aria-expanded={expanded} onClick={onToggle}>
      <Icon name="chevron_right" size={12} className="disclosure-toggle-icon" />
      <span className="disclosure-toggle-label">{label}</span>
      {count !== undefined && (
        <span className="disclosure-toggle-count">({count})</span>
      )}
    </button>
  )
}

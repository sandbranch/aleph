import type { ReactElement } from 'react'
import { useNodeIcon } from '../contexts/NodeIconsContext.js'

/**
 * A node's icon (docs/plans/page-icons-and-covers.md): the emoji drawn before
 * its name wherever the name shows. A decoration of the name (rule §10),
 * never part of its text, so the caret never enters it and the name sorts
 * and is found without it.
 *
 * A name drawn once per row (a row, a crumb, a suggestion) reads its icon
 * with `useNodeIcon` and draws this mark itself: a name with no icon then
 * mounts nothing for it (macedotavares/aleph-backlog#1868). Null for none.
 */
export function nodeIconMark(icon: string | undefined, className?: string): ReactElement | null {
  if (icon === undefined) return null
  return (
    <span className={className === undefined ? 'node-icon' : `node-icon ${className}`} aria-hidden="true">
      {icon}
    </span>
  )
}

/** A node's icon where a name is drawn in a loop (a tab), which can't read it by a hook of its own. Nothing for a node with none. */
export function NodeIcon({ id, className }: { id: string | null | undefined; className?: string }) {
  return nodeIconMark(useNodeIcon(id), className)
}

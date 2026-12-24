// Where a node's field shows in its Properties section (docs/spec.md, In a
// block's Properties; backlog #1558): in the table, as a chip in the tray
// above it, or nowhere yet.

import type { BlockProperty } from '@aleph/shared'
import { resolveSystemVariable, nowDate } from '@aleph/shared'

/** The node's own times, which a field set by a system variable reads. */
export interface HolderTimes {
  createdAt: number
  updatedAt: number
  closedAt: number | null
}

/** A node whose times aren't read yet: its task counts as open. */
const UNREAD: HolderTimes = { createdAt: 0, updatedAt: 0, closedAt: null }

/**
 * Whether the field shows something on this node. A field the user fills
 * has a value once it holds one. A field set by a formula always shows its
 * cell. A field set by a system variable has one when the variable yields
 * something for the node: Task done has none while its task is open, nor
 * before the node's times are read.
 */
export function fieldHasValue(p: BlockProperty, holder: HolderTimes | null): boolean {
  const setBy = p.propertySetBy
  if (setBy === null) return p.values.length > 0
  if (setBy === 'formula') return true
  return resolveSystemVariable(setBy, { ...(holder ?? UNREAD), now: nowDate() }) !== null
}

type FieldPlace = 'table' | 'tray' | 'none'

/**
 * Where the field shows. A field × took off waits in the tray. A field with
 * a value, or one opened while the section is mounted (a chip clicked, a
 * value that went), is in the table. A field no tag gives any more leaves
 * once empty. A tag's required field stays in the table, where it says
 * "Required". A tag's optional field with no value waits in the tray, where
 * its chip opens it; one Aleph sets has nothing to type, so it shows
 * nowhere until it has a value.
 */
export function fieldPlace(p: BlockProperty, hasValue: boolean, opened: boolean): FieldPlace {
  if (p.hidden === true) return 'tray'
  if (p.source === 'trashed') return p.values.length > 0 ? 'table' : 'none'
  if (hasValue || opened) return 'table'
  if (p.source !== 'tag' || p.isRequired === true) return 'table'
  return p.propertySetBy === null ? 'tray' : 'none'
}

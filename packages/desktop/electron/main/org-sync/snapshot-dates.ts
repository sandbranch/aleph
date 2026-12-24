// What the snapshot carries for a Date field (docs/plans/date-display.md, part 3;
// backlog #1674): the field's Show setting, and each Date value's value string,
// so the phone labels a value as its field's cell does, in its own language.
// A field Aleph fills in from the node's own times names its variable, which
// the phone works out from the node's times (backlog #1774).

import type { PropertyDef } from '@aleph/org'
import { formatDateValue, formatPropertyName, isSnapshotSetBy, parseOrgDate, type BlockKind, type GraphSnapshot, type PrimitiveType } from '@aleph/shared'
import { fieldSetBy } from '../services/property-definitions.js'

/** A field as the snapshot lists it: a Date field adds its `dateShow`, and its `setBy` when a variable fills it in. */
export function snapshotField(def: PropertyDef, type: PrimitiveType): GraphSnapshot['fields'][string] {
  if (type !== 'date') return { name: def.name, label: formatPropertyName(def.name), type, multi: def.multi }
  const setBy = fieldSetBy(def.setBy, type)
  return {
    name: def.name,
    label: formatPropertyName(def.name),
    type,
    multi: def.multi,
    ...(def.dateShow === undefined ? {} : { dateShow: def.dateShow }),
    ...(isSnapshotSetBy(setBy) ? { setBy } : {}),
  }
}

/** A Date value's block, whose whole text is one Org stamp: its value string, to merge into the node. */
export function snapshotDate(kind: BlockKind | undefined, content: string): { date?: string } {
  const parsed = kind === undefined ? parseOrgDate(content) : null
  return parsed === null ? {} : { date: formatDateValue(parsed.value) }
}

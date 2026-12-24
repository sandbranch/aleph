// What a Trash entry keeps of what its going changed, and what its Restore
// puts back (docs/plans/restore-puts-links-back.md): the links and values a
// Delete everywhere made plain, and the row and the field a value left.

import type { AncestorEntry } from './ancestor.js'

/**
 * What a Delete everywhere made plain (`trash.unlinked`): each mention's text
 * before it, and each value's plain node, with the value's own label when it
 * had one (#1809: the plain node holds what the value showed, and the value's
 * label follows it, stored empty). No label means the value showed the
 * node's name.
 */
export interface TrashUnlinked {
  mentions: Array<{ blockId: string; before: string }>
  values: Array<{ holderId: string; plainId: string; label?: string }>
}

/** What the Trash's Restore pointed back at the node, and what it left as text. */
export interface RelinkedFromTrash {
  blockId: string
  /** The record the entry carried, which an undo writes back. */
  record: TrashUnlinked
  /** Each row put back, with its linked text and the plain text it held at the restore. */
  mentions: Array<{ blockId: string; linked: string; plain: string }>
  /** Each value pointed back at the node, and the plain node it named. */
  values: Array<{ valueId: string; holderId: string; plainId: string }>
  /**
   * Each plain node the values left with nothing naming it, taken away for
   * good with every row it owned, which the undo inserts again under its id.
   */
  taken: TakenPlainNode[]
  /** Mentions and values put back. */
  back: number
  /** Mentions and values the record names. */
  total: number
}

/** A plain node the Restore took away for good: each table's rows it owned, every column, in the order they go back. */
export interface TakenPlainNode {
  root: string
  tables: Array<[table: string, rows: Array<Record<string, string | number | null>>]>
}

/** The row and the field a value's node left for the Trash (`trash.value_from`): the field's definition, or an ad hoc key. */
export interface TrashValueFrom {
  holderId: string
  fieldId: string | null
  key: string | null
}

/** What the Trash's Restore did: a tag's join, the links it put back, and the row and field a value's entry came from. */
export interface RestoredFromTrash {
  joinedInto: string | null
  relinked: RelinkedFromTrash | null
  from: TrashValueFrom | null
}

/** What an undo of the Trash's Restore puts back. */
export interface TrashRestoreUndo {
  blockId: string
  relinked: RelinkedFromTrash | null
  from: TrashValueFrom | null
}

/** Where a value's entry came from, as the Trash shows it: the row's path, ending at the row, and the field's name now. */
export interface TrashFrom {
  ancestors: AncestorEntry[]
  /** The row's id, and the field's definition when it has one: what the window's check reads for a rename. */
  rowId: string
  fieldId: string | null
  /** The field's name, or the ad hoc key; null when the field is gone for good. */
  field: string | null
  /** False while the row is in the Trash too. */
  rowLive: boolean
}

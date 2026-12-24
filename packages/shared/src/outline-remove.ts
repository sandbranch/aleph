// A row taken away at the key (P4, docs/plans/p4-instant-row-move.md):
// Backspace on an empty row, and Cmd+Shift+Backspace and the row menu's
// Delete (backlog #1951), its rows with it where it holds any (#1958). It goes
// to the trash as the main process's delete trashes it, each row under it
// with a trash row naming it (`settleTrashHeld`), and an undo shows it again
// with its rows in the undo's first frame, from the lists the edit read.
import type { BlockWithPlacement } from './types/block.js'
import { listKey, withUnwrap, type KeyEdit, type UnwrapAhead } from './outline-edits.js'

/** A block's rows as the window shows them, whole: undefined where it holds none of them, or only some. */
export type RowsOf = (blockId: string) => readonly BlockWithPlacement[] | undefined

/**
 * A row taken away at the key: it goes to the trash, as the main process's
 * delete trashes a node nothing else holds, and for good when it is empty
 * (`takeAwayEmpty`). The rows under it go with it, at any depth, where the
 * window holds each one's rows (`rowsOf`), and their lists come back in
 * `under`, by key, for its undo. Without `rowsOf`, a row whose facts count
 * rows waits. Null when something else holds the row or a row under it
 * (another place, a tag, a value, a mention): the delete keeps such a node,
 * and files it. Null too where the window can't see every row under it: a
 * view that hides its done tasks, or a list it holds short of the row's count
 * (one it holds in part, one a view's filter keeps short).
 */
export function removeEdit(row: BlockWithPlacement, unwrap?: UnwrapAhead, rowsOf?: RowsOf): KeyEdit | null {
  const under = new Map<string, readonly BlockWithPlacement[]>()
  if (!goesWhole(row, rowsOf, under)) return null
  const made: KeyEdit = {
    edit: { ops: [{ kind: 'trash', blockId: row.block.id, placementId: row.placement.id, parentId: row.placement.parentId }] },
    lists: new Map(),
    ...(under.size > 0 ? { under } : {}),
  }
  // A wrapper it leaves empty becomes a clone of its node, read ahead.
  return unwrap === undefined ? made : withUnwrap(made, unwrap)
}

/**
 * Whether `row` goes with every row under it: nothing else holds any, no
 * view hides one from the window, and the window holds each one's rows, as
 * many as its facts count. Each list goes into `under` as it is walked.
 */
function goesWhole(row: BlockWithPlacement, rowsOf: RowsOf | undefined, under: Map<string, readonly BlockWithPlacement[]>): boolean {
  const held = (row.tags?.length ?? 0) > 0 || (row.propValueRefCount ?? 0) > 0 || row.placementCount !== 1 || row.referenceCount > 1
  if (held || row.block.view?.hideDone === true) return false
  const rows = rowsOf?.(row.block.id) ?? []
  // A row read with no count holds no rows the window can vouch for.
  if (rows.length !== (row.facts?.children ?? 0)) return false
  if (rows.length === 0) return true
  const key = listKey(row.block.id)
  if (under.has(key)) return false
  under.set(key, rows)
  return rows.every((r) => goesWhole(r, rowsOf, under))
}

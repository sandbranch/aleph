// A row whose whole text is one link, made a place of the node it links to
// as the window's blur makes it (backlog #1914). A connection's write is
// the user's own hand (CLAUDE.md rule 11), so it lands as the blur lands a
// row typed in the window: a node added, a text edited, the redo of either.
// The gate is the blur's (`useRowPointer`): one link, no code, no rows
// under it. The guards and the write are `convertToClone`'s (./clones.ts),
// which hold the row for its undo. Every row a load turns
// (`convertSoleLinkWrappers`) the blur turns too, so a relaunch or a
// rebuild finds such a row as the write left it.

import { CODE_KIND, FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { AppError, type Ctx } from './context.js'
import { convertToClone } from './clones.js'
import { soleLinkTarget } from './canonical.js'

/** Where a row of one link went: the node placed where it stood, under its parent. */
interface LinkRowPlaced {
  node: string
  parent: string
}

/**
 * The row, when its whole text is one link, made a place of the node it
 * links to as its blur makes it: where it went, or null where it stays a
 * row holding the link (a node in no other place, a day, a parent holding
 * the node already, a row with a note, a task, a tag or a field, a row in
 * another place too). Tried at each of its places outside the Library and
 * the pins, as the blur is at the one it leaves.
 */
export function placeLinkRow(ctx: Ctx, rowId: string): LinkRowPlaced | null {
  const { db } = ctx
  const row = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(rowId) as { content: string; kind: string | null } | undefined
  // A code block's code is never a link (C3).
  if (row === undefined || row.kind === CODE_KIND) return null
  const target = soleLinkTarget(row.content.trim())
  if (target === null) return null
  // A link with rows of its own under it is a row that mentions the node.
  if (statement(db, 'SELECT 1 FROM placements WHERE parent_id = ? LIMIT 1').get(rowId) !== undefined) return null
  const places = statement(db, 'SELECT id, parent_id AS parent FROM placements WHERE block_id = ? AND parent_id NOT IN (?, ?)').all(
    rowId,
    LIBRARY_BLOCK_ID,
    FAVORITES_BLOCK_ID,
  ) as Array<{ id: string; parent: string }>
  for (const { id, parent } of places) {
    try {
      return { node: convertToClone(ctx, id, target).block.id, parent }
    } catch (e) {
      // why: the blur's guards refused it here; the row stays a row holding the link.
      if (!(e instanceof AppError)) throw e
    }
  }
  return null
}

/** What a connection's write tells its app of a row `placeLinkRow` placed, or left. */
export function placedLine(rowId: string, placed: LinkRowPlaced | null): string {
  return placed === null ? `${rowId} stays a node holding its link` : `placed ${placed.node} under ${placed.parent} where ${rowId} was, and ${rowId} is gone`
}

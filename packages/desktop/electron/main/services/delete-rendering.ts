// "Delete" on one rendering of a block (O7, docs/plans/o7-home-and-library.md).
//
// Decided here, once, by the Library filing rule (./library-filing.ts):
// another place remains, a property value uses it, or text elsewhere
// mentions it → only this placement goes, and a node left with no placement
// at all is filed in the Library; otherwise it was the node's last place
// outside the Library and the node goes to the trash, tagged or not
// (2026-11-14). A node kept in the Library alone because something names it
// says so: the answer counts what names it, for the toast. A top-level
// Library row is not deleted here: see ./library-dissolve.ts.
//
// A pin goes with the node's last place (docs/plans/library-out-of-paths.md,
// §5): a node kept in the Library alone is no longer pinned, and one the pin
// alone placed is filed in the Library.

import type { DeletedRendering } from '@aleph/shared'
import { FAVORITES_BLOCK_ID } from '@aleph/shared'
import type { Ctx, WriteSteps } from './context.js'
import { deleteDecision, fileIfUnplaced, placesOutsideLibrary } from './library-filing.js'
import { removePlacement } from './placement-edits.js'
import { trashBlock } from './trash.js'
import { statement } from '../db/statements.js'
import { runSteps } from './write-line.js'
import { libraryNodeUsage } from './library-dissolve.js'
import { noteCopyTakenOut } from './template-declines.js'
import { assertFramePlaceStays } from './calendar-blocks.js'

export function deleteRendering(ctx: Ctx, placementId: string): DeletedRendering {
  // An anchor, a year or a month keeps its place (#1871), refused before any write.
  const place = statement(ctx.db, 'SELECT block_id, parent_id FROM placements WHERE id = ?').get(placementId) as
    | { block_id: string; parent_id: string | null }
    | undefined
  if (place !== undefined) assertFramePlaceStays(ctx.db, place.parent_id, place.block_id)
  const decision = deleteDecision(ctx.db, placementId)
  if (decision.outcome === 'detach') {
    const isReference = ctx.db
      .prepare('SELECT is_reference FROM placements WHERE id = ?')
      .pluck()
      .get(placementId) === 1
    removePlacement(ctx, placementId)
    const unpinned = decision.parentId === FAVORITES_BLOCK_ID ? null : unpinIfPlaceless(ctx, decision.blockId)
    fileIfUnplaced(ctx.db, decision.blockId)
    const staysNamed = decision.parentId === FAVORITES_BLOCK_ID ? null : namedInLibraryAlone(ctx, decision.blockId)
    return { kind: 'detached', isReference, unpinned, ...(staysNamed !== null ? { staysNamed } : {}) }
  }
  // A copy of a Template row you delete stays out of its node
  // (docs/plans/template-rows-you-delete.md).
  noteCopyTakenOut(ctx, decision.blockId)
  trashBlock(ctx, decision.blockId)
  return { kind: 'trashed' }
}

/** What names a node kept in the Library alone, when anything does: field values and mentions. */
function namedInLibraryAlone(ctx: Ctx, blockId: string): { values: number; mentions: number } | null {
  if (placesOutsideLibrary(ctx.db, blockId) > 0) return null
  const usage = libraryNodeUsage(ctx, blockId)
  return usage.values + usage.mentions > 0 ? { values: usage.values, mentions: usage.mentions } : null
}

/** Takes the node's pin off when it has no place outside the Library left. */
function unpinIfPlaceless(ctx: Ctx, blockId: string): { placementId: string; position: string } | null {
  if (placesOutsideLibrary(ctx.db, blockId) > 0) return null
  const pin = ctx.db
    .prepare('SELECT id, position FROM placements WHERE block_id = ? AND parent_id = ?')
    .get(blockId, FAVORITES_BLOCK_ID) as { id: string; position: string } | undefined
  if (pin === undefined) return null
  removePlacement(ctx, pin.id)
  return { placementId: pin.id, position: pin.position }
}

/**
 * A selection's Delete (the item of 2026-11-06): each rendering as
 * `deleteRendering` takes it, in one call and one transaction, so a page of
 * 1,200 rows goes in one change set and one save where 1,200 calls took ten
 * seconds. A rendering gone already (under a row trashed before it in the
 * same selection) answers null.
 */
export function deleteRenderings(ctx: Ctx, placementIds: readonly string[]): Array<DeletedRendering | null> {
  return ctx.db.transaction(() => runSteps(deleteRenderingsSteps(ctx, placementIds).steps))()
}

/**
 * `deleteRenderings` as steps, a row a step, each row in a savepoint of its
 * own (EA15b part 3, `write-line.ts`): in one go for a selection of a few
 * rows, in slices from `LONG_ROWS` on.
 */
export function deleteRenderingsSteps(ctx: Ctx, placementIds: readonly string[]): WriteSteps<Array<DeletedRendering | null>> {
  function* steps(): Generator<number, Array<DeletedRendering | null>, void> {
    const there = statement(ctx.db, 'SELECT 1 FROM placements WHERE id = ?')
    const out: Array<DeletedRendering | null> = []
    for (const id of placementIds) {
      out.push(there.get(id) === undefined ? null : ctx.db.transaction(() => deleteRendering(ctx, id))())
      yield out.length
    }
    return out
  }
  return { kind: 'delete', total: placementIds.length, steps: steps() }
}

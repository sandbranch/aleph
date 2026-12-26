// Placing a row: a placement made, removed and moved, and the check that
// keeps a block out of its own subtree
// (docs/plans/split-placements.md, seam 10).

import { randomUUID } from 'node:crypto'
import { FAVORITES_BLOCK_ID, LAST_POSITION, LIBRARY_BLOCK_ID, type Placement, now as clockNow } from '@aleph/shared'
import { PROPERTIES_BLOCK_ID, FIELDS_KIND, TEMPLATE_KIND } from '@aleph/org'
import { AppError, toPlacement, type Ctx } from './context.js'
import { requireRow, rawGet } from './sql-rows.js'
import { resolveTagForTemplateBlock, syncTagTemplate } from './tag-blocks.js'
import { fieldsParentOfPlacement, reconcileTagFields } from './typed-field-rows.js'
import { assertAnchorStays, assertFramePlaceStays, assertNotIntoCalendar, assertCalendarStays } from './calendar-blocks.js'
import { routeUnderTag, isTagBlock, isTagContainerOnTag } from './tag-routing.js'
import { positionAfterLast } from './positions.js'
import { assertNotIntoLibrary, reconcileBelow, reconcileLibraryFiling, libraryPositionAt } from './library-filing.js'
import { assertCanPlaceUnderProperties, assertCanEnterProperties, leaveProperties, ensureDefinitionRow } from './properties-anchor.js'
import { noteCopyMoved } from './template-declines.js'
import { isHeldInTrash, settleHeldNode } from './trash-held.js'
import { standsBelow } from './node-places.js'

// --- placement CRUD --------------------------------------------------------

/** What `routeUnderTag` needs to know about a block. */
function blockShape(ctx: Ctx, blockId: string): { id: string; kind: string | null; content: string } {
  const row = ctx.db.prepare('SELECT kind, content FROM blocks WHERE id = ?').get(blockId) as { kind: string | null; content: string } | undefined
  if (row === undefined) throw AppError.notFound(blockId)
  return { id: blockId, kind: row.kind, content: row.content }
}

export function createPlacement(
  ctx: Ctx,
  blockId: string,
  requestedParentId: string | null,
  requestedPosition: string,
  { isReference, placementId: givenId }: { isReference?: boolean; placementId?: string } = {},
): Placement {
  // Placed directly on a tag, a plain block goes into its Template (C2).
  const parentId = routeUnderTag(ctx, requestedParentId, blockShape(ctx, blockId))
  const atEnd = requestedPosition === LAST_POSITION || parentId !== requestedParentId
  const position = atEnd ? positionAfterLast(ctx.db, parentId ?? '') : requestedPosition
  if (parentId === PROPERTIES_BLOCK_ID) assertCanPlaceUnderProperties(ctx.db, blockId)
  assertNotIntoLibrary(null, parentId)
  assertNotIntoCalendar(ctx.db, parentId)
  // A clone dropped into its own subtree would place the block inside
  // itself, as a move or a mention there would (both refuse it): cut off
  // from every root, and a cycle every walk down the tree has to survive.
  if (parentId !== null && isInsideItself(ctx.db, blockId, parentId)) {
    throw AppError.invalidInput('a block cannot be placed inside itself')
  }
  const now = clockNow()
  const placementId = givenId ?? randomUUID()
  const reference = isReference ?? false
  // A node the trash holds, given a place outside it: a pin an undo puts back.
  const wasHeld = isHeldInTrash(ctx.db, blockId)

  ctx.db
    .prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)')
    .run(placementId, blockId, parentId, position, now, reference ? 1 : 0)
  // Pasting a definition into a tag's `Fields` as a reference binds it, as
  // dragging it there does.
  const fieldsParent = fieldsParentOfPlacement(ctx, placementId)
  if (fieldsParent !== null) reconcileTagFields(ctx, fieldsParent)

  const result: Placement = {
    id: placementId,
    blockId,
    parentId,
    position,
    createdAt: now,
    isReference: reference,
  }
  // A second place files an untagged node in the Library (./library-filing.ts).
  reconcileLibraryFiling(ctx, blockId)
  if (wasHeld) settleHeldNode(ctx, blockId, true)

  ctx.requestOrgSync()

  return result
}

/**
 * Detach a single placement of a block. Used to delete *this rendering* of
 * a clone without trashing the underlying block (which would wipe every
 * other rendering too). Frontends should call this on multi-placement
 * rows; trashBlock remains the right call when only one placement exists.
 */
export function removePlacement(ctx: Ctx, placementId: string): void {
  // Captured BEFORE the delete: afterwards there is no row to ask.
  const fieldsParent = fieldsParentOfPlacement(ctx, placementId)
  const row = ctx.db.prepare('SELECT block_id, parent_id FROM placements WHERE id = ?').get(placementId) as
    | { block_id: string; parent_id: string | null }
    | undefined
  if (row === undefined) throw AppError.notFound(placementId)
  // An anchor, a year or a month keeps its place (#1871), before any write.
  assertFramePlaceStays(ctx.db, row.parent_id, row.block_id)
  // A Library entry is the rule's to add and remove; the rule would put it
  // straight back. Deleting a Library row is `dissolveLibraryNode`.
  if (row.parent_id === LIBRARY_BLOCK_ID) {
    throw AppError.invalidInput('A Library entry is not removed on its own.')
  }
  ctx.db.prepare('DELETE FROM placements WHERE id = ?').run(placementId)
  // Deleting the row inside a tag's `Fields` container IS unbinding the
  // property from the tag. No separate "remove from schema" command.
  if (fieldsParent !== null) reconcileTagFields(ctx, fieldsParent)
  // One place fewer: an untagged node down to one place leaves the Library.
  reconcileLibraryFiling(ctx, row.block_id)
  // A pin is no place: taken off, its node may go with its rows into the trash.
  if (row.parent_id === FAVORITES_BLOCK_ID) settleHeldNode(ctx, row.block_id, false)

  ctx.requestOrgSync()
}

/**
 * Is `parentId` the block itself, or somewhere below it? Walks up from the
 * parent through every placement, since a cloned block has more than one
 * way to the root and any of them can lead back to `blockId`, and from a
 * node with no row of its own through the fields that hold it: a row placed
 * under a value its own subtree holds closes a ring through that field
 * (backlog #1981, `standsBelow`).
 */
export function isInsideItself(db: Ctx['db'], blockId: string, parentId: string): boolean {
  return standsBelow(db, parentId, blockId)
}

interface PlacedAt {
  block_id: string
  parent_id: string | null
}

/**
 * Moved directly onto a tag, a plain block goes into its Template (C2).
 * A row of the tag's own Fields or Template is refused (Shift+Tab out of
 * either rings): a tag holds its configuration alone, and out of Template
 * the row would only go back to its end
 * (docs/plans/tag-page-config-only.md). Any Fields or Template on the
 * tag, as the window reads a row (`configRowOf`): from a second one the
 * move went through, into the first (backlog #155).
 */
function assertTagRowsStay(ctx: Ctx, before: PlacedAt, requestedParentId: string | null): void {
  if (
    requestedParentId !== null &&
    before.parent_id !== requestedParentId &&
    before.parent_id !== null &&
    isTagBlock(ctx, requestedParentId) &&
    isTagContainerOnTag(ctx, before.parent_id, [FIELDS_KIND, TEMPLATE_KIND], requestedParentId)
  ) {
    throw AppError.invalidInput('A tag’s rows stay in its Fields or Template.')
  }
  // And a tag's Fields and Template stay on it.
  if (before.parent_id !== requestedParentId && isTagContainerOnTag(ctx, before.block_id, [FIELDS_KIND, TEMPLATE_KIND])) {
    throw AppError.invalidInput('A tag’s Fields and Template stay on it.')
  }
}

/**
 * Out of the Library (to Home), or under a parent that is gone: where the
 * node sits changed, so does whether it is filed; and under a new parent,
 * what stands under it may have changed whether it is live (#2001).
 */
function refileMoved(ctx: Ctx, before: PlacedAt, newParentId: string | null): void {
  if (before.parent_id === newParentId) reconcileLibraryFiling(ctx, before.block_id)
  else reconcileBelow(ctx, [before.block_id])
}

/** Where a move lands, once the tag and the Library have had their say; refused when it would cut a block off. */
function moveTarget(
  ctx: Ctx,
  before: PlacedAt,
  want: { requestedParentId: string | null; requestedPosition: string; restoringLibrary: boolean },
): { newParentId: string | null; newPosition: string } {
  const { requestedParentId, requestedPosition, restoringLibrary } = want
  const newParentId = before.parent_id === requestedParentId ? requestedParentId : routeUnderTag(ctx, requestedParentId, blockShape(ctx, before.block_id))
  if (newParentId !== null && isInsideItself(ctx.db, before.block_id, newParentId)) {
    // A block placed under itself or one of its descendants is cut off from
    // every root: nothing reaches it again, and the org file can't write it.
    throw AppError.invalidInput('A block cannot move inside itself.')
  }
  if (!restoringLibrary) assertNotIntoLibrary(before.parent_id, newParentId)
  assertNotIntoCalendar(ctx.db, newParentId) // rows go in a day, never straight under the Calendar, a year or a month
  // The Library keeps its pages in the order they were made (EA12): a page
  // goes back where it was when that keeps the order, else to its
  // creation's place, and none is moved within it.
  if (before.parent_id === LIBRARY_BLOCK_ID && newParentId === LIBRARY_BLOCK_ID && !restoringLibrary) {
    throw AppError.invalidInput('The Library keeps its pages in the order they were made.')
  }
  const newPosition =
    newParentId === LIBRARY_BLOCK_ID
      ? libraryPositionAt(ctx.db, before.block_id, requestedPosition)
      : newParentId === requestedParentId && requestedPosition !== LAST_POSITION
        ? requestedPosition
        : positionAfterLast(ctx.db, newParentId ?? '')
  return { newParentId, newPosition }
}

/** The placement as stored. */
function readPlacement(ctx: Ctx, placementId: string): Placement {
  const row = requireRow(rawGet(ctx.db, 'SELECT id, block_id, parent_id, position, created_at, is_reference FROM placements WHERE id = ?', placementId)) as [
    string,
    string,
    string | null,
    string,
    number,
    number,
  ]

  return toPlacement({
    id: row[0],
    block_id: row[1],
    parent_id: row[2],
    position: row[3],
    created_at: row[4],
    is_reference: row[5],
  })
}

/** A move into a tag block's subtree pushes the template out to every tagged block. */
function syncTemplateAbove(ctx: Ctx, newParentId: string): void {
  // Template broadcast: if the move puts the block inside a tag block's
  // subtree, push the resulting template state out to every existing tagged
  // block. Same hook as createBlock — keeps tagged nodes in sync with the
  // canonical template. A failure to resolve the tag is not fatal: the move
  // itself already succeeded.
  let resolved: [string, string] | null
  try {
    resolved = resolveTagForTemplateBlock(ctx, newParentId)
  } catch {
    resolved = null // why: as createBlock reads it: an error walking the chain leaves the templates alone.
  }
  if (resolved !== null) syncTagTemplate(ctx, resolved[1], clockNow())
}

export function movePlacement(
  ctx: Ctx,
  placementId: string,
  requestedParentId: string | null,
  requestedPosition: string,
  /**
   * Set only by undo of a move that brought a plain block INTO Properties
   * (a Shift+Tab out of a definition's subtree). Taking a definition out is
   * refused otherwise; this is the one case where the block is going back
   * to being what it was.
   */
  undoingPromotion = false,
  /**
   * Set only by undo of a move that took a row OUT of the Library (an orphan
   * moved to Home): putting it back is the one move into the Library.
   */
  restoringLibrary = false,
): Placement {
  // Both ends matter: dragging a definition OUT of a Fields container
  // unbinds it, dragging one IN binds it, and reordering inside one changes
  // the schema's column order.
  const fromFields = fieldsParentOfPlacement(ctx, placementId)
  // Entering or leaving the Properties anchor changes what the block IS
  // (./properties-anchor.ts). Both checks run before the move is written.
  const before = ctx.db.prepare('SELECT block_id, parent_id FROM placements WHERE id = ?').get(placementId) as
    | { block_id: string; parent_id: string | null }
    | undefined
  if (before === undefined) throw AppError.notFound(placementId)
  assertAnchorStays(before.block_id) // an anchor stays where it is (#1871)
  assertCalendarStays(ctx.db, before.parent_id, before.block_id) // a year, a month or a day stays at its date (#1308), before any write
  assertTagRowsStay(ctx, before, requestedParentId)
  const { newParentId, newPosition } = moveTarget(ctx, before, { requestedParentId, requestedPosition, restoringLibrary })
  const entering = newParentId === PROPERTIES_BLOCK_ID && before.parent_id !== PROPERTIES_BLOCK_ID
  const leaving = before.parent_id === PROPERTIES_BLOCK_ID && newParentId !== PROPERTIES_BLOCK_ID
  if (entering) assertCanEnterProperties(ctx.db, before.block_id, placementId)
  if (leaving) leaveProperties(ctx.db, before.block_id, undoingPromotion)

  // A tagged node or a clone moved out was filed again by the rule; the
  // row coming back takes that entry's place.
  if (restoringLibrary && newParentId === LIBRARY_BLOCK_ID) {
    ctx.db.prepare('DELETE FROM placements WHERE block_id = ? AND parent_id = ? AND id != ?').run(before.block_id, LIBRARY_BLOCK_ID, placementId)
  }
  const rows = ctx.db.prepare('UPDATE placements SET parent_id = ?, position = ? WHERE id = ?').run(newParentId, newPosition, placementId).changes

  if (rows === 0) {
    throw AppError.notFound(placementId)
  }
  if (entering) ensureDefinitionRow(ctx.db, before.block_id, clockNow())
  if (!restoringLibrary) refileMoved(ctx, before, newParentId)
  const toFields = fieldsParentOfPlacement(ctx, placementId)
  if (fromFields !== null) reconcileTagFields(ctx, fromFields)
  if (toFields !== null && toFields !== fromFields) reconcileTagFields(ctx, toFields)

  const placement = readPlacement(ctx, placementId)

  // A Template row's copy moved out of the node it came with stays out of
  // it; moved into one, that node takes it again
  // (docs/plans/template-rows-you-delete.md).
  if (before.parent_id !== newParentId) noteCopyMoved(ctx, before.block_id, before.parent_id, newParentId)

  if (newParentId !== null) syncTemplateAbove(ctx, newParentId)

  ctx.requestOrgSync()

  return placement
}

// Clones and wrappers: a row whose whole text links to a node made a
// placement of it and back, the bare rows a trash restores, and the
// wrappers a node keeps (docs/plans/split-placements.md, seam 11).

import { randomUUID } from 'node:crypto'
import {
  newBlockId,
  LIBRARY_BLOCK_ID,
  generateNKeysBetween,
  CODE_KIND,
  formatOrgLink,
  labelOf,
  type ConvertedToClone,
  type BlockWithPlacement,
  present,
  now as clockNow,
} from '@aleph/shared'
import { PROPERTIES_BLOCK_ID, flattenOrgLabel } from '@aleph/org'
import { AppError, blockOfColumns, toBlock, type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { countOr, rawGet, pluckGet, requireRow } from './sql-rows.js'
import { isInsideItself } from './placement-edits.js'
import { otherPlaces, countBlockMentions, batchUnlistedPlacements, isClonePlacement } from './complete-rows.js'
import { resolveCanonicalTarget, soleLinkTarget } from './canonical.js'
import { reconcileTagFields } from './typed-field-rows.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { takeAwayForGood } from './taken-rows.js'
import { placesOutsideLibrary, livenessOf, reconcileLibraryFiling } from './library-filing.js'
import { fieldCount } from './node-places.js'
import { bareRow, bareRowButTrashed } from './removed-rows.js'

// --- clone conversion ------------------------------------------------------

/**
 * The guards on what the row holds beyond its link, which the conversion
 * would take away with the row: a note, a task, a tag or a field. A throw
 * leaves it a block holding the link.
 */
function refuseRowHoldingMore(ctx: Ctx, containerBlockId: string): void {
  // The conversion trashes the row, and a row with a note (O6) would take
  // its note with it. It stays a block holding the link, as 1c's rows do.
  const containerNote = rawGet(ctx.db, 'SELECT note FROM blocks WHERE id = ?', containerBlockId) as [string] | undefined
  if (containerNote !== undefined && containerNote[0] !== '') {
    throw AppError.invalidInput('a row with a note stays a block of its own')
  }
  // So does a task (O8): "TODO @Plato" is a task that links to Plato.
  const containerTask = rawGet(ctx.db, 'SELECT task_state FROM blocks WHERE id = ?', containerBlockId) as [string | null] | undefined
  if (containerTask !== undefined && containerTask[0] !== null) {
    throw AppError.invalidInput('a task stays a block of its own')
  }
  // And so does a row with a tag or a field: "#colega @Anwar" carries more
  // than its link, which the conversion would take away with the row.
  const containerCarries = pluckGet<number>(
    ctx.db,
    'SELECT EXISTS (SELECT 1 FROM block_tags WHERE block_id = ? AND implied = 0) OR EXISTS (SELECT 1 FROM block_properties WHERE block_id = ?)',
    containerBlockId,
    containerBlockId,
  )
  if (containerCarries === 1) {
    throw AppError.invalidInput('a row with a tag or a field stays a block of its own')
  }
}

/**
 * The block a row whose whole text links to `requestedBlockId` would become
 * a placement of, or a throw when it stays a row holding the link. The
 * guards every conversion shares: the blur's (`convertToClone`) and the
 * load's (`convertSoleLinkWrappers`, ../org-sync/sole-link-wrappers.ts).
 * Every caller treats a throw as "leave the row as a link".
 */
export function cloneTarget(ctx: Ctx, parentId: string | null, containerBlockId: string, requestedBlockId: string): string {
  // A row under Properties is a definition; turning it into a clone of
  // something else would trash the definition and put a non-definition in
  // its place (./properties-anchor.ts).
  if (parentId === PROPERTIES_BLOCK_ID) {
    throw AppError.invalidInput('A property cannot be turned into a clone.')
  }

  // 1. Check referenced block exists and is not trashed.
  const refExists = countOr(ctx.db, 0, 'SELECT COUNT(*) FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', requestedBlockId) > 0
  if (!refExists) {
    throw AppError.notFound(requestedBlockId)
  }

  // 1b. A placement names an identity. The link that got us here may point at
  // a wrapper — a block that is itself nothing but a link — in which case the
  // placement has to be of the block behind it, or the row becomes a clone of
  // a clone. Collapsing onto the container itself is the degenerate version of
  // the same mistake and is refused outright. See ./canonical.ts.
  const referencedBlockId = resolveCanonicalTarget(ctx.db, requestedBlockId)
  if (referencedBlockId === containerBlockId) {
    throw AppError.invalidInput('a block cannot be a clone of itself')
  }

  // 1c. A date is linked. It is never cloned: the day under Calendar is the
  // one original, and a row that mentions it stays a row holding the link. Every
  // caller treats the throw as "leave the row as a link"; the serializer
  // gives such a row a drawer so a reload keeps it one. See
  // ./calendar-blocks.ts.
  if (isCalendarBlock(ctx.db, referencedBlockId)) {
    throw AppError.invalidInput('a calendar date can only be linked')
  }

  refuseRowHoldingMore(ctx, containerBlockId)

  // 1e. A mention of the row's own ancestor, the parent it sits under
  // included, would place that block inside itself: cut off from every
  // root, as a move into itself would be (`movePlacement` refuses it the
  // same way). The row stays a block holding the link, as 1c's rows do.
  if (parentId !== null && isInsideItself(ctx.db, referencedBlockId, parentId)) {
    throw AppError.invalidInput('a block cannot be placed inside itself')
  }

  // 1f. A link alone on its row whose node has no other place is a link,
  // and stays one: it becomes a placement of the node only once the node is
  // in a second place, as a clone (your words of 2026-11-19: "i don't want it
  // to look and behave *like* a link. i want it to *be* a link!",
  // docs/plans/exact-clones.md, decision 9). A row, a field and a link alone
  // on another row count; this row doesn't.
  if (otherPlaces(ctx, containerBlockId, referencedBlockId) === 0) {
    throw AppError.invalidInput('a link to a node in no other place stays a link')
  }

  // 2. The one collision to look for: the container's parent already holds a
  // placement of the ref (e.g. linking to a search node that already lives
  // in Today from another block in Today), which `UNIQUE(block_id,
  // parent_id)` would refuse. (The other, a second Library placement, went
  // with the Library filing itself: ./library-filing.ts.)
  // SQLite's `IS` matches NULL = NULL, mirroring the unique index's
  // semantics over a nullable parent_id. Null for orphan/root parents.
  const existingAtParent = rawGet(
    ctx.db,
    'SELECT id, position, created_at FROM placements WHERE block_id = ? AND parent_id IS ?',
    referencedBlockId,
    parentId,
  ) as [string, string, number] | undefined

  // It is refused. Reusing the existing placement folded the new row into
  // the old one and trashed it: an @-mention typed in a day that already
  // held the block vanished on Enter (TASKS.md, 2026-09-24). A block can be
  // placed under a parent only once, so the row stays what the user typed —
  // a block whose content is the link, which renders as the same pill — and
  // the serializer gives it a drawer so a reload keeps it a block of its own.
  // Every caller treats a throw as "leave the row as a link".
  if (existingAtParent !== undefined) {
    throw AppError.invalidInput('the referenced block is already placed under this parent')
  }

  // A row at the Library's top level cannot become a placement there: the
  // Library files itself (./library-filing.ts). It stays a link row.
  if (parentId === LIBRARY_BLOCK_ID) {
    throw AppError.invalidInput('The Library files itself.')
  }

  return referencedBlockId
}

/**
 * The wrappers this session made from a node's own place, wrapper to node: a
 * row typed beside the node's own row, or a row Tabbed under it
 * (`reifyPlacementToWrapper`). Brought back to the node's link alone, such a
 * row is the node's own placement again, written `[[id:…]]` as Emacs reads
 * it, where any other row holding a link alone is a row made with @
 * (`[[ref:…]]`). The kind decides where an untagged node lives once that
 * row is its one place: a row you typed is its home, one made with @ leaves
 * it in the Library (docs/plans/exact-clones.md, revised 2026-11-19). The
 * index holds only the kind, which the file writes, so the kept index still
 * equals a rebuild.
 */
const ownWrappers = new WeakMap<Ctx['db'], Map<string, string>>()

/**
 * Run `fn` with the wrappers made from a node's own place kept as they are,
 * whatever it does to them: a preview of an edit that rolls its writes back
 * (./outline-edit.ts) keeps this memory of them too.
 */
export function keepingOwnWrappers<T>(ctx: Ctx, fn: () => T): T {
  const before = ownWrappers.get(ctx.db)
  const copy = before === undefined ? undefined : new Map(before)
  try {
    return fn()
  } finally {
    if (copy === undefined) ownWrappers.delete(ctx.db)
    else ownWrappers.set(ctx.db, copy)
  }
}

/**
 * The rows under a row that are in the trash, moved out to where it stands:
 * after it under its parent, in their order, each keeping its trash. A pill
 * row whose last row you deleted (a wrapper, `reifyPlacementToWrapper`)
 * then goes for good as it turns back, and the Trash lists the row you
 * deleted alone, where it was "Marcos Alves" with the row inside it, two
 * entries for a node you never deleted (your Inbox, 2026-11-15). Restored,
 * a row comes back beside the pill. Returns what its undo puts back.
 */
export function moveTrashedRowsOut(ctx: Ctx, blockId: string, parentId: string, position: string): Array<{ placementId: string; position: string }> {
  const rows = statement(
    ctx.db,
    'SELECT id, position FROM placements WHERE parent_id = ? AND block_id IN (SELECT block_id FROM trash) ORDER BY position, rowid',
  ).all(blockId) as Array<{ id: string; position: string }>
  if (rows.length === 0) return []
  const next = pluckGet<string>(ctx.db, 'SELECT position FROM placements WHERE parent_id = ? AND position > ? ORDER BY position LIMIT 1', parentId, position)
  const keys = generateNKeysBetween(position, next ?? null, rows.length)
  const move = statement(ctx.db, 'UPDATE placements SET parent_id = ?, position = ? WHERE id = ?')
  rows.forEach((r, i) => move.run(parentId, present(keys[i]), r.id))
  return rows.map((r) => ({ placementId: r.id, position: r.position }))
}

/** The container of a conversion goes (step 3 of `convertToClone`); the row it was, when it left for good. */
function removeContainer(
  ctx: Ctx,
  containerPlacementId: string,
  containerBlockId: string,
  at: { parentId: string | null; position: string; now: number },
): ReturnType<typeof bareRow> {
  let removed = bareRow(ctx, containerPlacementId)
  if (removed === null && at.parentId !== null && bareRowButTrashed(ctx, containerPlacementId) !== null) {
    const held = moveTrashedRowsOut(ctx, containerBlockId, at.parentId, at.position)
    removed = bareRow(ctx, containerPlacementId)
    if (removed !== null) removed.held = held
  }
  if (removed !== null) {
    // Held whole for its undo, every column (backlog #156).
    takeAwayForGood(ctx, containerBlockId, removed.held ?? [], 'swapped')
  } else {
    ctx.db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(containerBlockId, at.now)
  }
  return removed
}

export function convertToClone(
  ctx: Ctx,
  containerPlacementId: string,
  requestedBlockId: string,
  // Whether the new placement is a reference (`[[ref:…]]`), as an @-mention
  // makes it. The undo of a wrapper passes what the place was before, so a
  // node's own placement comes back as its own (`[[id:…]]`); left out, a
  // wrapper made from the node's own place comes back as its own too. The
  // kind decides filing once it is the node's one place: a row made with @
  // keeps an untagged node in the Library (docs/plans/exact-clones.md,
  // revised 2026-11-19).
  asReference?: boolean,
  /** The new placement's id and its time, when the window made them (P4). */
  given: { placementId?: string; at?: number } = {},
): ConvertedToClone {
  const now = given.at ?? clockNow()

  // 1. Read the container placement to get parent_id, position, and container block_id.
  const containerRow = rawGet(ctx.db, 'SELECT parent_id, position, block_id FROM placements WHERE id = ?', containerPlacementId) as
    | [string | null, string, string]
    | undefined
  if (containerRow === undefined) {
    throw AppError.notFound(containerPlacementId)
  }
  const parentId = containerRow[0]
  const position = containerRow[1]
  const containerBlockId = containerRow[2]
  // The container goes below, every place of it with it: one
  // that stands elsewhere too (a wrapper cloned, a row made one link) stays
  // as it is, where this row's gesture would change those places as well.
  if (placesOutsideLibrary(ctx.db, containerBlockId, livenessOf(ctx.db), containerPlacementId, false) > 0) {
    throw AppError.invalidInput('the block stands elsewhere too, and stays as it is')
  }
  const referencedBlockId = cloneTarget(ctx, parentId, containerBlockId, requestedBlockId)
  const ownOf = ownWrappers.get(ctx.db)
  const wasOwn = ownOf?.get(containerBlockId) === referencedBlockId
  ownOf?.delete(containerBlockId)
  asReference ??= !wasOwn

  // 2. Insert a placement at the container's slot. New placements created
  // here are *references* (is_reference=1) — the user @-mentioned the
  // canonical somewhere it didn't already live, and adding children at this
  // location should reify it locally rather than propagating to the
  // canonical's children list. The undo of a wrapper says otherwise when
  // the place was the node's own (`asReference`).
  const newPlacementId = given.placementId ?? randomUUID()
  ctx.db
    .prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)')
    .run(newPlacementId, referencedBlockId, parentId, position, now, asReference ? 1 : 0)
  const resolvedPosition = position
  const resolvedCreatedAt = now

  // 3. The container goes: for good when it holds nothing but its link and
  // this place, so the Trash lists only what you deleted (your answer of
  // 2026-10-28); to the trash otherwise, where an undo finds it.
  const removed = removeContainer(ctx, containerPlacementId, containerBlockId, { parentId, position, now })
  // A clone of a definition landing in a tag's `Fields` binds it.
  if (parentId !== null) reconcileTagFields(ctx, parentId)
  // A new place: the rule files the block when it now has two, or keeps it
  // filed when its one place was made with @.
  reconcileLibraryFiling(ctx, referencedBlockId)
  const resolvedIsReference = countOr(ctx.db, 0, 'SELECT is_reference FROM placements WHERE id = ?', newPlacementId) === 1

  // 4. Org sync.
  ctx.requestOrgSync()

  // 5. Return new BlockWithPlacement.
  const placementCount = countOr(ctx.db, 1, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', referencedBlockId)
  const propValueRefs = fieldCount(ctx.db, referencedBlockId)

  const block = blockOfColumns(requireRow(rawGet(ctx.db, 'SELECT id, content, type, created_at, updated_at, kind FROM blocks WHERE id = ?', referencedBlockId)))

  const mentionsCount = countBlockMentions(ctx, referencedBlockId)
  return {
    block,
    placement: {
      id: newPlacementId,
      blockId: referencedBlockId,
      parentId,
      position: resolvedPosition,
      createdAt: resolvedCreatedAt,
      isReference: resolvedIsReference,
    },
    placementCount,
    propValueRefCount: propValueRefs,
    referenceCount: placementCount + propValueRefs + mentionsCount - (batchUnlistedPlacements(ctx, [referencedBlockId]).get(referencedBlockId) ?? 0),
    isClone: isClonePlacement(ctx, newPlacementId),
    tags: [],
    ancestors: [],
    removed,
  }
}

/** The row `reifyPlacementToWrapper` hands back as it is, when the block behind it is a wrapper already. */
function unchangedWrapper(w: {
  canonicalId: string
  canonicalContent: string
  placementId: string
  parentId: string | null
  position: string
  isReference: boolean
  now: number
}): BlockWithPlacement {
  return {
    block: toBlock({
      id: w.canonicalId,
      content: w.canonicalContent,
      type: null,
      kind: null,
      created_at: w.now,
      updated_at: w.now,
      template_tag: null,
    }),
    placement: {
      id: w.placementId,
      blockId: w.canonicalId,
      parentId: w.parentId,
      position: w.position,
      createdAt: w.now,
      isReference: w.isReference,
    },
    placementCount: 1,
    propValueRefCount: 0,
    referenceCount: 1,
    tags: [],
    ancestors: [],
  }
}

/**
 * Reify a placement of canonical X into a local wrapper block W with content
 * `[[id:X][label]]`. The placement row is updated in place (block_id swaps
 * from X to W), so React `placement.id`-keyed children stay mounted and the
 * move target for any concurrent operation remains valid.
 *
 * Use case: the user is about to add a child under what is currently a
 * placement of X. Without reification, the new child would attach to canonical
 * X and propagate to every placement. With reification, the local row becomes
 * an independent block W whose only content is a link to X; the child becomes
 * W's local child.
 *
 * Inverse: `convertToClone(W.placement, X)` — collapses the empty
 * wrapper back into a placement of X. The history layer uses this for undo.
 */
export function reifyPlacementToWrapper(
  ctx: Ctx,
  placementId: string,
  /**
   * The wrapper's id and the time it is made, when the window made them: a
   * Tab at the key shows the wrapper before the main process answers (P4).
   */
  given: { wrapperId?: string; at?: number } = {},
): BlockWithPlacement {
  const now = given.at ?? clockNow()

  // 1. Read placement coords and the canonical block it currently points at.
  // Preserve is_reference across the swap — the row is still semantically a
  // reference placement, just pointing at a wrapper now instead of canonical.
  const placementRow = rawGet(ctx.db, 'SELECT parent_id, position, block_id, is_reference FROM placements WHERE id = ?', placementId) as
    | [string | null, string, string, number]
    | undefined
  if (placementRow === undefined) {
    throw AppError.notFound(placementId)
  }
  const parentId = placementRow[0]
  const position = placementRow[1]
  const canonicalId = placementRow[2]
  const isReference = placementRow[3] !== 0
  if (parentId === LIBRARY_BLOCK_ID) {
    throw AppError.invalidInput('The Library files itself.')
  }

  // 2. Read canonical content so we can derive the wrapper's label
  // server-side. Deriving here (not from the client) avoids label drift
  // when the canonical was renamed in a different render pass.
  const canonical = rawGet(ctx.db, 'SELECT content, kind FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', canonicalId) as
    | [string, string | null]
    | undefined
  if (canonical === undefined) {
    throw AppError.notFound(canonicalId)
  }
  const [canonicalContent, canonicalKind] = canonical

  // Already a wrapper. Its children are already local, so there is nothing to
  // make local; minting a second wrapper around it would produce a wrapper of
  // a wrapper and strand the children on the inner one. Hand the row back as
  // it is. See ./canonical.ts.
  if (canonicalKind !== CODE_KIND && soleLinkTarget(canonicalContent) !== null) {
    return unchangedWrapper({ canonicalId, canonicalContent, placementId, parentId, position, isReference, now })
  }

  const label = labelOf(canonicalContent, canonicalKind, flattenOrgLabel)
  const wrapperContent = formatOrgLink(canonicalId, label)

  // 3. Insert the wrapper block W. created_at and updated_at are the same
  // instant, so `now` is bound twice.
  const wrapperId = given.wrapperId ?? newBlockId(now)
  ctx.db
    .prepare('INSERT INTO blocks (id, content, type, kind, created_at, updated_at) ' + 'VALUES (?, ?, NULL, NULL, ?, ?)')
    .run(wrapperId, wrapperContent, now, now)

  // 4. Swap the placement to point at W. UPDATE (not delete+insert) preserves
  // the placement id so any in-flight UI keyed on `placement.id` is stable.
  // No UNIQUE(block_id, parent_id) collision risk: W is brand new with no
  // other placements.
  ctx.db.prepare('UPDATE placements SET block_id = ? WHERE id = ?').run(wrapperId, placementId)
  if (!isReference) {
    let own = ownWrappers.get(ctx.db)
    if (own === undefined) ownWrappers.set(ctx.db, (own = new Map<string, string>()))
    own.set(wrapperId, canonicalId)
  }
  // The wrapper stands for the canonical, so its places are unchanged; asked
  // anyway, since the canonical lost a placement of its own.
  reconcileLibraryFiling(ctx, canonicalId)

  // 5. Org sync.
  ctx.requestOrgSync()

  // 6. Return the wrapper as a BlockWithPlacement so the caller can drop it
  // straight into its children-override cache without a re-query.
  const blockRow = requireRow(rawGet(ctx.db, 'SELECT id, content, type, created_at, updated_at, kind FROM blocks WHERE id = ?', wrapperId))

  return {
    block: blockOfColumns(blockRow),
    placement: {
      id: placementId,
      blockId: wrapperId,
      parentId,
      position,
      createdAt: now,
      isReference,
    },
    placementCount: 1,
    propValueRefCount: 0,
    // The wrapper itself isn't referenced from anywhere yet; it just
    // contains a link to X. Reference count therefore matches a fresh
    // single-placement block — the link inside it does not count as a
    // backlink to W.
    referenceCount: 1,
    tags: [],
    ancestors: [],
  }
}

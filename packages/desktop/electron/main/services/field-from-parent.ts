// A field filled from the row above (docs/plans/field-from-parent.md): a
// field switched on in its settings (`:FROM_PARENT: t`) that comes to a row
// with a tag, empty, takes the value of the row it stands under, once. A
// #tarefa written under a meeting whose projecto is CardAvantaj starts with
// projecto CardAvantaj; one written on Command Center's page, a node tasks
// name as their projecto, starts with Command Center. A value is never
// overwritten, and a field × took off the row takes nothing. It runs before
// the tag's defaults (FD4), which fill what is still empty.
//
// A row a gesture puts under a new parent fills the same way (your answer of
// 2026-11-15): a Tab, a drop, a merge's rows, Move to…, a cut's rows pasted
// back in, a node pasted as a clone. Its values' ids are made from a token
// the move carries (`fillValueId`), so its undo names what to take away
// before the window hears the answer, and a redo writes the same values
// again. An undo's move back fills nothing.

import { createHash } from 'node:crypto'
import { newBlockId, picksNodes, readValuesMode, type MoveFill, type Placement, type PrimitiveType, present, now as clockNow } from '@aleph/shared'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, OPTIONS_KIND } from '@aleph/org'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { addPropertyValue } from './block-properties.js'
import { takeValueBack } from './value-removal.js'
import { effectiveFieldIds } from './tag-lineage.js'
import { fieldRowId } from './tag-fields.js'
import { movePlacement } from './placement-edits.js'
import { stripOrgLinks } from './org-links.js'

const PLUCK = { pluck: true }

/** The values `tag` brings to `blockId` from the rows it stands under; their ids. */
export function fillFromParent(ctx: Ctx, blockId: string, tag: string): string[] {
  const { db } = ctx
  const fields = switchedOn(ctx, effectiveFieldIds(db, tag))
  if (fields.length === 0) return []
  const parents = statement(
    db,
    `SELECT p.parent_id FROM placements p WHERE p.block_id = ? AND p.parent_id IS NOT NULL
       AND p.parent_id NOT IN (?, ?) AND p.parent_id NOT IN (SELECT block_id FROM trash) ORDER BY p.rowid`,
    PLUCK,
  ).all(blockId, LIBRARY_BLOCK_ID, FAVORITES_BLOCK_ID) as string[]
  const written: string[] = []
  for (const propertyId of fields) {
    if (!empty(ctx, blockId, propertyId)) continue
    for (const parentId of parents) {
      const ids = fillFrom(ctx, blockId, propertyId, parentId)
      if (ids.length === 0) continue
      written.push(...ids)
      break
    }
  }
  return written
}

/**
 * A row a gesture put under `parentId`: each empty field its tags bring
 * that is switched on takes that parent's values, or the parent itself when
 * it is a value the field takes, the values' ids made from `token`. The ids
 * written.
 */
export function fillOnMove(ctx: Ctx, blockId: string, parentId: string | null, token: string): string[] {
  const { db } = ctx
  if (parentId === null || parentId === LIBRARY_BLOCK_ID || parentId === FAVORITES_BLOCK_ID) return []
  if (statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', PLUCK).get(parentId) !== undefined) return []
  const tags = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ?', PLUCK).all(blockId) as string[]
  if (tags.length === 0) return []
  const written: string[] = []
  for (const propertyId of switchedOn(ctx, tags.flatMap((tag) => effectiveFieldIds(db, tag)))) {
    if (!empty(ctx, blockId, propertyId)) continue
    written.push(...fillFrom(ctx, blockId, propertyId, parentId, (i, kind) => fillValueId(token, blockId, propertyId, i, kind)))
  }
  return written
}

/**
 * An undo's move back: the values the move with `token` filled taken away,
 * with the nodes it copied for them (`takeValueBack`), the field's others
 * left. A field the move didn't fill holds none of them.
 */
export function unfillOnMove(ctx: Ctx, blockId: string, token: string): void {
  const values = statement(
    ctx.db,
    `SELECT v.id AS id, bp.property_id AS propertyId FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
      WHERE bp.block_id = ? ORDER BY bp.property_id, v.position`,
  ).all(blockId) as Array<{ id: string; propertyId: string }>
  const count = new Map<string, number>()
  for (const v of values) count.set(v.propertyId, (count.get(v.propertyId) ?? 0) + 1)
  for (const v of values) {
    const n = present(count.get(v.propertyId))
    for (let i = 0; i < n; i++) {
      if (v.id !== fillValueId(token, blockId, v.propertyId, i, 'value')) continue
      takeValueBack(ctx, v.id)
      break
    }
  }
}

/**
 * A move made the main process's way (`move_placement`), with its fill or
 * its fill taken away, in one transaction: `fill` on a gesture's move,
 * `unfill` on an undo's move back. A move within one parent fills nothing.
 */
export function moveFilling(
  ctx: Ctx,
  placementId: string,
  parentId: string | null,
  position: string,
  undoingPromotion: boolean,
  restoringLibrary: boolean,
  fill: MoveFill,
): Placement {
  return ctx.db.transaction((): Placement => {
    const before = statement(ctx.db, 'SELECT block_id, parent_id FROM placements WHERE id = ?').get(placementId) as
      | { block_id: string; parent_id: string | null }
      | undefined
    if (before !== undefined && fill.unfill !== undefined) unfillOnMove(ctx, before.block_id, fill.unfill)
    const placed = movePlacement(ctx, placementId, parentId, position, undoingPromotion, restoringLibrary)
    if (before !== undefined && fill.fill !== undefined && placed.parentId !== before.parent_id) {
      fillOnMove(ctx, before.block_id, placed.parentId, fill.fill)
    }
    return placed
  })()
}

/**
 * The id of the `i`th value a move's fill writes into a field, or of the
 * node it copies for that value (`kind`): the same for the same move, so a
 * redo writes what its undo took away, and unlike any id made otherwise.
 * A UUID of version 8, its bits a hash's.
 */
export function fillValueId(token: string, blockId: string, propertyId: string, i: number, kind: 'value' | 'node'): string {
  const hex = createHash('sha256').update(`fill\u0000${token}\u0000${blockId}\u0000${propertyId}\u0000${i}\u0000${kind}`).digest('hex')
  const variant = ((parseInt(present(hex[16]), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** The fields among `ids` switched on to fill from the row above, each once. */
function switchedOn(ctx: Ctx, ids: readonly string[]): string[] {
  return [...new Set(ids)].filter(
    (id) => statement(ctx.db, 'SELECT 1 FROM property_definitions WHERE id = ? AND from_parent = 1 AND set_by IS NULL', PLUCK).get(id) !== undefined,
  )
}

/** The block's field holds no value and wasn't taken off it. */
function empty(ctx: Ctx, blockId: string, propertyId: string): boolean {
  const { db } = ctx
  const holds = statement(
    db,
    'SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = ? AND bp.property_id = ? LIMIT 1',
  ).get(blockId, propertyId)
  const hidden = statement(db, 'SELECT 1 FROM block_hidden_fields WHERE block_id = ? AND property_id = ?').get(blockId, propertyId)
  return holds === undefined && hidden === undefined
}

/** The id a fill gives its `i`th value, or the node it copies for it; none: made fresh. */
type FillIds = (i: number, kind: 'value' | 'node') => string

/**
 * The parent's values of the field, written into the block's; else the
 * parent itself, when it is a value the field takes. The ids written.
 */
function fillFrom(ctx: Ctx, blockId: string, propertyId: string, parentId: string, ids?: FillIds): string[] {
  const { db } = ctx
  const field = { id: fieldRowId(blockId, propertyId), blockId, propertyId }
  const def = statement(db, 'SELECT type, multi, values_mode FROM property_definitions WHERE id = ?').get(propertyId) as {
    type: string
    multi: number
    values_mode: string | null
  }
  const multi = def.multi !== 0
  // A field whose values are nodes names the parent's node itself.
  const shares = picksNodes(def.type as PrimitiveType, readValuesMode(def.values_mode))
  const values = statement(
    db,
    `SELECT v.value AS value, v.ref_block_id AS ref FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
      WHERE bp.block_id = ? AND bp.property_id = ? ORDER BY v.position`,
  ).all(parentId, propertyId) as Array<{ value: string; ref: string | null }>
  if (values.length > 0) {
    const now = clockNow()
    return (multi ? values : values.slice(0, 1)).map(
      (v, i) => addPropertyValue(ctx, field, v.value, ownRef(ctx, v.ref, now, shares, ids?.(i, 'node')), ids?.(i, 'value')).id,
    )
  }
  if (!takes(ctx, propertyId, parentId)) return []
  const name = statement(db, 'SELECT content FROM blocks WHERE id = ?', PLUCK).get(parentId) as string
  return [addPropertyValue(ctx, field, stripOrgLinks(name), parentId, ids?.(0, 'value')).id]
}

/**
 * The node a copied value names: the parent's own when it stands somewhere
 * (an option, a page, a day), so both name one node; a value made in the
 * parent's field, which lives there alone, copied into a block of the
 * row's own, as every value the app makes has. In a field whose values are
 * nodes the row names the parent's node itself (`shares`): a copy would make
 * a second node of the same name. `id`: a move's copy, which a redo makes
 * again where its undo left it.
 */
function ownRef(ctx: Ctx, ref: string | null, now: number, shares: boolean, id?: string): string | null {
  if (ref === null) return null
  const { db } = ctx
  const placed = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? LIMIT 1', PLUCK).get(ref) !== undefined
  if (placed || shares) return ref
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', PLUCK).get(ref) as string | undefined
  if (content === undefined) return null
  const made = id ?? newBlockId(now)
  statement(db, 'INSERT OR IGNORE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(made, content, now, now)
  return made
}

/**
 * Whether `nodeId` is a value the field takes: one of its options when its
 * values are fixed, or a node some block's value of the field names already
 * (Command Center, which tasks name as their projecto).
 */
function takes(ctx: Ctx, propertyId: string, nodeId: string): boolean {
  const { db } = ctx
  const option = statement(
    db,
    `SELECT 1 FROM placements o JOIN blocks c ON c.id = o.parent_id
      WHERE o.block_id = ? AND c.kind = ? AND c.id IN (SELECT block_id FROM placements WHERE parent_id = ?) LIMIT 1`,
    PLUCK,
  ).get(nodeId, OPTIONS_KIND, propertyId)
  if (option !== undefined) return true
  return (
    statement(
      db,
      `SELECT 1 FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
        WHERE bp.property_id = ? AND v.ref_block_id = ? AND bp.block_id NOT IN (SELECT block_id FROM trash) LIMIT 1`,
      PLUCK,
    ).get(propertyId, nodeId) !== undefined
  )
}

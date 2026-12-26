// A field's value removed by the user (2026-11-14, the backlog's item on
// removed values). A node made in a field lives there alone: it has no place,
// no tag and nothing else naming it. Taken out of its field it was a stub the
// files leave out, so the next load dropped it, with its text or its image,
// and only Undo or History could bring it back. Now such a node goes to the
// Trash with the value when it holds anything, in the same call, so one undo
// step brings both back; an empty one goes as before.
//
// The Trash lists a block by a place it held, and its file writes it there
// (`trashShown`, `trash-render.ts`), so the node is filed in the Library as
// it goes: the Trash shows it, and Restore brings it back to the Library,
// where nothing naming it marks it an orphan. The undo takes that entry away
// again, so the node is the value's alone, as it was. The Trash names the
// row and the field the node left, from `trash.value_from`, which the trash
// file keeps as `:TRASHED_FIELD:` (docs/plans/restore-puts-links-back.md).
//
// A field hidden by its × takes all its values at once, and each by the same
// rule (backlog #1840): before, its plain delete left such a node with no
// place, and a load of the saved files dropped it.
//
// The window removes every value through one recorded call, which this
// answers with the value as the index held it (backlog #2000). Before, a value
// the window's read didn't hold yet went with no rule and no undo step, and a
// node with rows that the field alone held was lost at the next open.

import {
  LIBRARY_BLOCK_ID,
  now as clockNow,
  type FieldAddress,
  type HiddenBlockField,
  type PropertyValue,
  type RebindText,
  type ReboundValue,
  type RemovedValue,
  type TrashValueFrom,
} from '@aleph/shared'
import { valueFromColumn } from '@aleph/org'
import type { Database } from 'better-sqlite3'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { inFieldSql } from './node-places.js'
import { soleLinkTarget } from './canonical.js'
import { updateBlock } from './block-edits.js'
import { addPropertyValue, putFieldRowsBack, rebindPropertyValueRef, removePropertyValue } from './block-properties.js'
import { fileInLibrary, reconcileLibraryFilingOf } from './library-filing.js'
import { isBoundOn } from './tag-fields.js'
import { deleteTaken } from './taken-rows.js'
import { restoreBlock, trashBlock } from './trash.js'

const PLUCK = { pluck: true }

/**
 * Remove a value, and answer with it as it stood, for the undo to write back
 * (backlog #2000). With `trashNode`, the user's removal, the node it named
 * goes to the Trash when nothing else holds it (`livesNowhere`) and it holds
 * something (`holdsAnything`). Without it, such a node goes only when it
 * holds rows: the files write a node with no place nowhere, so a load would
 * drop it with its rows. A value gone already removes nothing.
 */
export function removeValue(ctx: Ctx, valueId: string, trashNode: boolean): RemovedValue {
  const held = heldValue(ctx.db, valueId)
  if (held === null) return { removed: null, trashed: null }
  removePropertyValue(ctx, valueId)
  const { from, ...removed } = held
  const node = removed.refBlockId
  if (node === null || !(trashNode || holdsRows(ctx.db, node))) return { removed, trashed: null }
  return { removed, trashed: trashLeftNode(ctx, node, from) ? node : null }
}

/**
 * The undo of a value a write made on its own: a tag's default, a field
 * filled from the row above (backlog #1857). The value goes, and the node made
 * for it goes for good, as an undo leaves nothing in the Trash
 * (`take-away.ts`), and is not held for a redo, which writes the value again
 * with a node of its own. Before, the node was left with no place, which a load of
 * the files drops. A node that stands somewhere, or that something else names,
 * stays; one that holds rows by now goes to the Trash, so none is lost.
 */
export function takeValueBack(ctx: Ctx, valueId: string): void {
  const node = statement(ctx.db, 'SELECT ref_block_id FROM block_property_values WHERE id = ?', PLUCK).get(valueId) as string | null | undefined
  const from = valueFromOf(ctx.db, valueId)
  removePropertyValue(ctx, valueId)
  if (node === null || node === undefined || !livesNowhere(ctx, node)) return
  if (statement(ctx.db, 'SELECT 1 FROM placements WHERE parent_id = ? LIMIT 1').get(node) === undefined) deleteTaken(ctx.db, [node])
  else trashLeftNode(ctx, node, from)
}

/**
 * The window's undo of the values a write made on its own, in one go: a tag's
 * defaults, or a field's default filled in on its carriers. One gone already
 * is passed over, and the rest go.
 */
export function takeValuesBack(ctx: Ctx, valueIds: readonly string[]): void {
  ctx.db.transaction(() => {
    const stands = statement(ctx.db, 'SELECT 1 FROM block_property_values WHERE id = ?')
    for (const id of valueIds) if (stands.get(id) !== undefined) takeValueBack(ctx, id)
  })()
}

/**
 * The rule a removed value's node goes by, once the value is gone: to the
 * Trash when nothing else holds it and it holds something, filed in the
 * Library as it goes, its trash row naming the row and field it left. True
 * when it went.
 */
function trashLeftNode(ctx: Ctx, node: string, from: TrashValueFrom | null): boolean {
  if (!livesNowhere(ctx, node) || !holdsAnything(ctx, node)) return false
  fileInLibrary(ctx.db, node)
  trashBlock(ctx, node)
  if (from !== null) keepValueFrom(ctx.db, node, from)
  return true
}

/**
 * × on a field of this block. Its values and its row go, and each node a
 * value named goes by the rule of a value the user removes (`removeValue`):
 * one the field alone held goes to the Trash when it holds something. A
 * field a tag of the block binds is then hidden on this block
 * (`block_hidden_fields`, the block's `:HIDDEN:` line), whichever tag binds
 * it, until "+ field" in the tray shows it again; the tag's other blocks
 * keep it. The mark stays while no tag binds the field, so a tag taken off
 * and put back keeps it hidden. A field no tag binds just goes.
 */
export function hideBlockField(ctx: Ctx, blockId: string, propertyId: string | null, key: string | null = null): HiddenBlockField {
  const { db } = ctx
  const now = clockNow()
  const receipt: HiddenBlockField = { blockId, propertyId, key, row: null, values: [], hidden: false, trashed: [] }
  db.transaction(() => {
    // A key no property defines is found by its name: it has no property id to find it by.
    const row = (
      propertyId === null
        ? db.prepare('SELECT * FROM block_properties WHERE block_id = ? AND property_id IS NULL AND key = ?').get(blockId, key)
        : db.prepare('SELECT * FROM block_properties WHERE block_id = ? AND property_id = ?').get(blockId, propertyId)
    ) as Record<string, unknown> | undefined
    if (row !== undefined) {
      receipt.row = row
      receipt.values = db.prepare('SELECT * FROM block_property_values WHERE property_id = ? ORDER BY position').all(row['id']) as Array<
        Record<string, unknown>
      >
      const first = receipt.values[0]
      const from = first === undefined ? null : valueFromOf(db, first['id'] as string)
      db.prepare('DELETE FROM block_property_values WHERE property_id = ?').run(row['id'])
      db.prepare('DELETE FROM block_properties WHERE id = ?').run(row['id'])
      // The nodes its values named have one place fewer, and one the field alone held goes as a removed value's does.
      const named = [...new Set(receipt.values.flatMap((v) => (v['ref_block_id'] === null ? [] : [v['ref_block_id'] as string])))]
      reconcileLibraryFilingOf(ctx, named)
      receipt.trashed = named.filter((node) => trashLeftNode(ctx, node, from))
    }
    if (propertyId !== null && isBoundOn(db, blockId, propertyId)) {
      receipt.hidden =
        db.prepare('INSERT OR IGNORE INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)').run(blockId, propertyId, now).changes > 0
    }
  })()
  ctx.requestOrgSync()
  return receipt
}

/**
 * Undo of `hideBlockField`, in one step: the nodes it put in the Trash come
 * back out of it as a removed value's undo brings its node back, the field's
 * rows come back as they were, and it shows again.
 */
export function unhideBlockField(ctx: Ctx, receipt: HiddenBlockField): void {
  const { db } = ctx
  db.transaction(() => {
    if (receipt.hidden && receipt.propertyId !== null) {
      db.prepare('DELETE FROM block_hidden_fields WHERE block_id = ? AND property_id = ?').run(receipt.blockId, receipt.propertyId)
    }
    for (const node of receipt.trashed) bringBackRemovedNode(ctx, node)
    if (receipt.row !== null) putFieldRowsBack(ctx, receipt.row, receipt.values)
  })()
  ctx.requestOrgSync()
}

/**
 * The undo of `removeValue`: the node it put in the Trash back, its Library
 * entry gone again (unless something else placed it there since), and the
 * value back in its field.
 */
export function restoreRemovedValue(ctx: Ctx, field: FieldAddress, value: string, refBlockId: string | null, trashed: string): PropertyValue {
  bringBackRemovedNode(ctx, trashed)
  return addPropertyValue(ctx, field, value, refBlockId)
}

/**
 * The node a removed value put in the Trash, back out of it, its Library
 * entry gone again unless something else placed it there since: the first
 * half of a removed value's undo, and of a property set on a selection
 * (`selection-fields.ts`).
 */
export function bringBackRemovedNode(ctx: Ctx, trashed: string): void {
  const { db } = ctx
  // A Restore from the Trash since brought it back already.
  const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL', PLUCK).get(trashed) !== undefined
  if (!inTrash) return
  restoreBlock(ctx, trashed)
  const elsewhere = statement(db, 'SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = ? AND parent_id IS NOT ?)', PLUCK).get(trashed, LIBRARY_BLOCK_ID) === 1
  if (!elsewhere) statement(db, 'DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(trashed, LIBRARY_BLOCK_ID)
}

/**
 * Bind a value to another node, as a pick from its cell's list binds it
 * (2026-11-20, your answer on a value a pick replaces), and as a link typed
 * over the value binds it when the cell is left (backlog #70). With
 * `entered`, the text the cell held when it was entered, the value's own
 * node goes to the Trash's list as a removed value does: back to that text,
 * filed in the Library as it goes, with its rows and its picture, so the
 * Trash shows it and Restore brings it back. The letters typed to find the
 * pick go with no entry, and so does a cell entered empty: the rebind puts
 * its node in the trash with no place, as before.
 *
 * A node the rebind leaves held by nothing goes to the Trash with the rows
 * under it whatever the cell hands over, by the rule of a removed value
 * (`trashLeftNode`), the rows already in the Trash among them. Before, the
 * rebind counted those rows as the node's and kept it out of the trash, so
 * nothing held it: the files wrote it nowhere, and a load filed its rows in
 * the Library (backlog #70, your answer B of 2026-12-23).
 *
 * With `back`, on the undo or redo of such a pick, the node comes out of the
 * Trash with the text it held at the pick (the text it was entered with,
 * when it held a typed link), its Library entry gone again
 * (unless a Restore since brought it back, which keeps it).
 *
 * With `exact`, on an undo, the value takes back its node as it stands. A
 * link typed over the value is one step with its typing, whose undo takes
 * the text back after the rebind's: bound by the link the node still held,
 * the value went to the link's node, and nothing held its own (backlog #1928).
 */
export function rebindValue(
  ctx: Ctx,
  valueId: string,
  newRefBlockId: string,
  label: string,
  fromTrash: boolean,
  { entered = null, back = null, exact = false }: RebindText = {},
): ReboundValue {
  return ctx.db.transaction((): ReboundValue => {
    const { db } = ctx
    if (fromTrash && back !== null) {
      const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL', PLUCK).get(newRefBlockId) !== undefined
      if (inTrash) {
        restoreBlock(ctx, newRefBlockId)
        const elsewhere = statement(db, 'SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = ? AND parent_id IS NOT ?)', PLUCK).get(newRefBlockId, LIBRARY_BLOCK_ID) === 1
        if (!elsewhere) statement(db, 'DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(newRefBlockId, LIBRARY_BLOCK_ID)
        setText(ctx, newRefBlockId, back)
      }
      return { ...rebindPropertyValueRef(ctx, valueId, newRefBlockId, label, { exact }), replaced: null }
    }

    const old = statement(db, 'SELECT ref_block_id FROM block_property_values WHERE id = ?', PLUCK).get(valueId) as string | null | undefined
    // The value's row stays: its row and field are the same after the rebind.
    const from = valueFromOf(db, valueId)
    const rebound = rebindPropertyValueRef(ctx, valueId, newRefBlockId, label, { fromTrash, exact })
    if (old === null || old === undefined) return { ...rebound, replaced: null }
    const text = entered === null || entered.replace(/[\u200B\uFEFF]/gu, '').trim() === '' ? null : entered
    const replaced = trashReplacedNode(ctx, old, from, rebound.trashed === old, text)
    return replaced === null ? { ...rebound, replaced: null } : { trashed: old, replaced }
  })()
}

/**
 * The node a rebind replaced, to the Trash's list when nothing holds it: back
 * to `text`, the text the cell held when it was entered, when there is one,
 * and with its rows by the rule of a removed value (`trashLeftNode`). A node
 * the rebind put in the trash with no place (`hidden`) held no rows, and is
 * listed in its stead only with a text. The text the undo puts back, or null
 * when the node stays where the rebind left it.
 */
function trashReplacedNode(ctx: Ctx, old: string, from: TrashValueFrom | null, hidden: boolean, text: string | null): string | null {
  const { db } = ctx
  if (hidden && text === null) return null
  if (hidden) statement(db, 'DELETE FROM trash WHERE block_id = ? AND root_id IS NULL').run(old)
  if (!livesNowhere(ctx, old)) return null
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', PLUCK).get(old) as string
  // A link typed over the value: a value bound back to a node holding one
  // link takes the link's node (`resolveCanonicalTarget`), so the undo puts
  // the node back holding the text it was entered with.
  const replaced = text !== null && soleLinkTarget(content) !== null ? text : content
  if (text !== null) setText(ctx, old, text)
  return trashLeftNode(ctx, old, from) ? replaced : null
}

/**
 * The row and the field a value's node left, kept on its trash row for the
 * Trash to name. One helper builds the column, so a session's and a load's
 * match byte for byte. Called by the two removals and by the undo of the
 * Trash's Restore (`trash-relink.ts`).
 */
export function keepValueFrom(db: Database, nodeId: string, from: TrashValueFrom): void {
  statement(db, 'UPDATE trash SET value_from = ? WHERE block_id = ? AND root_id IS NULL').run(valueFromColumn(from), nodeId)
}

/** The row and the field that hold the value `valueId`; null when it is gone. */
function valueFromOf(db: Database, valueId: string): TrashValueFrom | null {
  return heldValue(db, valueId)?.from ?? null
}

/** The value `valueId` as it stands, with the row and the field that hold it; null when it is gone. */
function heldValue(db: Database, valueId: string): (NonNullable<RemovedValue['removed']> & { from: TrashValueFrom }) | null {
  const row = statement(
    db,
    `SELECT v.value AS value, v.ref_block_id AS ref, bp.id AS row, bp.block_id AS holder, bp.property_id AS field, bp.key AS key
       FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.id = ?`,
  ).get(valueId) as { value: string; ref: string | null; row: string; holder: string; field: string | null; key: string } | undefined
  if (row === undefined) return null
  return {
    field: { id: row.row, blockId: row.holder, propertyId: row.field },
    value: row.value,
    refBlockId: row.ref,
    from: { holderId: row.holder, fieldId: row.field, key: row.field === null ? row.key : null },
  }
}

/** The node's text set, its kind kept. */
function setText(ctx: Ctx, id: string, text: string): void {
  const row = statement(ctx.db, 'SELECT content, kind FROM blocks WHERE id = ?').get(id) as { content: string; kind: string | null } | undefined
  if (row === undefined || row.content === text) return
  updateBlock(ctx, id, text, row.kind)
}

/** No place (the Library's included), no other value naming it, no live text linking to it, and not in the trash. */
function livesNowhere(ctx: Ctx, id: string): boolean {
  const { db } = ctx
  const held = statement(
    db,
    `SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = @id)
         OR EXISTS (SELECT 1 FROM trash WHERE block_id = @id)
         OR ${inFieldSql('@id')}
         OR EXISTS (SELECT 1 FROM block_links l WHERE l.target = @id AND l.kind = 'id'
                      AND l.source_id NOT IN (SELECT block_id FROM trash))
         OR NOT EXISTS (SELECT 1 FROM blocks WHERE id = @id)`,
    PLUCK,
  ).get({ id }) as number
  return held === 0
}

/** Text, a note, or rows of its own: an image's value is its file's link, text too. */
function holdsAnything(ctx: Ctx, id: string): boolean {
  const { db } = ctx
  const row = statement(db, 'SELECT content, note FROM blocks WHERE id = ?').get(id) as { content: string; note: string | null } | undefined
  if (row === undefined) return false
  if (row.content.replace(/[\u200b\ufeff]/gu, '').trim() !== '' || (row.note ?? '') !== '') return true
  return holdsRows(db, id)
}

/** Rows of its own under it. */
function holdsRows(db: Database, id: string): boolean {
  return statement(db, 'SELECT EXISTS (SELECT 1 FROM placements WHERE parent_id = ?)', PLUCK).get(id) === 1
}

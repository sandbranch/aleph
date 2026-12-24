// Restore from the Trash view, and its undo (docs/plans/restore-puts-links-back.md,
// backlog #50 and #68).
//
// Delete everywhere keeps what it made plain on the node's trash row
// (`trash.unlinked`, `library-dissolve.ts`): each mention row with its text
// before, each value's holder with the plain node it gave the value and the
// value's own label when it had one. The Trash's Restore brings the node
// back, then points back each mention row that reads exactly what the delete
// left, and each value whose plain node is unchanged, with its label; a row
// or a plain node changed since stays text, and is
// counted for the toast. A plain name typed after the delete is never
// touched: only the rows the record names are read. A plain node nothing
// names once its values point back is Aleph's own stand-in, and goes for
// good (`taken-rows.ts`, as an undo takes away a row it made); the receipt
// carries its rows, and the undo makes it again under its id, so the value
// names it again (decision 5, revised 2026-12-23: in the Trash it was an
// entry the user never deleted, and the trash file leaves out a node with
// no place, so a load lost it).
//
// A value taken out of its field keeps the row and the field it came from
// (`trash.value_from`, `value-removal.ts`). Restore files it in the Library
// as before, and returns them, so the undo puts the node back in the Trash
// with them: a plain trash of the node would leave the entry with neither
// record.
//
// The writes are raw, as the delete's own undo writes (`undissolveLibraryNode`):
// the label, link and search triggers follow them. Every other restore (an
// undo of a trash, an outline edit, take-away's bring-back) leaves the
// records alone.

import type { RelinkedFromTrash, RestoredFromTrash, TakenPlainNode, TrashRestoreUndo, TrashUnlinked } from '@aleph/shared'
import { ownLabel, readUnlinked, readValueFrom, unlinkedColumn } from '@aleph/org'
import type { Database } from 'better-sqlite3'
import { type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { bringBack } from './take-away.js'
import { trashBlock } from './trash.js'
import { deleteTaken, insertTaken, readTaken } from './taken-rows.js'
import { reconcileLibraryFiling } from './library-filing.js'
import { labelFollows, nodeValueLabel, shownAsText } from './value-labels.js'
import { unlink } from './library-dissolve.js'
import { keepValueFrom } from './value-removal.js'
import { now as clockNow } from '@aleph/shared/clock'

const PLUCK = { pluck: true }

const isLive = (db: Database, id: string): boolean =>
  statement(db, 'SELECT EXISTS (SELECT 1 FROM blocks WHERE id = ?) AND NOT EXISTS (SELECT 1 FROM trash WHERE block_id = ?)', PLUCK).get(id, id) === 1

/** Restore from the Trash view: the block back, and what its records name put back where nothing changed since. */
export function restoreFromTrash(ctx: Ctx, blockId: string): RestoredFromTrash {
  const { db } = ctx
  const row = statement(db, 'SELECT unlinked, value_from FROM trash WHERE block_id = ? AND root_id IS NULL').get(blockId) as
    | { unlinked: string | null; value_from: string | null }
    | undefined
  const record = readUnlinked(row?.unlinked ?? null)
  const valueFrom = readValueFrom(row?.value_from ?? null)
  const node = (statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(blockId) as { content: string; kind: string | null } | undefined) ?? {
    content: '',
    kind: null,
  }
  return db.transaction((): RestoredFromTrash => {
    const { joinedInto } = bringBack(ctx, blockId)
    const from = joinedInto === null ? valueFrom : null
    if (joinedInto !== null || record === null) return { joinedInto, relinked: null, from }
    const relinked = relink(db, blockId, node, record)
    reconcileLibraryFiling(ctx, blockId)
    ctx.requestOrgSync()
    return { joinedInto, relinked, from }
  })()
}

/**
 * The record's mentions and values pointed back at `blockId`, where each
 * reads as the delete left it. A value's plain node held what the value
 * showed: its own label when the record keeps one, else the node's name as a
 * value names it (#1809, #1810). A value pointed back takes that label
 * again, stored empty when it is the name, as a load stores it.
 */
function relink(db: Database, blockId: string, node: { content: string; kind: string | null }, record: TrashUnlinked): RelinkedFromTrash {
  const name = nodeValueLabel(node.content, node.kind)
  const now = clockNow()
  const out: RelinkedFromTrash = {
    blockId,
    record,
    mentions: [],
    values: [],
    taken: [],
    back: 0,
    total: record.mentions.length + record.values.length,
  }
  const textOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', PLUCK)
  const setText = statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?')
  for (const m of record.mentions) {
    const plain = textOf.get(m.blockId) as string | undefined
    // Exactly what the delete left: a row edited since stays as it is.
    if (plain === undefined || !isLive(db, m.blockId) || plain !== unlink(m.before, blockId)) continue
    setText.run(m.before, now, m.blockId)
    out.mentions.push({ blockId: m.blockId, linked: m.before, plain })
    out.back += 1
  }
  const valuesNaming = statement(
    db,
    'SELECT v.id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND v.ref_block_id = ?',
    PLUCK,
  )
  const repoint = statement(db, 'UPDATE block_property_values SET ref_block_id = ?, value = ?, updated_at = ? WHERE id = ?')
  for (const v of record.values) {
    const ids = valuesNaming.all(v.holderId, v.plainId) as string[]
    const shown = ownLabel(v) ?? name
    // Its text as the delete wrote it, read as the value showed (#1850).
    const text = shownAsText(ownLabel(v) ?? '', node.content, node.kind)
    if (ids.length === 0 || !isLive(db, v.holderId) || !unchangedPlain(db, v.plainId, text)) continue
    const label = labelFollows(shown, node.content, node.kind) ? '' : shown
    for (const valueId of ids) {
      repoint.run(blockId, label, now, valueId)
      out.values.push({ valueId, holderId: v.holderId, plainId: v.plainId })
    }
    out.back += 1
    // The plain node goes for good with its last value, held on the receipt
    // for the undo: one picked elsewhere since lives on there.
    if (!namedAnywhere(db, v.plainId) && !out.taken.some((t) => t.root === v.plainId)) {
      // why the cast: the tables a plain node owns hold no blob and no integer past 2^53.
      out.taken.push(readTaken(db, v.plainId, [v.plainId]) as TakenPlainNode)
      deleteTaken(db, [v.plainId])
    }
  }
  return out
}

/** The plain node a delete made, still holding what the value showed alone: live, its text that, nothing under it, on it or placing it. */
function unchangedPlain(db: Database, plainId: string, name: string): boolean {
  if (!isLive(db, plainId)) return false
  const untouched = statement(
    db,
    `SELECT b.content = @name
            AND NOT EXISTS (SELECT 1 FROM placements WHERE parent_id = @id OR block_id = @id)
            AND NOT EXISTS (SELECT 1 FROM block_tags WHERE block_id = @id)
            AND NOT EXISTS (SELECT 1 FROM block_properties WHERE block_id = @id)
       FROM blocks b WHERE b.id = @id`,
    PLUCK,
  ).get({ id: plainId, name }) as number | undefined
  return untouched === 1
}

/** A value, a link or a place still names `id`. */
function namedAnywhere(db: Database, id: string): boolean {
  return (
    statement(
      db,
      `SELECT EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = @id)
           OR EXISTS (SELECT 1 FROM block_links WHERE target = @id AND kind = 'id' AND source_id NOT IN (SELECT block_id FROM trash))
           OR EXISTS (SELECT 1 FROM placements WHERE block_id = @id)`,
      PLUCK,
    ).get({ id }) === 1
  )
}

/** The undo of `restoreFromTrash`: what it put back plain again, the block in the Trash, and its records on its trash row. */
export function unrestoreFromTrash(ctx: Ctx, u: TrashRestoreUndo): void {
  const { db } = ctx
  const now = clockNow()
  db.transaction(() => {
    const { relinked } = u
    if (relinked !== null) {
      const setText = statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?')
      for (const m of relinked.mentions) setText.run(m.plain, now, m.blockId)
      // The plain nodes taken away for good, made again under their ids, before the values name them.
      for (const t of relinked.taken) insertTaken(db, t)
      // The value's label follows its plain node again, stored empty, as the delete left it.
      const repoint = statement(db, "UPDATE block_property_values SET ref_block_id = ?, value = '', updated_at = ? WHERE id = ?")
      for (const v of relinked.values) repoint.run(v.plainId, now, v.valueId)
    }
    trashBlock(ctx, u.blockId)
    if (relinked !== null) statement(db, 'UPDATE trash SET unlinked = ? WHERE block_id = ? AND root_id IS NULL').run(unlinkedColumn(relinked.record), u.blockId)
    if (u.from !== null) keepValueFrom(db, u.blockId, u.from)
  })()
  ctx.requestOrgSync()
}

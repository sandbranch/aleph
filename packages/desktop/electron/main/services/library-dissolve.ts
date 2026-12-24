// Deleting a Library row (O7, docs/plans/o7-home-and-library.md, Q1).
//
// A Library entry can't be removed on its own: the filing rule would put it
// back. So deleting a top-level Library row takes the node out of the
// Library by deleting it everywhere (the user's answers of 2026-11-14 and
// 2026-12-23, backlog #1585): the node goes to the Trash with its rows (a
// row of it that lives elsewhere too stays there) and with every place it
// held, as any trashed row keeps its places, so its Trash entry shows the
// page it stood on and Restore puts it back on each (the user's answer of
// 2026-11-15); each row that stood for it goes to the Trash with its rows.
// Each mention keeps its label as plain text, and each property value that
// named it gets a plain block of its own, holding the label it showed.
//
// Everything done is written into a receipt, so undo puts it all back. What
// it made plain is also kept on the node's trash row, which the Trash's
// Restore reads (`trash-relink.ts`).

import { newBlockId, now as clockNow } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, labelAsText, unlinkedColumn } from '@aleph/org'
import type { DissolvedLibraryNode, LibraryNodeUsage, TrashUnlinked } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { fieldCount } from './node-places.js'
import { liveAmong, livenessOf, reconcileLibraryFiling, standIns, type Liveness } from './library-filing.js'
import { restoreBlock, trashBlock } from './trash.js'
import { notCode } from './code-blocks.js'
import { shownAsText } from './value-labels.js'

/** How many places the node holds outside the Library and Favorites, under a live parent. */
function outsidePlaceCount(db: Database, blockId: string, live: Liveness): number {
  const parents = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ?', { pluck: true }).all(blockId) as Array<string | null>
  return parents.filter((p) => p !== null && p !== LIBRARY_BLOCK_ID && p !== FAVORITES_BLOCK_ID && live.has(p)).length
}

/**
 * Live blocks, other than the node and its stand-ins, whose text links to
 * it. Their liveness is asked in one read (`liveAmong`): the count is shown,
 * so every one is asked, and a walk each cost a statement per mention.
 */
function mentioning(db: Database, blockId: string, skip: Set<string>): string[] {
  const sources = (
    statement(
      db,
      "SELECT l.source_id FROM block_links l JOIN blocks b ON b.id = l.source_id WHERE l.target = ? AND l.kind = 'id' " +
        `AND l.source_kind = 'block' AND l.source_id != ? AND ${notCode('b')}`,
      { pluck: true },
    ).all(blockId, blockId) as string[]
  ).filter(id => !skip.has(id))
  const live = liveAmong(db, sources)
  return sources.filter(id => live.has(id))
}

/** `content` with every link to `blockId` replaced by its label, as text that reads as the label did (`labelAsText`). */
export function unlink(content: string, blockId: string): string {
  const open = `[[id:${blockId}][`
  let out = ''
  let rest = content
  for (;;) {
    const at = rest.indexOf(open)
    if (at === -1) return out + rest
    const labelStart = at + open.length
    const end = rest.indexOf(']]', labelStart)
    if (end === -1) return out + rest
    out += rest.slice(0, at) + labelAsText(rest.slice(labelStart, end))
    rest = rest.slice(end + 2)
  }
}

/** What deleting the Library row would touch, for the warning. */
export function libraryNodeUsage(ctx: Ctx, blockId: string): LibraryNodeUsage {
  const { db } = ctx
  const live = livenessOf(db)
  const stand = standIns(db, blockId)
  return {
    places: outsidePlaceCount(db, blockId, live) + stand.length,
    mentions: mentioning(db, blockId, new Set(stand)).length,
    values: fieldCount(db, blockId),
  }
}

/**
 * Each value naming the node gets a plain node of its own, the value as it
 * showed: its own label when it has one, else the node's name as a value
 * names it (a code block's first line, one line as every plain node's text
 * is, #1810), as text that reads as it did (`shownAsText`, #1850). Its label
 * then follows the plain node, stored empty, as a load of the files stores
 * it (#1809). Returns each value's holder, plain node and own label, for the
 * trash row's record, so the Trash's Restore gives the value its label back.
 */
function plainValues(db: Database, blockId: string, node: { content: string; kind: string | null }, now: number, receipt: DissolvedLibraryNode): TrashUnlinked['values'] {
  const values = statement(
    db,
    'SELECT v.id AS id, v.value AS value, bp.block_id AS holder FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id = ?',
  ).all(blockId) as Array<{ id: string; value: string; holder: string }>
  const holders: TrashUnlinked['values'] = []
  for (const { id: valueId, value: label, holder } of values) {
    const plainId = newBlockId(now)
    const text = shownAsText(label, node.content, node.kind)
    statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(plainId, text, now, now)
    statement(db, "UPDATE block_property_values SET ref_block_id = ?, value = '', updated_at = ? WHERE id = ?").run(plainId, now, valueId)
    receipt.values.push({ valueId, plainId, label })
    holders.push({ holderId: holder, plainId, ...(label !== '' ? { label } : {}) })
  }
  return holders
}

/** Delete a top-level Library row: the node and the rows that stood for it to the Trash, what named it plain. */
export function dissolveLibraryNode(ctx: Ctx, blockId: string): DissolvedLibraryNode {
  const { db } = ctx
  const filed = statement(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ? AND parent_id = ?', { pluck: true }).get(
    blockId,
    LIBRARY_BLOCK_ID,
  ) as number
  if (filed === 0) throw AppError.invalidInput('Only a Library row is dissolved.')
  const node = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(blockId) as { content: string; kind: string | null } | undefined
  if (node === undefined) throw AppError.notFound(blockId)

  const now = clockNow()
  const stand = standIns(db, blockId)
  const receipt: DissolvedLibraryNode = { blockId, standIns: stand, mentions: [], values: [] }
  const holders: TrashUnlinked['values'] = []

  db.transaction(() => {
    for (const id of mentioning(db, blockId, new Set(stand))) {
      const before = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string
      const after = unlink(before, blockId)
      statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(after, now, id)
      receipt.mentions.push({ blockId: id, before, after })
    }
    holders.push(...plainValues(db, blockId, node, now, receipt))
  })()

  // The places stay where they are: the trash row hides the node at each,
  // and Restore shows it there again.
  trashBlock(ctx, blockId)
  // The rows that stood for it go too, with what they held.
  for (const id of stand) trashBlock(ctx, id)
  keepUnlinked(db, receipt, holders)
  ctx.requestOrgSync()
  return receipt
}

/**
 * What the delete made plain, kept on the node's trash row, so the
 * Trash's Restore points it back days later or on another computer
 * (`trash-relink.ts`, docs/plans/restore-puts-links-back.md). A mention
 * whose text, or a value whose label, holds a line break is left out: the
 * trash file keeps each on one drawer line, so it would not read back as it
 * is.
 */
function keepUnlinked(db: Database, receipt: DissolvedLibraryNode, values: TrashUnlinked['values']): void {
  const mentions = receipt.mentions.filter(m => !/[\r\n]/u.test(m.before)).map(m => ({ blockId: m.blockId, before: m.before }))
  const column = unlinkedColumn({ mentions, values: values.filter(v => !/[\r\n]/u.test(v.label ?? '')) })
  if (column !== null) statement(db, 'UPDATE trash SET unlinked = ? WHERE block_id = ? AND root_id IS NULL').run(column, receipt.blockId)
}

/** Undo of `dissolveLibraryNode`: the node, the rows that stood for it, its links and its values. */
export function undissolveLibraryNode(ctx: Ctx, receipt: DissolvedLibraryNode): void {
  const { db } = ctx
  const now = clockNow()
  restoreBlock(ctx, receipt.blockId)
  for (const id of receipt.standIns) restoreBlock(ctx, id)
  db.transaction(() => {
    for (const s of receipt.mentions) {
      statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(s.before, now, s.blockId)
    }
    for (const v of receipt.values) {
      statement(db, 'UPDATE block_property_values SET ref_block_id = ?, value = ?, updated_at = ? WHERE id = ?').run(
        receipt.blockId,
        v.label,
        now,
        v.valueId,
      )
      statement(db, 'INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(v.plainId, now)
    }
  })()
  reconcileLibraryFiling(ctx, receipt.blockId)
  ctx.requestOrgSync()
}

// Favorites: the nodes pinned to the sidebar, pinned, unpinned and listed
// (docs/plans/split-placements.md, seam 9).

import { randomUUID } from 'node:crypto'
import { ANCHOR_BLOCK_IDS, FAVORITES_BLOCK_ID, type Placement, type BlockWithPlacement, now as clockNow } from '@aleph/shared'
import { indexToKey } from '@aleph/org'
import { AppError, toPlacement, type Ctx } from './context.js'
import { pluckGet, rawGet, countOr, rawAll } from './sql-rows.js'
import { mentionRow, type JoinedRow } from './references.js'
import { splitTags, completeRows, tagsCsvSql } from './complete-rows.js'
import { fetchAncestorEntries, walkAncestors } from './breadcrumbs.js'
import { isCalendarBlock } from './calendar-blocks.js'
import { fieldCountSql } from './node-places.js'
import { settleHeldNode } from './trash-held.js'

function isAnchorId(id: string): boolean {
  return ANCHOR_BLOCK_IDS.has(id)
}

// --- pinned (Favorites) — sidebar quick-access -----------------------------

export function pinBlock(ctx: Ctx, blockId: string): Placement {
  const now = clockNow()

  if (isAnchorId(blockId)) {
    throw AppError.invalidInput('anchor blocks cannot be pinned')
  }

  const exists = (pluckGet<number>(ctx.db, 'SELECT EXISTS(SELECT 1 FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash))', blockId) ?? 0) !== 0
  if (!exists) {
    throw AppError.notFound(blockId)
  }

  const existing = rawGet(
    ctx.db,
    'SELECT id, block_id, parent_id, position, created_at, is_reference ' + 'FROM placements WHERE block_id = ? AND parent_id = ?',
    blockId,
    FAVORITES_BLOCK_ID,
  ) as [string, string, string | null, string, number, number] | undefined
  if (existing !== undefined) {
    return toPlacement({
      id: existing[0],
      block_id: existing[1],
      parent_id: existing[2],
      position: existing[3],
      created_at: existing[4],
      is_reference: existing[5],
    })
  }

  const childCount = countOr(ctx.db, 0, 'SELECT COUNT(*) FROM placements WHERE parent_id = ?', FAVORITES_BLOCK_ID)
  const position = indexToKey(childCount)
  const placementId = randomUUID()

  ctx.db
    .prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(placementId, blockId, FAVORITES_BLOCK_ID, position, now)

  ctx.requestOrgSync()

  return {
    id: placementId,
    blockId,
    parentId: FAVORITES_BLOCK_ID,
    position,
    createdAt: now,
    // Pin is a categorization/sidebar entry, not a reference.
    isReference: false,
  }
}

export function unpinBlock(ctx: Ctx, blockId: string): void {
  ctx.db.prepare('DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(blockId, FAVORITES_BLOCK_ID)
  // A pin is no place: taken off, its node may go with its rows into the trash.
  settleHeldNode(ctx, blockId, false)

  ctx.requestOrgSync()
}

// b.id, b.content, b.type, b.created_at, b.updated_at,
// p.id, p.block_id, p.parent_id, p.position, p.created_at,
// placement_count, prop_value_refs, b.kind, tags_csv
type PinnedRow = [...JoinedRow, string | null]

export function getPinnedBlocks(ctx: Ctx): BlockWithPlacement[] {
  const rows = rawAll(
    ctx.db,
    `SELECT b.id, b.content, b.type, b.created_at, b.updated_at,
                p.id, p.block_id, p.parent_id, p.position, p.created_at,
                (SELECT COUNT(*) FROM placements WHERE block_id = b.id) AS placement_count,
                ${fieldCountSql('b.id')} AS prop_value_refs,
                b.kind,
                ${tagsCsvSql('b.id')} AS tags_csv
         FROM placements p
         JOIN blocks b ON b.id = p.block_id
         WHERE p.parent_id = ?
         AND b.id NOT IN (SELECT block_id FROM trash)
         ORDER BY p.position ASC`,
    FAVORITES_BLOCK_ID,
  ) as PinnedRow[]

  const items: BlockWithPlacement[] = rows.map((row) => {
    const { block, placement, placementCount, referenceCount } = mentionRow(row)
    return { block, placement, placementCount, propValueRefCount: row[11], referenceCount, tags: splitTags(row[13]), ancestors: [] }
  })

  // Each pin is a row of the sidebar's outline (R4), its block whole and
  // its view with it, as a list of entries brings them.
  completeRows(ctx, items)
  // A calendar year, month or day reads its date by where it sits
  // (`getBlockRole`), so a pinned one carries its chain; the calendar's
  // blocks never move, so no landing has to follow it.
  for (const item of items) {
    if (isCalendarBlock(ctx.db, item.block.id)) item.ancestors = fetchAncestorEntries(ctx, walkAncestors(ctx, item.block.id))
  }
  return items
}

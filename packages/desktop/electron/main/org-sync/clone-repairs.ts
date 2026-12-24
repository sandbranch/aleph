// Two repairs the load makes on the clone surface
// (docs/plans/clones-pills-links.md, decisions 1 and 7). Both bring a file
// to the state a session's own gestures reach, for files written by older
// builds and edits outside Aleph alike. Both write the index raw: a load is
// no user action, so nothing enters history, and the save after the load
// writes the result.
//
// - A day placed outside its month, a clone made before dates became links
//   (2026-09-25), becomes a row of its own holding a link to the day, as a
//   date @-mention writes it.
// - A row whose whole text is one link, with nothing else of its own, becomes
//   a placement of the linked node, as it does when its row loses focus
//   (`convertToClone`, through the same guards). A row the guards refuse
//   stays a row holding the link.

import type { Database } from 'better-sqlite3'
import { newBlockId } from '@aleph/shared'
import { ANCHOR_BLOCK_IDS, FAVORITES_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, calendarLabel, formatOrgLink } from '@aleph/shared'
import { DAYS_BLOCK_ID } from '@aleph/org'
import { AppError } from '../services/context.js'
import { soleLinkTarget } from '../services/canonical.js'
import { isCalendarBlock } from '../services/calendar-blocks.js'
import { cloneTarget } from '../services/clones.js'
import { statement } from '../db/statements.js'

/**
 * Every placement of a calendar day other than its home under its month, a
 * pin, or a Library entry: the day's row there becomes a block of its own
 * whose text is the day's link, labelled as a date mention is.
 */
export function convertDayClonesToLinks(db: Database, among?: readonly string[]): void {
  // A reload's (EA11): the days among the blocks it touched, walked up from.
  const days = (
    among === undefined
      ? statement(
          db,
          `SELECT d.block_id AS day, d.parent_id AS month, dd.content AS heading
               FROM placements y
               JOIN placements m ON m.parent_id = y.block_id
               JOIN placements d ON d.parent_id = m.block_id
               JOIN blocks dd ON dd.id = d.block_id
              WHERE y.parent_id = ?`,
        )
          .all(DAYS_BLOCK_ID)
      : // From the blocks touched up to the Calendar, in that order (`CROSS JOIN`):
        // left to choose, SQLite walks every day of the Calendar and scans the
        // list once for each (E56, 0.75 s for 5,000 blocks at 100,000). The
        // rows come in the order the walk down the Calendar gives them, so
        // the link rows are made in that order.
        statement(
          db,
          `SELECT d.block_id AS day, d.parent_id AS month, dd.content AS heading
               FROM json_each(?) j
               CROSS JOIN placements d ON d.block_id = j.value
               CROSS JOIN placements m ON m.block_id = d.parent_id
               CROSS JOIN placements y ON y.block_id = m.parent_id AND y.parent_id = ?
               CROSS JOIN blocks dd ON dd.id = d.block_id
              ORDER BY y.position, y.rowid, m.position, m.rowid, d.position, d.rowid`,
        ).all(JSON.stringify(among), DAYS_BLOCK_ID)
  ) as Array<{ day: string; month: string; heading: string }>
  if (days.length === 0) return
  const elsewhere = statement(
    db,
    `SELECT id, created_at FROM placements
      WHERE block_id = ? AND parent_id IS NOT ? AND parent_id IS NOT ? AND parent_id IS NOT ?`,
  )
  const insertBlock = statement(db, 'INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, NULL, ?, ?)')
  const repoint = statement(db, 'UPDATE placements SET block_id = ?, is_reference = 0 WHERE id = ?')
  for (const { day, month, heading } of days) {
    // A row written inside a month that names no day is content, never a day.
    // The label is written in the file: as a load always wrote it.
    const label = calendarLabel('day', heading, 'never')
    if (label === null) continue
    const clones = elsewhere.all(day, month, FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID) as Array<{
      id: string
      created_at: number
    }>
    if (clones.length === 0) continue
    for (const clone of clones) {
      const row = newBlockId(clone.created_at)
      insertBlock.run(row, formatOrgLink(day, label), clone.created_at, clone.created_at)
      repoint.run(row, clone.id)
    }
  }
}

/**
 * Every block that is one `[[id:…]]` link and nothing else of its own (no
 * rows under it, no note, task, tags, fields, kind, other names or template
 * mark), in one place under a plain parent or Home, that nothing points at: its
 * place becomes a placement of the linked node, and the block goes. Its
 * whole text is the link, so the block holds nothing the placement doesn't.
 * Nothing pointing at it keeps a link elsewhere from coming back empty.
 */
export function convertSoleLinkWrappers(db: Database, among?: readonly string[]): void {
  // A reload's (EA11): the blocks it touched.
  const candidates = statement(
    db,
    `SELECT b.id AS id, b.content AS content, p.id AS placement, p.parent_id AS parent
         FROM blocks b
         JOIN placements p ON p.block_id = b.id
         JOIN blocks parent ON parent.id = p.parent_id
        WHERE b.id IN (SELECT source_id FROM block_links WHERE source_kind = 'block' AND sole = 1 AND kind IN ('id', 'ref'))` +
      (among === undefined ? '' : ' AND b.id IN (SELECT value FROM json_each(@among))') +
      `
          AND b.kind IS NULL AND parent.kind IS NULL
          AND b.note = '' AND b.task_state IS NULL AND b.planning IS NULL
          AND b.template_tag IS NULL AND b.template_source_id IS NULL
          AND (b.aliases IS NULL OR b.aliases = '')
          AND b.id NOT IN (SELECT block_id FROM trash)
          AND (SELECT COUNT(*) FROM placements WHERE block_id = b.id) = 1
          AND NOT EXISTS (SELECT 1 FROM placements c WHERE c.parent_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM block_tags t WHERE t.block_id = b.id AND t.implied = 0)
          AND NOT EXISTS (SELECT 1 FROM block_properties bp WHERE bp.block_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM block_hidden_fields h WHERE h.block_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM block_template_declines d WHERE d.block_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM block_views w WHERE w.block_id = b.id)
          AND NOT EXISTS (SELECT 1 FROM block_property_values v WHERE v.ref_block_id = b.id)`,
  ).all(among === undefined ? {} : { among: JSON.stringify(among) }) as Array<{ id: string; content: string; placement: string; parent: string }>
  if (candidates.length === 0) return
  // Something else naming the block: a link in any text, a saved search, a
  // tag's task setting (the links table, EA5).
  const linkedFrom = statement(
    db,
    `SELECT 1 FROM block_links WHERE target = ? AND kind = 'id' AND source_kind = 'block' AND source_id != ?
     UNION ALL SELECT 1 FROM block_links WHERE target = ? AND kind = 'query' AND source_kind = 'query'
     UNION ALL SELECT 1 FROM tag_tasks WHERE ? IN (field_id, done_id, todo_id)
     LIMIT 1`,
  )
  const repoint = statement(db, 'UPDATE placements SET block_id = ?, is_reference = 1 WHERE id = ?')
  const drop = statement(db, 'DELETE FROM blocks WHERE id = ?')
  const ctx = { db, requestOrgSync: () => {} }
  for (const { id, content, placement, parent } of candidates) {
    // Under an anchor other than Home the rows are structure: tags, days,
    // definitions, pins.
    if (parent !== HOME_BLOCK_ID && ANCHOR_BLOCK_IDS.has(parent)) continue
    const target = soleLinkTarget(content.trim())
    if (target === null || target === id || isCalendarBlock(db, target)) continue
    if (linkedFrom.get(id, id, id, id) !== undefined) continue
    let node: string
    try {
      node = cloneTarget(ctx, parent, id, target)
    } catch (e) {
      if (e instanceof AppError) continue
      throw e
    }
    repoint.run(node, placement)
    drop.run(id)
  }
}

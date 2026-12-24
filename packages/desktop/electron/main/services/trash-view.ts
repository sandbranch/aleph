// The Trash view (TV1, docs/plans/trash-view.md): what the trash holds,
// listed from the index; Delete for good; Empty.
//
// A trashed block keeps its rows in the index across opens, and
// `.aleph/trash.org` holds them for a rebuild (EA4,
// docs/plans/ea4-trash-from-the-index.md). The view lists the entries the
// trash file writes (`org-sync/trash-render.ts`): each trashed block the
// Trash shows under none of the others, newest first. A trashed block with
// nothing to show, no place left or nothing in it, is not listed, and the
// next open drops it. The user can't see such a block, so there is nothing
// to decide.
//
// A value taken out of its field names the row and the field it came from
// (`trash.value_from`, docs/plans/restore-puts-links-back.md): the row's
// path, ending at the row, then the field's name, both read by id now, so a
// rename shows at the next read.

import type { Database } from 'better-sqlite3'
import { FAVORITES_BLOCK_ID, LIBRARY_BLOCK_ID, type ListWindow, type ReferenceEntry, type TrashEntry, type TrashFrom, present } from '@aleph/shared'
import { readValueFrom } from '@aleph/org'
import { compactUnwritten } from '../org-sync/compact.js'
import { trashEntries, trashShown } from '../org-sync/trash-render.js'
import { BLOCK_COLUMNS, PLACEMENT_COLUMNS, toBlock, toPlacement, type BlockRow, type Ctx, type PlacementRow } from './context.js'
import { statement } from '../db/statements.js'
import { liveAmong } from './library-filing.js'
import { FIELD_HOLDERS_SQL, ownBelow } from './node-places.js'
import { completeRows } from './complete-rows.js'
import { buildAncestorPaths } from './ancestor-paths.js'
import { settleTrashHeld } from './trash-held.js'
import { clearTemplateMarks } from './tag-replace.js'

/**
 * An entry's path is the place it was deleted from: a page before the
 * Library or Pinned, which hold a node without being where it stands, and
 * the oldest of each, made first when two share a time, as a load's often
 * do (`CANONICAL_ORDER`'s tie-break; #1853). A node whose only place was the
 * Library shows it (the Trash's own decoration, `EntryPath`'s `libraryAlone`).
 */
const ASIDE = [LIBRARY_BLOCK_ID, FAVORITES_BLOCK_ID] as const
const PAGE_FIRST = 'ORDER BY parent_id IN (?, ?) ASC, created_at ASC, rowid ASC'

/**
 * `rootId` and what is under it, through every row and through the fields
 * to the values that live there (`ownBelow`, docs/plans/values-as-places.md).
 */
function subtree(db: Database, rootId: string): string[] {
  return ownBelow(db, rootId)
}

/**
 * The Trash's windows, each its entries from its start, newest first, with
 * how many it lists (EA10, docs/plans/ea10-long-lists-by-window.md, §2).
 * Which trashed blocks are entries, and which go together, is read once of
 * every one, lightly; the windows' entries alone are built with their paths,
 * and come whole (`completeRows`), so a row reads nothing as it mounts. A row
 * that read its own drew its note and its task box a moment late, grew,
 * and the scroll's correction carried it out of the window before it was
 * measured: scrolling up stuck at it (your recording of 2026-11-16).
 */
export function readTrashWindows(ctx: Ctx, windows: ReadonlyArray<readonly [start: number, count: number]>): Array<ListWindow<TrashEntry>> {
  const { db } = ctx
  const groups = trashGroups(ctx)
  const blockOf = statement(db, `SELECT ${BLOCK_COLUMNS} FROM blocks WHERE id = ?`)
  const placementOf = statement(db, `SELECT ${PLACEMENT_COLUMNS} FROM placements WHERE block_id = ? ${PAGE_FIRST} LIMIT 1`)
  const valueFromOf = statement(db, 'SELECT value_from FROM trash WHERE block_id = ? AND root_id IS NULL', { pluck: true })
  const contentOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  const trashedOf = statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true })
  return windows.map(([start, count]) => {
    const from = Math.max(0, Math.min(Math.floor(start), groups.length))
    const shown = groups.slice(from, from + Math.max(0, Math.floor(count)))
    const heads = shown.map(g => ({ block: blockOf.get(g.ids[0]) as BlockRow, placement: placementOf.get(g.ids[0], ...ASIDE) as PlacementRow }))
    // A value's entry: the row and the field it came from, while the row has a block.
    const records = shown.map(g => {
      const record = readValueFrom((valueFromOf.get(g.ids[0]) as string | null | undefined) ?? null)
      return record !== null && contentOf.get(record.holderId) !== undefined ? record : null
    })
    const paths = buildAncestorPaths(ctx, [...heads.map(h => h.placement.parent_id), ...records.map(r => r?.holderId ?? null)])
    const rows = shown.map((g, i): TrashEntry => {
      const { block, placement } = present(heads[i])
      const entry: ReferenceEntry = {
        block: toBlock(block),
        placement: toPlacement(placement),
        placementCount: 1,
        referenceCount: 0,
        ancestors: (placement.parent_id !== null ? paths.get(placement.parent_id) : undefined) ?? [],
      }
      const record = records[i] ?? null
      const fromRow: TrashFrom | null =
        record === null
          ? null
          : {
              ancestors: paths.get(record.holderId) ?? [],
              rowId: record.holderId,
              fieldId: record.fieldId,
              field: record.fieldId !== null ? ((contentOf.get(record.fieldId) as string | undefined) ?? null) : record.key,
              rowLive: trashedOf.get(record.holderId) === undefined,
            }
      return { ids: g.ids, trashedAt: g.at, entry, from: fromRow }
    })
    completeRows(ctx, rows.map(t => t.entry))
    return { length: groups.length, start: from, rows }
  })
}

/**
 * The Trash's entries, newest first, each the trashed blocks it stands for:
 * exact duplicates from the same place with nothing under them go as one.
 */
function trashGroups(ctx: Ctx): Array<{ ids: string[]; at: number }> {
  const { db } = ctx
  const entries = trashEntries(db, trashShown(db), ids => liveAmong(db, ids))
  if (entries.length === 0) return []
  // Each entry's text, first place and rows, in one read.
  const facts = new Map(
    (
      statement(
        db,
        `SELECT j.value, b.content,
                (SELECT parent_id FROM placements WHERE block_id = j.value ${PAGE_FIRST} LIMIT 1),
                (SELECT COUNT(*) FROM placements WHERE parent_id = j.value),
                (SELECT value_from FROM trash WHERE block_id = j.value AND root_id IS NULL)
           FROM json_each(?) j JOIN blocks b ON b.id = j.value
          WHERE EXISTS (SELECT 1 FROM placements WHERE block_id = j.value)`,
        { raw: true },
      ).all(...ASIDE, JSON.stringify(entries.map(t => t.id))) as Array<[string, string, string | null, number, string | null]>
    ).map(([id, content, parent, children, from]) => [id, { content, parent, children, from }]),
  )
  const groups = new Map<string, { ids: string[]; at: number }>()
  for (const t of entries) {
    const f = facts.get(t.id)
    if (f === undefined) continue
    // A value's entry names its row and field: two of one text from two rows stay two.
    const key = f.children === 0 ? `${String(f.parent)}\u0000${f.content}\u0000${f.from ?? ''}` : `own\u0000${t.id}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, { ids: [t.id], at: t.at })
    else group.ids.push(t.id)
  }
  return [...groups.values()]
}

/**
 * The blocks only `roots` hold: them, and what hangs only under blocks that
 * are theirs. A block with a place outside that set lives on, and so does
 * everything under it: the trashed block reached those rows through a node
 * it only held a place of, and they are that node's. Being under the
 * trashed block is not enough (2026-10-15: a trashed row held a place of
 * twelve Library nodes, read back from history with it, and Empty trash
 * took every row under those nodes).
 *
 * A field that names a node is one of its places, whether or not the node
 * has a row (docs/plans/values-as-places.md): a node a field outside the
 * set names is live through that field, as `liveAmong` reads it, and lives
 * on with its rows. Until 2026-11-25 a node whose only row was under the
 * trashed block went with it while a live node's field named it, and the
 * value was left an empty stub.
 */
function ownedBy(db: Database, roots: readonly string[]): Set<string> {
  const owned = new Set<string>()
  for (const root of roots) for (const id of subtree(db, root)) owned.add(id)
  const keep = new Set(roots)
  const rowParentsOf = statement(db, 'SELECT parent_id FROM placements WHERE block_id = ?', { pluck: true })
  const holdersOf = statement(db, FIELD_HOLDERS_SQL, { pluck: true })
  /**
   * Whether `id` has a place outside the set: a row under a block out of
   * it, or a field of one. The holders are read one at a time and the first
   * one outside ends the read: a node many fields name is settled by one.
   */
  const placedOutside = (id: string): boolean => {
    for (const parent of rowParentsOf.all(id) as Array<string | null>) if (parent === null || !owned.has(parent)) return true
    for (const holder of holdersOf.iterate(id) as Iterable<string>) if (!owned.has(holder)) return true
    return false
  }
  // Each pass lets go of what has a place outside; its rows' only place is
  // then outside too, and the next pass lets go of them.
  for (let changed = true; changed; ) {
    changed = false
    for (const id of owned) {
      if (keep.has(id) || !placedOutside(id)) continue
      owned.delete(id)
      changed = true
    }
  }
  return owned
}

/**
 * Delete `ids` for good: their rows and everything only they held leave the
 * index, with their trash rows and their images' widths. History keeps every
 * version of the org file; the trash file's next save leaves them out.
 *
 * A copy of a Template row that stays (one you typed under, which the
 * row's Delete left where it was) loses its tie to the row going for good:
 * its `template_tag` and `template_source_id` are cleared, as a tag's
 * replace clears them, and it keeps its text and its rows (backlog
 * 01a1fc71-9433, the user's answer of 2026-11-21). Deleting for good has no
 * undo, so neither has this.
 */
export function deleteForGood(ctx: Ctx, ids: readonly string[]): void {
  const { db } = ctx
  const trashed = ids.filter(id => statement(db, 'SELECT 1 FROM trash WHERE block_id = ?', { pluck: true }).get(id) !== undefined)
  if (trashed.length === 0) return
  const owned = [...ownedBy(db, trashed)]
  const gone = new Set(owned)
  const copiesOf = db.prepare('SELECT id FROM blocks WHERE template_source_id = ?').pluck()
  const tied = owned.flatMap(id => (copiesOf.all(id) as string[]).filter(copy => !gone.has(copy)))
  if (tied.length > 0) clearTemplateMarks(ctx, tied)
  compactUnwritten(db, owned)
  const widths = db.prepare('DELETE FROM asset_widths WHERE block_id = ?')
  const covers = db.prepare('DELETE FROM cover_positions WHERE block_id = ?')
  db.transaction(() => {
    for (const id of owned) {
      widths.run(id)
      covers.run(id)
    }
  })()
  settleTrashHeld(db)
  ctx.requestOrgSync()
}

/** Everything in the trash, for good. */
export function emptyTrash(ctx: Ctx): void {
  deleteForGood(ctx, ctx.db.prepare('SELECT block_id FROM trash').pluck().all() as string[])
}

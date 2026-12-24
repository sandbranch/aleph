// The names a renamed node's holders may still show in the files, and the
// rule that reads them (EA15b part 2d, docs/plans/ea15-the-budgets.md,
// decisions 11 to 16).
//
// A rename writes the node's row alone, and `labels_behind` lists the node
// until its holders' files have caught up (migration v40,
// `../org-sync/org-writer.ts`). While it is listed, a label read from a file
// for a value naming it may be a name Aleph wrote there before the rename:
// such a label followed the node then, so it follows it now, and is stored
// empty as a following label is (`followBehind`). A load alone would read it
// as a label of your own.
//
// `labels_behind_names` (migration v42) keeps every name a holder's file can
// hold: the name from before, by the trigger, and each name a render would
// write, by the writer (`recordWrittenNames`). The names a typing passes
// through are never recorded, so a label of your own that equals one stays
// yours. The list written out is the note a rebuild from the files reads
// (`behindNote`, `../labels-note.ts`).

import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { inField } from './node-places.js'
import { deferredIds, deferredLabelsFrom } from './labels.js'
import { labelIsName, nodeValueLabel } from './value-labels.js'

/** A node whose holders' files are behind: the name they are to show, and the names a file may still hold. */
export interface BehindEntry {
  name: string
  was: string[]
}

/** The name a value that follows `id` writes: the one a typing still defers its labels from, else its own; null for a node gone. */
export function writtenName(db: Database, id: string): string | null {
  const row = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(id) as { content: string; kind: string | null } | undefined
  if (row === undefined) return null
  return nodeValueLabel(deferredLabelsFrom(db, id) ?? row.content, row.kind)
}

/**
 * Each listed node's name as a holder rendered now would take it, kept
 * among its names: the writer calls it at every render, so the table holds
 * every name a render wrote into a holder's file. A node whose holders take
 * a name its text no longer has is listed first (`listDeferred`).
 */
export function recordWrittenNames(db: Database): void {
  listDeferred(db)
  const ids = statement(db, 'SELECT id FROM labels_behind', { pluck: true }).all() as string[]
  for (const id of ids) {
    const name = writtenName(db, id)
    if (name !== null) statement(db, 'INSERT OR IGNORE INTO labels_behind_names (id, name) VALUES (?, ?)').run(id, name)
  }
}

/**
 * Each node a typing defers the labels of, listed when a value follows it
 * and the name its holders take, the one from before the typing, is no
 * longer its text's (backlog #91). A value that came to follow it during
 * the typing is rendered with that name, and the trigger that lists a
 * rename (migration v40) saw no write of its text after the value came:
 * listed, the note names it while the typing goes on, and its end catches
 * the holders up.
 */
function listDeferred(db: Database): void {
  for (const id of deferredIds(db)) {
    if (statement(db, 'SELECT 1 FROM labels_behind WHERE id = ?', { pluck: true }).get(id) !== undefined) continue
    const row = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?').get(id) as { content: string; kind: string | null } | undefined
    const from = deferredLabelsFrom(db, id)
    if (row === undefined || from === undefined) continue
    const was = nodeValueLabel(from, row.kind)
    if (was === nodeValueLabel(row.content, row.kind)) continue
    if (statement(db, "SELECT 1 FROM block_property_values WHERE ref_block_id = ? AND value = '' LIMIT 1", { pluck: true }).get(id) === undefined) continue
    listBehind(db, id, was)
  }
}

/** `id`'s holders' files hold its name: it leaves the list, its names with it. */
export function clearBehind(db: Database, id: string): void {
  statement(db, 'DELETE FROM labels_behind WHERE id = ?').run(id)
  statement(db, 'DELETE FROM labels_behind_names WHERE id = ?').run(id)
}

/**
 * List `id` as renamed by a write the trigger doesn't see, a heading a
 * reload read anew (deleted and inserted, F6), with the name it had, `was`:
 * as the trigger does for an update. Nothing when no value names it.
 */
export function listBehind(db: Database, id: string, was: string | null): void {
  if (!inField(db, id)) return
  // The name from before, once, as the node enters the list.
  if (was !== null && statement(db, 'SELECT 1 FROM labels_behind WHERE id = ?', { pluck: true }).get(id) === undefined) {
    statement(db, 'INSERT OR IGNORE INTO labels_behind_names (id, name) VALUES (?, ?)').run(id, was)
  }
  // Listed last, and told again (`told` back to 0).
  statement(db, 'DELETE FROM labels_behind WHERE id = ?').run(id)
  statement(db, 'INSERT INTO labels_behind (id) VALUES (?)').run(id)
}

/**
 * What the index lists as behind, in the order listed: each node with the
 * name its holders are to show and the names a file may still hold, sorted.
 * A node gone has no name, and is left out.
 */
export function behindNote(db: Database): Map<string, BehindEntry> {
  const note = new Map<string, BehindEntry>()
  const ids = statement(db, 'SELECT id FROM labels_behind ORDER BY rowid', { pluck: true }).all() as string[]
  for (const id of ids) {
    const name = writtenName(db, id)
    if (name === null) continue
    const was = statement(db, 'SELECT name FROM labels_behind_names WHERE id = ? ORDER BY name', { pluck: true }).all(id) as string[]
    note.set(id, { name, was })
  }
  return note
}

/**
 * The rule (decision 11): for each node `note` lists, a stored label of a
 * value naming it that is one of the names its holders' files may still
 * hold follows the node, and is stored empty. A Date value's text is its
 * date, and stays. `holders` narrows it to the values of those blocks: the
 * headings a reload read anew. Returns the nodes it emptied a label for.
 */
export function followBehind(db: Database, note: ReadonlyMap<string, BehindEntry>, now: number, holders?: ReadonlySet<string>): string[] {
  const stale: string[] = []
  for (const [id, entry] of note) {
    if (entry.was.length === 0) continue
    const rows = statement(
      db,
      'SELECT v.id, v.value, bp.block_id AS holder FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
        "WHERE v.ref_block_id = ? AND v.value != '' " +
        "AND NOT EXISTS (SELECT 1 FROM property_definitions pd WHERE pd.id = bp.property_id AND pd.type = 'date')",
    ).all(id) as Array<{ id: string; value: string; holder: string }>
    let emptied = false
    for (const row of rows) {
      if (holders !== undefined && !holders.has(row.holder)) continue
      if (!entry.was.some(name => labelIsName(row.value, name))) continue
      statement(db, "UPDATE block_property_values SET value = '', updated_at = ? WHERE id = ?").run(now, row.id)
      emptied = true
    }
    if (emptied) stale.push(id)
  }
  return stale
}

/**
 * List the nodes of `ids` a load found a stale label for, with the names
 * `note` gives them: the index a rebuild builds knows its files are behind,
 * and the session's catch-up writes them. A node with no block is left out.
 */
export function seedBehind(db: Database, note: ReadonlyMap<string, BehindEntry>, ids: Iterable<string>): void {
  for (const id of ids) {
    if (statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true }).get(id) === undefined) continue
    statement(db, 'INSERT OR IGNORE INTO labels_behind (id) VALUES (?)').run(id)
    for (const name of note.get(id)?.was ?? []) statement(db, 'INSERT OR IGNORE INTO labels_behind_names (id, name) VALUES (?, ?)').run(id, name)
  }
}

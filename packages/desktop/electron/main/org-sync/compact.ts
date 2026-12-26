// Drop what the last write left out of the files (P1,
// docs/plans/p1-index-outlives-launch.md).
//
// A load builds the index from the org file and the trash file alone (EA4,
// docs/plans/ea4-trash-from-the-index.md), so a block neither carries is
// gone after it: an empty calendar day the writer prunes, a trashed block
// the Trash never showed (an empty row, a field's own value). An index kept
// across launches still holds their rows, and undo, which needed them, ended
// with the session. The open that skips the load drops them here, their
// trash rows with them, the way the load's wipe would, and then settles the
// blocks something still points at through the load's own passes 5 and 6:
// a link or a value makes one a stub again. A block it drops that a text
// links is named by the link a load reads first (`stubLinksToGone`), since
// pass 5 here reads the kept index's rows in the order they were made.
//
// A field's row outlives its session too (P3,
// docs/plans/p3-tag-changes-without-a-row-per-block.md). A row whose last
// value went stays for the session, so an undo finds it; the file holds no
// line for it. A row a tag stopped binding reads "No tag gives this field any more"
// while the session runs; the file holds its value as a plain one, which a
// load reads back as ad hoc. A field typed by hand stays ad hoc when a tag
// binding it arrives later, where a load makes it the tag's. A hidden mark or
// a view naming a definition in the trash is written by its id and kept; one
// naming a definition gone for good goes (`settleFieldSources`, backlog #1376).
//
// Some blocks drive the rows of others: a property definition (every value
// and binding naming it), a tag block (its colour, its Extends, its task
// setting, its carriers), a `Fields`, `Template` or `Options` container. The
// load settles those through passes this does not repeat, so an index that
// left one out is rebuilt (`needsRebuild`), and so is one whose bindings,
// Extends, child tags or task settings still name a definition or a tag in
// the trash, which a load never keeps (`namesTrashedSchema`).
//
// Delete for good (`compactUnwritten`) settles what a cascade would, since
// the foreign keys are off for the stubs: what a field, a tag or an option
// gone held goes with it, and a definition's holders read as a load reads
// them, fields of their own. Every key to a block or a field is in
// `GONE_KEYS` or `KEPT_FOR_STUBS`, which `trash-view.test.ts` holds
// (docs/plans/blocks-gone-for-good.md, 2026-11-30).

import type { Database } from 'better-sqlite3'
import { FIELDS_KIND, OPTIONS_KIND, TAGS_BLOCK_ID, TEMPLATE_KIND } from '@aleph/org'
import { TRAIL_KIND, parseViewLayout, withShowSettled, now as clockNow } from '@aleph/shared'
import { reconcileLibraryFiling } from '../services/library-filing.js'
import { fieldsOfGoneDefinitions, settleOwedFields } from '../services/tag-fields.js'
import { readShowFields } from '../services/views.js'
import { nodeValueLabel } from '../services/value-labels.js'
import { settleUnheadedBlocks } from './load.js'
import { stubLinksToGone } from './links-to-gone.js'
import { statement } from '../db/statements.js'

/** Every foreign key to a block or a field that Delete for good settles. */
export const GONE_KEYS = [
  'block_hidden_fields.block_id', 'block_hidden_fields.property_id',
  'block_properties.block_id', 'block_properties.property_id',
  'block_search_queries.block_id',
  'block_tags.block_id',
  'block_template_declines.block_id', 'block_template_declines.source_id',
  'block_trails.block_id',
  'block_views.block_id', 'block_views.group_property_id', 'block_views.sort_property_id',
  'placements.block_id', 'placements.parent_id',
  'property_definitions.id',
  'tag_children.child_id', 'tag_children.tag_id',
  'tag_clippings.tag_id',
  'tag_text_formulas.tag_id',
  'built_rows.block_id', 'built_rows.tag_id',
  'tag_colors.tag_id',
  'tag_extends.parent_id', 'tag_extends.tag_id',
  'tag_field_settings.property_id',
  'tag_properties.property_id',
  'tag_tasks.tag_id',
] as const

/** A value keeps the id of the block it names while the block goes: pass 5 makes it a stub again. */
export const KEPT_FOR_STUBS = ['block_property_values.ref_block_id'] as const

/** Whether dropping `ids` needs the load's other passes, so a rebuild. */
export function needsRebuild(db: Database, ids: readonly string[]): boolean {
  if (ids.length === 0) return false
  const drives = db
    .prepare(
      'SELECT EXISTS (SELECT 1 FROM property_definitions WHERE id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_colors WHERE tag_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_extends WHERE tag_id = @id OR parent_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_tasks WHERE tag_id = @id OR field_id = @id OR done_id = @id OR todo_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_clippings WHERE tag_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_text_formulas WHERE tag_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM tag_children WHERE tag_id = @id OR child_id = @id) ' +
        'OR EXISTS (SELECT 1 FROM placements WHERE block_id = @id AND parent_id = @tags) ' +
        'OR EXISTS (SELECT 1 FROM blocks WHERE id = @id AND kind IN (@fields, @template, @options))',
    )
    .pluck()
  return ids.some(
    id => drives.get({ id, tags: TAGS_BLOCK_ID, fields: FIELDS_KIND, template: TEMPLATE_KIND, options: OPTIONS_KIND }) === 1,
  )
}

/**
 * Whether a row names a definition or a tag in the trash: a binding, a tag
 * extending one or taking it for its children, a task setting mapped onto
 * one. The writer leaves each out of both files, so a load reads it as gone,
 * and the open rebuilds once (EA4). A field bound to a definition in the
 * trash is a load's own: its heading links the definition and the trash file
 * holds it (backlog #1366).
 */
export function namesTrashedSchema(db: Database): boolean {
  const trashed = 'IN (SELECT block_id FROM trash)'
  return (
    statement(
      db,
      `SELECT EXISTS (SELECT 1 FROM tag_properties WHERE property_id ${trashed}) ` +
        `OR EXISTS (SELECT 1 FROM tag_extends WHERE parent_id ${trashed}) ` +
        `OR EXISTS (SELECT 1 FROM tag_children WHERE child_id ${trashed}) ` +
        `OR EXISTS (SELECT 1 FROM tag_tasks WHERE field_id ${trashed} OR done_id ${trashed} OR todo_id ${trashed})`,
      { pluck: true },
    ).get() === 1
  )
}

/**
 * Delete `ids` and every row hanging off them, their trash rows with them,
 * then settle what still points at them. Returns the blocks that took a
 * Library entry, which the file does not have yet: the caller writes it when
 * there are any.
 */
export function compactUnwritten(db: Database, ids: readonly string[], now: number = clockNow()): string[] {
  if (ids.length === 0) return []

  // Off, as in the load: a value keeps the id it points at while the block
  // goes, so pass 5 can rebuild the block as a stub. With foreign keys on,
  // the delete would set the reference to NULL and the value would lose it.
  db.pragma('foreign_keys = OFF')
  try {
    return db.transaction(() => {
      db.exec('CREATE TEMP TABLE IF NOT EXISTS compact_ids (id TEXT PRIMARY KEY)')
      db.exec('DELETE FROM compact_ids')
      const insert = db.prepare('INSERT OR IGNORE INTO compact_ids (id) VALUES (?)')
      for (const id of ids) insert.run(id)
      const IN = 'IN (SELECT id FROM compact_ids)'
      // What a load of the files would have in the trash: before the passes
      // below read it.
      db.prepare(`DELETE FROM trash WHERE block_id ${IN}`).run()
      const trashedSet = new Set(db.prepare('SELECT block_id FROM trash').pluck().all() as string[])
      // A definition's holders first, as a load of the files reads them: fields of their own.
      const definitions = db.prepare(`SELECT id FROM property_definitions WHERE id ${IN}`).pluck().all() as string[]
      fieldsOfGoneDefinitions(db, definitions)
      const followed = followedNames(db)
      for (const sql of [
        `DELETE FROM block_property_values WHERE property_id IN (SELECT id FROM block_properties WHERE block_id ${IN})`,
        `DELETE FROM block_properties WHERE block_id ${IN}`,
        `DELETE FROM block_hidden_fields WHERE block_id ${IN} OR property_id ${IN}`,
        `DELETE FROM block_template_declines WHERE block_id ${IN} OR source_id ${IN}`,
        `DELETE FROM block_views WHERE block_id ${IN}`,
        `DELETE FROM block_tags WHERE block_id ${IN}`,
        `DELETE FROM block_search_queries WHERE block_id ${IN}`,
        `DELETE FROM block_trails WHERE block_id ${IN}`,
        `DELETE FROM placements WHERE block_id ${IN} OR parent_id ${IN}`,
        // What a cascade would settle, the foreign keys being off.
        `DELETE FROM tag_properties WHERE property_id ${IN}`,
        `DELETE FROM tag_field_settings WHERE property_id ${IN}`,
        `UPDATE block_views SET sort_property_id = NULL WHERE sort_property_id ${IN}`,
        `UPDATE block_views SET group_property_id = NULL WHERE group_property_id ${IN}`,
        `UPDATE block_views SET card_picture = NULL, card_picture_property_id = NULL WHERE card_picture_property_id ${IN}`,
        `UPDATE tag_tasks SET field_id = NULL, done_id = NULL, todo_id = NULL WHERE field_id ${IN}`,
        `UPDATE tag_tasks SET done_id = NULL WHERE done_id ${IN}`,
        `UPDATE tag_tasks SET todo_id = NULL WHERE todo_id ${IN}`,
        `DELETE FROM tag_colors WHERE tag_id ${IN}`,
        `DELETE FROM tag_extends WHERE tag_id ${IN} OR parent_id ${IN}`,
        `DELETE FROM tag_tasks WHERE tag_id ${IN}`,
        `DELETE FROM tag_clippings WHERE tag_id ${IN}`,
        `DELETE FROM tag_text_formulas WHERE tag_id ${IN}`,
        `DELETE FROM built_rows WHERE block_id ${IN}`,
        `UPDATE built_rows SET tag_id = NULL WHERE tag_id ${IN}`,
        `DELETE FROM tag_children WHERE tag_id ${IN} OR child_id ${IN}`,
        `DELETE FROM property_definitions WHERE id ${IN}`,
        `DELETE FROM blocks WHERE id ${IN}`,
      ]) {
        statement(db, sql).run()
      }
      // A view's sort or group on a field gone goes, in this session, so the record hears it.
      if (definitions.length > 0) settleViews(db)
      db.exec('DELETE FROM compact_ids')
      const nameEmpty = db.prepare("UPDATE block_property_values SET value = ? WHERE ref_block_id = ? AND value = ''")
      for (const [id, name] of followed) nameEmpty.run(name, id)

      // A block dropped that a text links, named by the link a load reads first (#1971).
      const filed = [...stubLinksToGone(db, now, ids, 'linked'), ...settleUnheadedBlocks(db, now, trashedSet)]
      if (filed.length > 0) reconcileLibraryFiling({ db, requestOrgSync: () => {} }, ...filed)
      return filed
    })()
  } finally {
    db.pragma('foreign_keys = ON')
  }
}

/**
 * The name each node going (`compact_ids`) shows in the values that follow
 * it, their labels stored empty (EA15b part 2a). The holders' lines write
 * that name, and a load makes the node again from the first one, so the
 * compaction writes it into those labels once the node is gone: pass 5 makes
 * the node again with its name, and its row empties the labels again
 * (migration v40's trigger), as a load stores them (backlog #64).
 */
function followedNames(db: Database): Map<string, string> {
  const rows = db
    .prepare(
      "SELECT DISTINCT b.id, b.content, b.kind FROM blocks b JOIN block_property_values v ON v.ref_block_id = b.id WHERE b.id IN (SELECT id FROM compact_ids) AND v.value = ''",
    )
    .all() as Array<{ id: string; content: string; kind: string | null }>
  return new Map(rows.map(r => [r.id, nodeValueLabel(r.content, r.kind)]))
}

/**
 * Each field's row as a load of the file would give it: a row with no value
 * is not in the file, so it goes; a row's source is `tag` when a tag of its
 * block binds it and `adhoc` otherwise; a hidden mark on a definition gone
 * for good goes, and one in the trash stays, as its file names it by its id. The rows are the ones the last session's writes
 * logged (`settleOwedFields`, EA15b part 6).
 */
export function settleFieldSources(db: Database): void {
  settleOwedFields(db)
  db.prepare(
    'DELETE FROM block_hidden_fields WHERE property_id NOT IN (SELECT id FROM property_definitions)',
  ).run()
  // A Template row taken out of a block names a row in the index, as a load
  // of the files reads it (docs/plans/template-rows-you-delete.md).
  db.prepare(
    'DELETE FROM block_template_declines WHERE source_id NOT IN (SELECT id FROM blocks) OR block_id NOT IN (SELECT id FROM blocks)',
  ).run()
  settleViews(db)
}

/**
 * A trail's question as the file keeps it (TQ3): a block that is no longer
 * a trail keeps its row in the session, for an undo that turns it back, and
 * the file writes no `:FROM:` or `:TO:` for it, so the row goes.
 */
export function settleTrails(db: Database): void {
  db.prepare(`DELETE FROM block_trails WHERE block_id NOT IN (SELECT id FROM blocks WHERE kind = '${TRAIL_KIND}')`).run()
}

/**
 * A search node's question as the file keeps it: a block turned into a code
 * block or a quote keeps its query in the session, for an undo that turns
 * it back, and the file writes `:QUERY:` for a search node alone, so the
 * row goes.
 */
export function settleSearchQueries(db: Database): void {
  db.prepare("DELETE FROM block_search_queries WHERE block_id NOT IN (SELECT id FROM blocks WHERE kind = 'search')").run()
}

/**
 * A view as the file keeps it (V1): a field gone for good is named by
 * nothing, so the sort or the group on it goes, and so does its place among
 * the fields the rows show; a shown list left equal to the default is the
 * default, and a view left with nothing goes too. A field in the trash stays,
 * as the file names it by its id (backlog #1376). So does a card's picture.
 */
function settleViews(db: Database): void {
  const gone = (col: string) => `${col} IS NOT NULL AND ${col} NOT IN (SELECT id FROM property_definitions)`
  db.prepare(`UPDATE block_views SET sort_by = NULL, sort_property_id = NULL, sort_desc = 0 WHERE ${gone('sort_property_id')} OR (sort_by = 'field' AND sort_property_id IS NULL)`).run()
  db.prepare(`UPDATE block_views SET group_property_id = NULL WHERE ${gone('group_property_id')}`).run()
  // A card's picture from a field gone for good: the cards take their covers, which the file writes nothing for.
  db.prepare(
    `UPDATE block_views SET card_picture = NULL, card_picture_property_id = NULL WHERE ${gone('card_picture_property_id')} OR (card_picture LIKE 'field%' AND card_picture_property_id IS NULL)`,
  ).run()
  const defined = db.prepare('SELECT 1 FROM property_definitions WHERE id = ?').pluck()
  const setShown = db.prepare('UPDATE block_views SET show_fields = ? WHERE block_id = ?')
  for (const r of statement(db, 'SELECT block_id, sort_by, sort_property_id, show_fields, layout FROM block_views WHERE show_fields IS NOT NULL')
    .all() as Array<{ block_id: string; sort_by: string | null; sort_property_id: string | null; show_fields: string; layout: string | null }>) {
    const sort = r.sort_by === 'field' && r.sort_property_id !== null ? { by: 'field' as const, propertyId: r.sort_property_id, desc: false } : null
    const fields = (readShowFields(r.show_fields) ?? []).filter(id => defined.get(id) !== undefined)
    const layout = parseViewLayout(r.layout)
    const settled = withShowSettled({ sort, showFields: fields, ...(layout === null ? {} : { layout }) }).showFields
    const json = settled === null ? null : JSON.stringify(settled)
    if (json !== r.show_fields) setShown.run(json, r.block_id)
  }
  db.prepare(
    'DELETE FROM block_views WHERE sort_by IS NULL AND group_property_id IS NULL AND hide_done = 0 AND show_path = 0 AND where_query IS NULL AND layout IS NULL AND card_picture IS NULL AND numbered = 0 ' +
      "AND (show_fields IS NULL OR show_fields = '[]')",
  ).run()
}

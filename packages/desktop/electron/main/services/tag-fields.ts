// A tagged block's fields (docs/plans/p3-tag-changes-without-a-row-per-block.md).
//
// A block's fields are derived from its tags as it is read: each tag's
// bindings, its own and inherited. A `block_properties` row is stored only
// when a value is, so binding a field, unbinding one and changing a tag's
// Extends write nothing per block. Until P3 (2026-10-05) every tagged block
// held an empty row per field, and those changes wrote one to every block
// the tag reached.
//
// An empty field's id is computed from the block and the definition
// (`fieldRowId`), and the first value written creates the row under it
// (`ensureFieldRow`). So the id the renderer holds, and every undo step that
// names it, stays valid whether the row exists or not.

import type { Database } from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { TAGS_BLOCK_ID, type FieldAddress, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { restTriggers } from '../db/triggers.js'
import { AppError } from './context.js'
import { effectiveFieldIds } from './tag-lineage.js'

/** The namespace of `fieldRowId`'s name-based UUIDs. */
const FIELD_ROW_NAMESPACE = Buffer.from('a1e9d3c4b5f64e7a8b9c0d1e2f3a4b5c', 'hex')

/** A name-based UUID (version 5): the same for the same name in the same namespace, on every computer. */
export function nameBasedId(namespace: Buffer, name: string): string {
  const hash = createHash('sha1').update(namespace).update(name).digest()
  hash[6] = (present(hash[6]) & 0x0f) | 0x50
  hash[8] = (present(hash[8]) & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * The id of `propertyId`'s field on `blockId`: a name-based UUID (version 5),
 * the same on every read, so an empty field keeps its id until its first
 * value stores the row under it.
 */
export function fieldRowId(blockId: string, propertyId: string): string {
  return nameBasedId(FIELD_ROW_NAMESPACE, `${blockId}/${propertyId}`)
}

/**
 * The fields `blockId`'s tags give it, in the order it reads them: for each
 * tag in the order the block got them, the tag's effective fields (inherited
 * ones first, farthest ancestor first, then its own in `Fields` order). Each
 * field once.
 */
function boundFieldIds(db: Database, blockId: string): string[] {
  const tags = tagsInOrder(db, blockId)
  if (tags.length === 1) return effectiveFieldIds(db, present(tags[0]))
  return [...fieldsByTag(db, tags).keys()]
}

/**
 * The same fields, in the same order, each with the tag that brings it: the
 * first tag of the block whose effective fields hold it.
 */
export function boundFieldTags(db: Database, blockId: string): Map<string, string> {
  return fieldsByTag(db, tagsInOrder(db, blockId))
}

function tagsInOrder(db: Database, blockId: string): string[] {
  return statement(db, 'SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag ASC', {
    pluck: true,
  }).all(blockId) as string[]
}

function fieldsByTag(db: Database, tags: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const tag of tags) {
    for (const pid of effectiveFieldIds(db, tag)) if (!out.has(pid)) out.set(pid, tag)
  }
  return out
}

/** Whether a tag of `blockId` binds `propertyId`, directly or through a tag it extends. */
export function isBoundOn(db: Database, blockId: string, propertyId: string): boolean {
  return boundFieldIds(db, blockId).includes(propertyId)
}

/** A node's row holding a name as a loose field or a live definition's (`?` the node, then the name). */
const LIVE_NAME_ON_NODE =
  'SELECT id FROM block_properties WHERE block_id = ? AND key = ? ' +
  'AND (property_id IS NULL OR property_id NOT IN (SELECT block_id FROM trash)) ORDER BY property_id IS NULL LIMIT 1'

/**
 * The field's stored row, created when it has none yet, and its id. A new
 * row takes the address's id, and the source the read would give it: `tag`
 * when a tag of the block binds the field, `adhoc` otherwise. A field that
 * gets a row is shown, so its hidden mark goes.
 */
export function ensureFieldRow(db: Database, field: FieldAddress, now: number): string {
  if (statement(db, 'SELECT 1 FROM block_properties WHERE id = ?').get(field.id) !== undefined) return field.id
  if (field.propertyId === null) throw AppError.notFound(field.id)
  const rowOf = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?', {
    pluck: true,
  })
  const existing = rowOf.get(field.blockId, field.propertyId) as string | undefined
  if (existing !== undefined) return existing
  const name = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(field.propertyId) as
    | string
    | undefined
  if (name === undefined) throw AppError.notFound(field.propertyId)
  // A node holds one live field of a name: a loose field or a live field's row of the name refuses it. A field
  // in the Trash holds no name, so its row stays beside the new one (backlog #1374).
  if (statement(db, LIVE_NAME_ON_NODE).get(field.blockId, name) !== undefined) {
    throw AppError.invalidInput(`Another property on this node is called "${name}".`)
  }
  const source = isBoundOn(db, field.blockId, field.propertyId) ? 'tag' : 'adhoc'
  statement(
    db,
    'INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) ' +
      "VALUES (?, ?, ?, '', ?, ?, ?, ?)",
  ).run(field.id, field.blockId, name, source, field.propertyId, now, now)
  statement(db, 'DELETE FROM block_hidden_fields WHERE block_id = ? AND property_id = ?').run(
    field.blockId,
    field.propertyId,
  )
  return field.id
}


/**
 * The stored rows a tag of their block binds, by the properties kept for the
 * tag through its lineage (migration v52); a tag with no live tag block counts
 * by its own bindings, as the read counts it.
 */
const BOUND_ROWS_SQL =
  'SELECT bp.id FROM block_properties bp ' +
  'JOIN block_tags bt ON bt.block_id = bp.block_id ' +
  'JOIN (SELECT tag, property_id FROM effective_tag_properties ' +
  '      UNION SELECT tag, property_id FROM tag_properties) e ' +
  '  ON e.tag = bt.tag AND e.property_id = bp.property_id'

/**
 * The stored rows of a chunk of the logged blocks (`@chunk`, their ids as
 * JSON) that a tag of their block binds. The join starts from the chunk's
 * ids, so its reads are those blocks' rows, however many rows the index
 * holds.
 */
const BOUND_CHUNK_SQL =
  'SELECT bp.id FROM json_each(@chunk) o ' +
  'CROSS JOIN block_properties bp ON bp.block_id = o.value ' +
  'CROSS JOIN block_tags bt ON bt.block_id = bp.block_id ' +
  'JOIN (SELECT tag, property_id FROM effective_tag_properties ' +
  '      UNION SELECT tag, property_id FROM tag_properties) e ' +
  '  ON e.tag = bt.tag AND e.property_id = bp.property_id'

/** The chunk's blocks, as a statement's `IN`. */
const IN_CHUNK = 'block_id IN (SELECT value FROM json_each(@chunk))'

/**
 * The logged blocks a turn settles (E104, docs/plans/e104-relaunch-fields-owed.md):
 * about 3 field rows a block and 38 µs a block at a million blocks, so about
 * 40 ms a turn.
 */
export const OWED_CHUNK = 1_000

/**
 * Each stored row's source as a load of the file gives it: `tag` when a tag
 * of the block binds its field, `adhoc` otherwise. The read decides a
 * field's source while the session runs, and keeps a row a tag stopped
 * binding as "No tag gives this field any more" (`trashed`) by its stored `tag`; this
 * settles that at the load, after the tags' Extends are in, and at the open
 * that skips the load (`settleOwedChunk`). Rows already right are left
 * alone, so the writer's triggers see nothing.
 */
export function settleStoredSources(db: Database, among?: readonly string[]): void {
  // A reload's (EA11): the rows of the blocks it touched.
  const only = among === undefined ? '' : ' AND block_id IN (SELECT value FROM json_each(@among))'
  const params = among === undefined ? {} : { among: JSON.stringify(among) }
  const bound = among === undefined ? BOUND_ROWS_SQL : `${BOUND_ROWS_SQL} WHERE bp.block_id IN (SELECT value FROM json_each(@among))`
  statement(db, `UPDATE block_properties SET source = 'tag' WHERE source != 'tag'${only} AND id IN (${bound})`).run(params)
  statement(db, `UPDATE block_properties SET source = 'adhoc' WHERE source != 'adhoc'${only} AND id NOT IN (${bound})`).run(params)
}

/**
 * The fields that held a definition now gone, as a load of the files reads
 * them: each a field of its own on its row, by the name it had (the key a
 * rename keeps), with its values. The files write it as a heading with that
 * name and no link (docs/plans/blocks-gone-for-good.md, 2026-11-30). On a
 * node that holds a live field of that name, or a field of its own by it,
 * the row joins that one, its values after the field's own (backlog #1374):
 * a node holds one live field of a name, and a load reads the name so.
 */
export function fieldsOfGoneDefinitions(db: Database, ids: readonly string[]): void {
  if (ids.length === 0) return
  const gone = JSON.stringify(ids)
  // The rows that meet a name on their node: a live or loose row of it, or a gone row before them of it.
  const joining = statement(
    db,
    'SELECT bp.id, bp.block_id, bp.key FROM block_properties bp WHERE bp.property_id IN (SELECT value FROM json_each(@gone)) AND EXISTS (' +
      'SELECT 1 FROM block_properties o WHERE o.block_id = bp.block_id AND o.key = bp.key AND o.id != bp.id AND (' +
      'o.property_id IS NULL OR o.property_id NOT IN (SELECT block_id FROM trash) AND o.property_id NOT IN (SELECT value FROM json_each(@gone)) ' +
      'OR o.property_id IN (SELECT value FROM json_each(@gone)) AND o.rowid < bp.rowid)) ORDER BY bp.rowid',
  ).all({ gone }) as Array<{ id: string; block_id: string; key: string }>
  const loose = statement(
    db,
    "UPDATE block_properties SET property_id = NULL, source = 'adhoc' WHERE property_id IN (SELECT value FROM json_each(?)) AND id NOT IN (SELECT value FROM json_each(?))",
  )
  loose.run(gone, JSON.stringify(joining.map((r) => r.id)))
  // The live field of the name first, else the field of its own by it.
  const into = statement(
    db,
    'SELECT id FROM block_properties WHERE block_id = @block AND key = @key AND id != @id AND (property_id IS NULL OR ' +
      'property_id NOT IN (SELECT block_id FROM trash) AND property_id NOT IN (SELECT value FROM json_each(@gone))) ORDER BY property_id IS NULL LIMIT 1',
    { pluck: true },
  )
  for (const row of joining) moveFieldValues(db, row.id, present(into.get({ block: row.block_id, key: row.key, id: row.id, gone }) as string | undefined))
}

/**
 * A field row's values moved into another row of its node, after that row's
 * own and in their order (positions are unique per row), and the emptied row
 * gone: two fields of a name on a node become one.
 */
export function moveFieldValues(db: Database, fromRowId: string, toRowId: string): void {
  const last = statement(db, 'SELECT COALESCE(MAX(position), -1) FROM block_property_values WHERE property_id = ?', { pluck: true }).get(toRowId) as number
  const first = statement(db, 'SELECT COALESCE(MIN(position), 0) FROM block_property_values WHERE property_id = ?', { pluck: true }).get(fromRowId) as number
  statement(db, 'UPDATE block_property_values SET property_id = ?, position = position - ? + ? WHERE property_id = ?').run(toRowId, first, last + 1, fromRowId)
  statement(db, 'DELETE FROM block_properties WHERE id = ?').run(fromRowId)
}

/** A field's row with no value: the file holds no line for it, so a load builds none. */
const NO_VALUE = 'NOT EXISTS (SELECT 1 FROM block_property_values v WHERE v.property_id = block_properties.id)'

/**
 * Every field's row as a load of the files gives it, whatever the log
 * holds: a row with no value goes, and each row's source is settled. What
 * `settleOwedFields` runs on an index made before the log, and what
 * `fields-owed.test.ts` holds the log's settle to.
 */
export function settleEveryField(db: Database): void {
  statement(db, `DELETE FROM block_properties WHERE ${NO_VALUE}`).run()
  settleStoredSources(db)
}

/**
 * The blocks a logged tag stands for, read into the log: a tag whose
 * bindings changed, by name (`t`), and a tag's block whose Extends, place
 * under Tags, name or trash changed (`x`). From the logged blocks and the
 * tag blocks the logged names name, down the Extends edges as they stand,
 * live or not: every tag whose inherited fields can have changed is among
 * them, since a tag whose way up changed has a changed edge or a changed
 * tag on it, each logged with the tag below it. Then each block carrying
 * one of those tags' names, or a logged name.
 */
function readInTagCarriers(db: Database): void {
  if (statement(db, "SELECT EXISTS (SELECT 1 FROM fields_owed WHERE kind IN ('t', 'x'))", { pluck: true }).get() !== 1) return
  const names = statement(
    db,
    `WITH RECURSIVE below(id) AS (
         SELECT id FROM fields_owed WHERE kind = 'x'
         UNION
         SELECT p.block_id FROM placements p JOIN blocks b ON b.id = p.block_id
          WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content IN (SELECT id FROM fields_owed WHERE kind = 't')
         UNION
         SELECT e.tag_id FROM below JOIN tag_extends e ON e.parent_id = below.id
       )
       SELECT content FROM blocks WHERE id IN (SELECT id FROM below)
       UNION SELECT id FROM fields_owed WHERE kind = 't'`,
    { pluck: true },
  ).all() as string[]
  statement(
    db,
    "INSERT OR IGNORE INTO fields_owed (kind, id) SELECT DISTINCT 'b', block_id FROM block_tags WHERE tag IN (SELECT value FROM json_each(?))",
  ).run(JSON.stringify(names))
}

/**
 * The logged tags read in as the blocks carrying them (`readInTagCarriers`),
 * and taken from the log: what is left names blocks alone, for
 * `settleOwedChunk` to settle a chunk at a time. In the caller's
 * transaction when there is one, its own otherwise.
 */
export function expandOwedFields(db: Database): void {
  const expand = () => {
    readInTagCarriers(db)
    statement(db, "DELETE FROM fields_owed WHERE kind IN ('t', 'x')").run()
  }
  if (db.inTransaction) expand()
  else db.transaction(expand)()
}

/**
 * A turn of the settle (E104): the field rows of up to `max` logged blocks
 * settled as a load of the files builds them, a row with no value gone and
 * each source `tag` or `adhoc`, and those blocks taken from the log. Answers
 * whether logged blocks remain. In the caller's transaction when there is
 * one, its own otherwise. The chunk's writes find their block still logged,
 * so they log nothing new; a turn settles a block's rows or leaves it
 * logged, so a stop between turns leaves the rest for the next open.
 */
export function settleOwedChunk(db: Database, max: number = OWED_CHUNK): boolean {
  const turn = (): boolean => {
    const ids = statement(db, "SELECT id FROM fields_owed WHERE kind = 'b' LIMIT ?", { pluck: true }).all(max) as string[]
    if (ids.length === 0) return false
    const params = { chunk: JSON.stringify(ids) }
    statement(db, `DELETE FROM block_properties WHERE ${IN_CHUNK} AND ${NO_VALUE}`).run(params)
    statement(db, `UPDATE block_properties SET source = 'tag' WHERE source != 'tag' AND ${IN_CHUNK} AND id IN (${BOUND_CHUNK_SQL})`).run(params)
    statement(db, `UPDATE block_properties SET source = 'adhoc' WHERE source != 'adhoc' AND ${IN_CHUNK} AND id NOT IN (${BOUND_CHUNK_SQL})`).run(params)
    statement(db, "DELETE FROM fields_owed WHERE kind = 'b' AND id IN (SELECT value FROM json_each(@chunk))").run(params)
    return statement(db, "SELECT EXISTS (SELECT 1 FROM fields_owed WHERE kind = 'b')", { pluck: true }).get() === 1
  }
  return db.inTransaction ? turn() : db.transaction(turn)()
}

/**
 * The field rows the last session left as a load of the files would not
 * build them, settled (EA15b part 6, docs/plans/ea15-the-budgets.md, E32):
 * a row with no value goes, and each row's source is `tag` when a tag of
 * its block binds it and `adhoc` otherwise. Migration v46's triggers log
 * what a write can leave with such a row, on every connection that writes:
 * a block, a tag whose bindings changed, a tag's block whose place among
 * the tags changed. This settles the rows of the logged blocks, and of the
 * blocks carrying a logged tag or a tag that extends it, and no others:
 * with nothing logged it runs one read. An index made before the log
 * settles every row once (`all`), as each open did until then. One settle
 * at two speeds (E104): here every turn in one transaction, `chunk` blocks
 * a turn; before an open that owes more than a turn, each turn in its own
 * (`../open-settle.ts`).
 */
export function settleOwedFields(db: Database, chunk: number = OWED_CHUNK): void {
  if (statement(db, 'SELECT EXISTS (SELECT 1 FROM fields_owed)', { pluck: true }).get() !== 1) return
  const settle = () => {
    if (statement(db, "SELECT EXISTS (SELECT 1 FROM fields_owed WHERE kind = 'all')", { pluck: true }).get() === 1) settleEveryField(db)
    else {
      expandOwedFields(db)
      while (settleOwedChunk(db, chunk)) {
        // Each turn takes its chunk from the log.
      }
    }
    // Last: the rows it wrote were logged again as it wrote them.
    statement(db, 'DELETE FROM fields_owed').run()
  }
  if (db.inTransaction) settle()
  else db.transaction(settle)()
}

/**
 * The log's triggers taken off for a load; the function puts them back, the
 * log empty: a load settles every row itself, and is what the log's settle
 * is held to.
 */
export function restFieldsOwedTriggers(db: Database): () => void {
  const back = restTriggers(db, 'fields_owed_*')
  return () => {
    statement(db, 'DELETE FROM fields_owed').run()
    back()
  }
}

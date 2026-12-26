// A node's values: its properties read, a value added, rebound, removed and
// reordered, and a field shown again on the node (docs/plans/split-blocks.md,
// seam 11). A field hidden removes its values, in value-removal.ts. The
// values a field suggests are in property-value-suggestions.ts.
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { randomUUID } from 'node:crypto'
import { statement } from '../db/statements.js'
import { touchFieldOwner } from './field-edited.js'
import { pluckGet } from './sql-rows.js'
import { readDeclaration, fieldSetBy } from './property-definitions.js'
import {
  newBlockId,
  repeaterOf,
  parseOrgDate,
  formatRepeater,
  type BlockProperty,
  type PropertyValue,
  type PropertySource,
  type PrimitiveType,
  type FieldAddress,
  type ReboundValue,
  type ValuesMode,
  now as clockNow,
} from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { resolveCanonicalTarget } from './canonical.js'
import { stripOrgLinks } from './org-links.js'
import { reconcileLibraryFiling, reconcileLibraryFilingOf, valueTargets } from './library-filing.js'
import { requiredFieldIds } from './tag-lineage.js'
import { boundFieldTags, fieldRowId, ensureFieldRow } from './tag-fields.js'
import { syncBoxFromFieldRow } from './tag-tasks.js'
import { sourceOf } from './node-sources.js'
import { fieldCount } from './node-places.js'
import { placeholders, quoteIdent } from '../db/sql.js'

/** Definitions by id, with what an empty field shows of each, for a JSON list of ids; none in the trash. */
const DEFINITIONS_SQL = `SELECT pd.id, b.content, pd.type, pd.multi, pd.values_mode, pd.suggest_saved, b.created_at, b.updated_at
   FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id
  WHERE pd.id IN (SELECT value FROM json_each(?))
    AND pd.id NOT IN (SELECT block_id FROM trash)`

/**
 * A field of `blockId` with no stored row yet, from its definition's row in
 * `DEFINITIONS_SQL`: it reads under the id its first value creates the row with.
 */
function emptyField(
  ctx: Ctx,
  blockId: string,
  def: unknown[],
  { source, required, fromTag }: { source: PropertySource; required: boolean; fromTag: string | null },
): BlockProperty {
  const propertyId = def[0] as string
  const type = def[2] as PrimitiveType
  const declaration = readDeclaration(def, 4)
  const setter = valueRowSource(ctx, propertyId, type, declaration.valuesMode)
  return {
    id: fieldRowId(blockId, propertyId),
    blockId,
    propertyId,
    key: def[1] as string,
    propertyType: type,
    propertyMulti: (def[3] as number) !== 0,
    propertyValuesMode: declaration.valuesMode,
    propertySuggestSaved: declaration.suggestSaved,
    ...setter,
    isRequired: required && setter.propertySetBy === null,
    source,
    fromTag,
    values: [],
    createdAt: def[6] as number,
    updatedAt: def[7] as number,
  }
}

/**
 * A field given to a node by hand (Add property…, docs/plans/ad-hoc-keys.md),
 * before its first value: the definition's empty field on the block, `adhoc`
 * unless a tag of the block binds it. The window holds it until a value is
 * written, which makes its row (`ensureFieldRow`); nothing is stored before.
 * Null when the definition is gone or in the trash.
 */
export function getEmptyField(ctx: Ctx, blockId: string, propertyId: string): BlockProperty | null {
  const def = statement(ctx.db, DEFINITIONS_SQL, { raw: true }).get(JSON.stringify([propertyId])) as unknown[] | undefined
  if (def === undefined) return null
  const fromTag = boundFieldTags(ctx.db, blockId).get(propertyId) ?? null
  return emptyField(ctx, blockId, def, { source: fromTag === null ? 'adhoc' : 'tag', required: false, fromTag })
}

/**
 * A block's fields (docs/plans/p3-tag-changes-without-a-row-per-block.md).
 *
 * For each tag of the block, in the order the block got them, the tag's
 * effective fields, each once (`boundFieldTags`), each joined to its stored
 * row when it has one. An empty field has none: it reads under the id its
 * first value creates the row with (`fieldRowId`). The fields the block
 * hides are left out of that run and come last, marked `hidden`, with no
 * values, for the section's tray. Then the stored rows no tag of the block
 * binds, in the order they were made: a hand-added key reads `adhoc`, and a
 * row that came through a tag that has since stopped binding it reads
 * `trashed` ("No tag gives this field any more") until the next open.
 *
 * A definition in the trash is left out, so its field leaves every block
 * when it is trashed and comes back, values and all, with it.
 */
export function getBlockProperties(ctx: Ctx, blockId: string): BlockProperty[] {
  const { db } = ctx
  const fieldTags = boundFieldTags(db, blockId)
  const bound = [...fieldTags.keys()]
  const stored = statement(
    db,
    `SELECT bp.id, bp.block_id, bp.key, bp.source, bp.property_id,
            bp.created_at, bp.updated_at,
            COALESCE(pd.type, 'free'), COALESCE(pd.multi, 1),
            COALESCE(pd.values_mode, 'freeform'), COALESCE(pd.suggest_saved, 1)
       FROM block_properties bp
       LEFT JOIN property_definitions pd ON pd.id = bp.property_id
      WHERE bp.block_id = ?
        AND (bp.property_id IS NULL
             OR bp.property_id NOT IN (SELECT block_id FROM trash))
      ORDER BY bp.created_at ASC, bp.rowid ASC`,
    { raw: true },
  ).all(blockId) as unknown[][]
  if (bound.length === 0 && stored.length === 0) return []

  const storedByDef = new Map<string, unknown[]>()
  for (const row of stored) if (row[4] !== null) storedByDef.set(row[4] as string, row)
  // The definitions of the bound fields with no row yet, for their name and
  // declaration. The id list goes in as JSON, so the statement is one text.
  const missing = bound.filter((pid) => !storedByDef.has(pid))
  const defs = new Map<string, unknown[]>()
  if (missing.length > 0) {
    for (const row of statement(db, DEFINITIONS_SQL, { raw: true }).all(JSON.stringify(missing)) as unknown[][]) {
      defs.set(row[0] as string, row)
    }
  }
  const hidden =
    missing.length > 0
      ? new Set(statement(db, 'SELECT property_id FROM block_hidden_fields WHERE block_id = ?', { pluck: true }).all(blockId) as string[])
      : new Set<string>()
  // Required when some tag of the block marks it so, by the nearest binding
  // up the tag's lineage (T7).
  const required = bound.length > 0 ? requiredFieldIds(db, blockId) : new Set<string>()

  // Every stored row's values, in one query.
  const valuesMap = new Map<string, PropertyValue[]>()
  if (stored.length > 0) {
    for (const row of statement(
      db,
      `SELECT bpv.property_id, bpv.id, bpv.value, bpv.ref_block_id,
              bpv.position, bpv.created_at, bpv.updated_at,
              CASE WHEN vb.content LIKE '<%' THEN vb.content END
         FROM block_property_values bpv
         LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id
        WHERE bpv.property_id IN (SELECT id FROM block_properties WHERE block_id = ?)
        ORDER BY bpv.property_id, bpv.position ASC`,
      { raw: true },
    ).all(blockId) as unknown[][]) {
      const propId = row[0] as string
      const pv: PropertyValue = {
        id: row[1] as string,
        propertyId: propId,
        // As stored: empty while it follows its node (EA15b part 2). The
        // window draws a value naming a node as the node's own row.
        value: row[2] as string,
        refBlockId: row[3] as string | null,
        position: row[4] as number,
        createdAt: row[5] as number,
        updatedAt: row[6] as number,
      }
      // A Date value's repeater, read off its stamp (DT4).
      const stamp = row[7] as string | null
      const repeat = stamp === null ? null : repeaterOf(parseOrgDate(stamp)?.cookies ?? '')
      if (repeat !== null) pv.repeat = formatRepeater(repeat)
      const list = valuesMap.get(propId)
      if (list === undefined) valuesMap.set(propId, [pv])
      else list.push(pv)
    }
  }

  const fromRow = (row: unknown[], source: PropertySource): BlockProperty => {
    const id = row[0] as string
    const propertyId = row[4] as string | null
    const type = row[7] as PrimitiveType
    // An ad-hoc property has no definition, so COALESCE supplies the
    // defaults: accept anything, offer what has been used before.
    const declaration = readDeclaration(row, 9)
    const setter = valueRowSource(ctx, propertyId, type, declaration.valuesMode)
    return {
      id,
      blockId: row[1] as string,
      propertyId,
      key: row[2] as string,
      propertyType: type,
      propertyMulti: (row[8] as number) !== 0,
      propertyValuesMode: declaration.valuesMode,
      propertySuggestSaved: declaration.suggestSaved,
      ...setter,
      // A field a variable or a formula sets is never the user's to fill.
      isRequired: propertyId !== null && required.has(propertyId) && setter.propertySetBy === null,
      source,
      fromTag: propertyId === null ? null : (fieldTags.get(propertyId) ?? null),
      values: valuesMap.get(id) ?? [],
      createdAt: row[5] as number,
      updatedAt: row[6] as number,
    }
  }
  const fromDef = (def: unknown[]): BlockProperty => {
    const propertyId = def[0] as string
    return emptyField(ctx, blockId, def, { source: 'tag', required: required.has(propertyId), fromTag: fieldTags.get(propertyId) ?? null })
  }

  const shown: BlockProperty[] = []
  const hiddenFields: BlockProperty[] = []
  const used = new Set<string>()
  for (const pid of bound) {
    const row = storedByDef.get(pid)
    if (row !== undefined) {
      used.add(row[0] as string)
      shown.push(fromRow(row, 'tag'))
      continue
    }
    const def = defs.get(pid)
    if (def === undefined) continue
    if (hidden.has(pid)) hiddenFields.push({ ...fromDef(def), hidden: true })
    else shown.push(fromDef(def))
  }
  for (const row of stored) {
    if (used.has(row[0] as string)) continue
    shown.push(fromRow(row, row[3] === 'adhoc' ? 'adhoc' : 'trashed'))
  }
  return [...shown, ...hiddenFields]
}

/**
 * Add a value to a field. An empty tag field has no row yet, so the call
 * names the field by its address, and the first value creates the row
 * under the address's id (./tag-fields.ts). A value given no node
 * (`refBlockId` null) gets a block of its own holding its text, placed
 * nowhere, as a load gives every value it reads (`org-sync/load.ts`): an
 * index holding a value with no block was one no load of its files builds
 * (backlog #1324).
 */
export function addPropertyValue(
  ctx: Ctx,
  field: FieldAddress,
  value: string,
  refBlockId: string | null,
  /** The value's id, where the caller makes it: a move's fill (./field-from-parent.ts). */
  id?: string,
): PropertyValue {
  const { db } = ctx
  const now = clockNow()
  const propertyId = ensureFieldRow(db, field, now)
  const maxPos = pluckGet<number>(db, 'SELECT COALESCE(MAX(position), -1) FROM block_property_values WHERE property_id = ?', propertyId) ?? -1
  const position = maxPos + 1
  const valId = id ?? randomUUID()
  // Defensive: callers pass plain text in `value`, but if pill source
  // ever leaks in we'd round-trip into the same nested-link corruption
  // that updateBlock guards against. Strip pills here too.
  const stripped = stripOrgLinks(value)
  // The value's own block holds the text as given, links and all, as a load's does.
  const ref = refBlockId ?? ownValueBlock(db, value, now)
  db.prepare(
    'INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) ' + 'VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(valId, propertyId, stripped, ref, position, now, now)
  db.prepare('UPDATE block_properties SET value = ?, updated_at = ? WHERE id = ?').run(stripped, now, propertyId)
  touchFieldOwner(db, propertyId, now)
  // A field a tag maps the checkbox onto ticks or unticks it (T9).
  syncBoxFromFieldRow(db, propertyId, now)
  // A field that holds a node with a row elsewhere is one of its places, and
  // files it in the Library as a second row would; a value typed here for
  // the first time files nothing (your answer of 2026-11-19,
  // docs/plans/exact-clones.md).
  if (refBlockId !== null) reconcileLibraryFiling(ctx, refBlockId)
  ctx.requestOrgSync()
  return {
    id: valId,
    propertyId,
    value: stripped,
    refBlockId: ref,
    position,
    createdAt: now,
    updatedAt: now,
  }
}

/** A value's block of its own, holding `content`, placed nowhere, as every value the app makes has. */
function ownValueBlock(db: Ctx['db'], content: string, now: number): string {
  const id = newBlockId(now)
  statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(id, content, now, now)
  return id
}

/**
 * Repoint a property value to an existing block — the value-field analog of
 * "convert to clone" for outline rows. Used when a value's content reduces
 * to a single `[[id:UUID][label]]` link: instead of leaving the value as an
 * orphan block whose content happens to be a pill, we swap the value's
 * `ref_block_id` to the linked block (filing it in the Library when it is
 * already placed or referenced elsewhere; see the gate below), trash the
 * abandoned orphan, and let the row re-render against the canonical target.
 *
 * `fromTrash` is a rebind's undo or redo: the target is the node the other
 * direction put in the Trash, brought back first. Without it the undo of a
 * pick asked for a node in the Trash, was refused, and did nothing.
 *
 * `exact` is an undo's: the value takes back the node it held, wrapper or not.
 */
export function rebindPropertyValueRef(
  ctx: Ctx,
  valueId: string,
  newRefBlockId: string,
  label: string,
  { fromTrash = false, exact = false }: { fromTrash?: boolean; exact?: boolean } = {},
): ReboundValue {
  const { db } = ctx
  const now = clockNow()

  const oldRef = pluckGet<string | null>(db, 'SELECT ref_block_id FROM block_property_values WHERE id = ?', valueId) ?? null

  // The node was trashed below, with no place and no rows under it, so
  // nothing went with it.
  if (fromTrash) db.prepare('DELETE FROM trash WHERE block_id = ? AND root_id IS NULL').run(newRefBlockId)

  const targetExists = (pluckGet<number>(db, 'SELECT COUNT(*) FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', newRefBlockId) ?? 0) > 0
  if (!targetExists) {
    throw AppError.notFound(newRefBlockId)
  }

  // A value field points at an identity. The suggestion list it is picked
  // from is mention search, which also surfaces wrappers — resolve past them
  // so the value doesn't bind to a rendering. See ./canonical.ts. An undo
  // binds back the node the value held, as it stands: a link typed over the
  // value is still its text, and the step's typing takes it back after (backlog #1928).
  const refBlockId = exact ? newRefBlockId : resolveCanonicalTarget(db, newRefBlockId)

  // A block private to its value stays unplaced, the way every value block
  // starts. A node with a row elsewhere is filed by the field that holds it,
  // as a second row would file it, and the one it leaves may go (your answer
  // of 2026-11-19, docs/plans/exact-clones.md): refiled below.

  db.prepare('UPDATE block_property_values SET ref_block_id = ?, value = ?, updated_at = ? WHERE id = ?').run(refBlockId, label, now, valueId)
  // Picking a mapped field's Done ticks the box; another value unticks it (T9).
  const fieldRow = pluckGet<string>(db, 'SELECT property_id FROM block_property_values WHERE id = ?', valueId)
  if (fieldRow !== undefined) {
    syncBoxFromFieldRow(db, fieldRow, now)
    touchFieldOwner(db, fieldRow, now)
  }

  let trashed: string | null = null
  if (oldRef !== null && oldRef !== refBlockId) {
    // Trash the abandoned ref only if it was a private orphan with no
    // placements, no children, no remaining property-value users —
    // otherwise it's still legitimately reachable somewhere.
    const placements = pluckGet<number>(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', oldRef) ?? 0
    const children = pluckGet<number>(db, 'SELECT COUNT(*) FROM placements WHERE parent_id = ?', oldRef) ?? 0
    const otherRefs = fieldCount(db, oldRef)
    if (placements === 0 && children === 0 && otherRefs === 0) {
      db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(oldRef, now)
      trashed = oldRef
    }
  }
  reconcileLibraryFiling(ctx, ...[refBlockId, oldRef].filter((id): id is string => id !== null && id !== trashed))

  ctx.requestOrgSync()
  return { trashed }
}

/**
 * Show a tag field × took off this block: its hidden mark goes, and the
 * field reads again, empty. The section's tray offers it.
 */
export function showBlockField(ctx: Ctx, blockId: string, propertyId: string): void {
  ctx.db.prepare('DELETE FROM block_hidden_fields WHERE block_id = ? AND property_id = ?').run(blockId, propertyId)
  ctx.requestOrgSync()
}

/**
 * A block's field row and its values put back as SQLite held them, read
 * before a write took them: the undo of a field hidden, and of a field set on
 * a selection (`selection-fields.ts`). A value whose node is gone since
 * keeps its text; the nodes the values name are filed again.
 */
export function putFieldRowsBack(ctx: Ctx, row: Record<string, unknown>, values: ReadonlyArray<Record<string, unknown>>): void {
  const { db } = ctx
  const insert = (table: string, cells: Record<string, unknown>) => {
    const cols = Object.keys(cells)
    db.prepare(`INSERT OR REPLACE INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders(cols.length)})`).run(
      ...cols.map((c) => cells[c] as never),
    )
  }
  insert('block_properties', row)
  const exists = db.prepare('SELECT 1 FROM blocks WHERE id = ?')
  for (const v of values) {
    const ref = v['ref_block_id'] as string | null
    insert('block_property_values', { ...v, ref_block_id: ref !== null && exists.get(ref) !== undefined ? ref : null })
  }
  reconcileLibraryFilingOf(ctx, valueTargets(db, [row['block_id'] as string]))
}

export function removePropertyValue(ctx: Ctx, valueId: string): void {
  const { db } = ctx
  const now = clockNow()
  const propertyId = pluckGet<string>(db, 'SELECT property_id FROM block_property_values WHERE id = ?', valueId) ?? null
  const named = pluckGet<string | null>(db, 'SELECT ref_block_id FROM block_property_values WHERE id = ?', valueId) ?? null
  db.prepare('DELETE FROM block_property_values WHERE id = ?').run(valueId)
  // The node it named has one place fewer (docs/plans/exact-clones.md).
  if (named !== null) reconcileLibraryFiling(ctx, named)
  if (propertyId !== null) {
    const firstValue = pluckGet<string>(db, 'SELECT value FROM block_property_values WHERE property_id = ? ORDER BY position ASC LIMIT 1', propertyId) ?? ''
    db.prepare('UPDATE block_properties SET value = ?, updated_at = ? WHERE id = ?').run(firstValue, now, propertyId)
    touchFieldOwner(db, propertyId, now)
    // A mapped field left empty unticks its box (T9).
    syncBoxFromFieldRow(db, propertyId, now)
  }
  ctx.requestOrgSync()
}

export function reorderPropertyValues(ctx: Ctx, propertyId: string, valueIds: string[]): void {
  const { db } = ctx
  const now = clockNow()
  const update = db.prepare('UPDATE block_property_values SET position = ?, updated_at = ? WHERE id = ? AND property_id = ?')
  // (property_id, position) is UNIQUE, and SQLite checks it row by row, so
  // writing the final positions straight away collides on any swap: moving
  // the second of three values down sets the third to 1 while the second
  // still holds it. Park every row on a negative position first — no live
  // row has one — then write the real order.
  db.transaction(() => {
    valueIds.forEach((vid, i) => {
      update.run(-1 - i, now, vid, propertyId)
    })
    valueIds.forEach((vid, i) => {
      update.run(i, now, vid, propertyId)
    })
  })()
  touchFieldOwner(db, propertyId, now)
  ctx.requestOrgSync()
}

/**
 * A value row's copy of its definition's source (Values · nodes only) and
 * of what sets it: the system variable it shows live, or its formula (FX4).
 */
function valueRowSource(
  ctx: Ctx,
  defId: string | null,
  type: PrimitiveType,
  mode: ValuesMode,
): Pick<BlockProperty, 'propertySourceTag' | 'propertyHasSource' | 'propertySetBy' | 'propertyDateShow'> {
  if (defId === null) return { propertySourceTag: null, propertyHasSource: false, propertySetBy: null, propertyDateShow: 'both' }
  const { hasSource, sourceTag } = sourceOf(ctx, defId, type, mode)
  const row = statement(ctx.db, 'SELECT set_by, date_show FROM property_definitions WHERE id = ?').get(defId) as
    | { set_by: string | null; date_show: string }
    | undefined
  const show = row?.date_show
  return {
    propertySourceTag: sourceTag,
    propertyHasSource: hasSource,
    propertySetBy: fieldSetBy(row?.set_by, type),
    propertyDateShow: show === 'day' || show === 'time' ? show : 'both',
  }
}

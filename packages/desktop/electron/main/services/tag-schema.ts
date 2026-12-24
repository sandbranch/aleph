// A tag's schema: the fields a tag binds, read, added, removed, reordered and
// made required, and the tags a picker offers (docs/plans/split-blocks.md,
// seam 13).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { pluckGet, rawAll } from './sql-rows.js'
import { findOrCreateTagBlock, ensureTagContainer, getTagContainer } from './tag-blocks.js'
import { rankByWords, type TagSchemaProperty, type MissingRequiredProp, type PrimitiveType, now as clockNow } from '@aleph/shared'
import { FIELDS_KIND, PROPERTIES_BLOCK_ID, indexToKey, TAGS_BLOCK_ID } from '@aleph/org'
import { type Ctx } from './context.js'
import { positionAfterLast } from './positions.js'
import { inheritedTagFields } from './tag-lineage.js'

export function getTagSchema(ctx: Ctx, tag: string): TagSchemaProperty[] {
  return getTagSchemaInner(ctx.db, tag)
}

/**
 * The fields a block with `tag` has: the tag's own and the ones it inherits
 * through the tags it extends (T7), by id. `getTagSchema` is the tag's own
 * bindings alone, which is what binding a field to it reads; a search on
 * the tag's blocks reads these.
 */
export function getTagFieldIds(ctx: Ctx, tag: string): string[] {
  return statement(ctx.db, 'SELECT property_id FROM effective_tag_properties WHERE tag = ? ORDER BY property_id', {
    pluck: true,
  }).all(tag) as string[]
}

export function addTagProperty(ctx: Ctx, tag: string, propertyId: string): TagSchemaProperty[] {
  const { db } = ctx
  const now = clockNow()
  // Get next position
  const maxPos = pluckGet<number>(db, 'SELECT COALESCE(MAX(position), -1) FROM tag_properties WHERE tag = ?', tag) ?? -1
  db.prepare('INSERT OR IGNORE INTO tag_properties (tag, property_id, position, created_at) VALUES (?, ?, ?, ?)').run(tag, propertyId, maxPos + 1, now)
  // The binding is a REAL clone under the tag's `Fields` container — that
  // placement is what the org file carries, and `tag_properties` is the
  // index rebuilt from it. `is_reference = 1` keeps it a reference to the
  // definition instead of a claim that the definition lives under the tag.
  {
    const tagBlockId = findOrCreateTagBlock(ctx, tag, now)
    const fieldsId = ensureTagContainer(ctx, tagBlockId, FIELDS_KIND, now)
    db.prepare('INSERT OR IGNORE INTO placements (id, block_id, parent_id, position, created_at, is_reference) ' + 'VALUES (?, ?, ?, ?, ?, 1)').run(
      randomUUID(),
      propertyId,
      fieldsId,
      positionAfterLast(db, fieldsId),
      now,
    )
  }
  // Re-home the property def under the Properties anchor if its placement
  // there has gone missing (def was created earlier, then removed from
  // the Properties listing). Without this, binding the def to a tag
  // schema leaves it invisible — `useChildren(PROPERTIES_BLOCK_ID)` won't
  // surface it and the schema row renders as a blank placeholder.
  const hasPlacement = db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ? LIMIT 1').get(propertyId, PROPERTIES_BLOCK_ID) !== undefined
  if (!hasPlacement) {
    const placementId = randomUUID()
    const pos = positionAfterLast(db, PROPERTIES_BLOCK_ID)
    db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
      placementId,
      propertyId,
      PROPERTIES_BLOCK_ID,
      pos,
      now,
    )
  }
  // Every block carrying the tag or a tag that extends it has the field as
  // it is read (./tag-fields.ts): nothing is written per block.
  ctx.requestOrgSync()
  // Return updated schema
  return getTagSchemaInner(db, tag)
}

export function removeTagProperty(ctx: Ctx, tag: string, propertyId: string): TagSchemaProperty[] {
  const { db } = ctx
  const now = clockNow()
  db.prepare('DELETE FROM tag_properties WHERE tag = ? AND property_id = ?').run(tag, propertyId)
  // …and the clone under `Fields`, which is what the org file actually
  // holds. Leaving it would resurrect the binding on the next load.
  {
    const tagBlockId = findOrCreateTagBlock(ctx, tag, now)
    const fieldsId = getTagContainer(ctx, tagBlockId, FIELDS_KIND)
    if (fieldsId !== null) {
      db.prepare('DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(propertyId, fieldsId)
    }
  }
  ctx.requestOrgSync()
  return getTagSchemaInner(db, tag)
}

export function removeSchemaProperty(ctx: Ctx, tag: string, key: string): TagSchemaProperty[] {
  const { db } = ctx
  // Find property definition by name
  const defId = pluckGet<string>(db, 'SELECT pd.id FROM property_definitions pd ' + 'CROSS JOIN blocks b ON b.id = pd.id ' + 'WHERE b.content = ?', key)
  if (defId !== undefined) {
    return removeTagProperty(ctx, tag, defId)
  }
  return getTagSchemaInner(db, tag)
}

function getTagSchemaInner(db: Database, tag: string): TagSchemaProperty[] {
  const rows = rawAll(
    db,
    'SELECT tp.tag, tp.property_id, tp.position, tp.required, tp.created_at ' + 'FROM tag_properties tp ' + 'WHERE tp.tag = ? ' + 'ORDER BY tp.position ASC',
    tag,
  )
  return rows.map((row) => ({
    tag: row[0] as string,
    propertyId: row[1] as string,
    position: row[2] as number,
    required: (row[3] as number) !== 0,
    createdAt: row[4] as number,
  }))
}

export function updateTagPropertyRequired(ctx: Ctx, tag: string, propertyId: string, required: boolean): void {
  ctx.db.prepare('UPDATE tag_properties SET required = ? WHERE tag = ? AND property_id = ?').run(required ? 1 : 0, tag, propertyId)
  ctx.requestOrgSync()
}

/**
 * Reorder a tag's schema rows. `orderedPropertyIds` is the full new ordering
 * — every property id currently bound to the tag must appear exactly once.
 * Positions are assigned 0..N matching the supplied order. The user invokes
 * this from TagSchemaList via Cmd+↑/↓ on a focused schema row. See
 * architecture-audit R10 for the larger refactor (schema bindings as
 * `is_reference=1` placements under the tag block) that would let the
 * canvas-level reorder hooks just work, retiring this command.
 */
export function reorderTagProperties(ctx: Ctx, tag: string, orderedPropertyIds: string[]): void {
  const { db } = ctx
  db.transaction(() => {
    const update = db.prepare('UPDATE tag_properties SET position = ? WHERE tag = ? AND property_id = ?')
    // The org file records the order as the placement order inside `Fields`,
    // so the clones move with the index. Updating only the table would put
    // the old order back on the next load.
    const tagBlockId = findOrCreateTagBlock(ctx, tag, clockNow())
    const fieldsId = getTagContainer(ctx, tagBlockId, FIELDS_KIND)
    const movePlacement = db.prepare('UPDATE placements SET position = ? WHERE block_id = ? AND parent_id = ?')
    orderedPropertyIds.forEach((pid, idx) => {
      update.run(idx, tag, pid)
      if (fieldsId !== null) movePlacement.run(indexToKey(idx), pid, fieldsId)
    })
  })()
  ctx.requestOrgSync()
}

/**
 * Return the set of required property definitions on `tag` that `blockId`
 * has not yet filled. A property counts as filled when at least one
 * `block_property_values` row carries a non-empty `value` (post-trim) OR a
 * non-null `ref_block_id`. The frontend uses this to drive the inline
 * apply-tag prompt. Boolean properties are excluded — they're always
 * "filled" by definition (true / false).
 */
export function getMissingRequiredProps(ctx: Ctx, blockId: string, tag: string): MissingRequiredProp[] {
  const { db } = ctx
  // The tag's fields in its page's order, inherited ones first (T7), each
  // with the flag its nearest binding gives it.
  const own = rawAll(db, 'SELECT property_id, required FROM tag_properties WHERE tag = ? ORDER BY position ASC', tag).map((row) => ({
    propertyId: row[0] as string,
    required: (row[1] as number) !== 0,
  }))
  const fields = [...inheritedTagFields(db, tag).map((f) => ({ propertyId: f.propertyId, required: f.required })), ...own]
  const unfilled = db
    .prepare(
      'SELECT b.content, pd.type, pd.multi FROM property_definitions pd ' +
        'CROSS JOIN blocks b ON b.id = pd.id ' +
        // A field a variable or a formula sets is never the user's to fill.
        "WHERE pd.id = ? AND pd.type != 'boolean' AND pd.set_by IS NULL " +
        'AND NOT EXISTS ( ' +
        'SELECT 1 FROM block_property_values bpv ' +
        'JOIN block_properties bp ON bp.id = bpv.property_id ' +
        'WHERE bp.block_id = ? ' +
        'AND bp.property_id = pd.id ' +
        "AND (TRIM(bpv.value) != '' OR bpv.ref_block_id IS NOT NULL) " +
        ')',
    )
    .raw()
  const missing: MissingRequiredProp[] = []
  for (const f of fields) {
    if (!f.required) continue
    const row = unfilled.get(f.propertyId, blockId) as unknown[] | undefined
    if (row === undefined) continue
    missing.push({
      propertyId: f.propertyId,
      name: row[0] as string,
      propertyType: row[1] as PrimitiveType,
      propertyMulti: (row[2] as number) !== 0,
    })
  }
  return missing
}

export function searchTags(ctx: Ctx, query: string): string[] {
  // A tag's name by the search rule (S5): an `_` in its stored form is a
  // space (`displayTagName` shows it so), so "nova e" finds nova_etiqueta.
  // By the match alone: a tag picker creates what was typed on Enter.
  // Tags are first-class blocks under the Tags anchor (their schema
  // and template content live there). The canonical roster is that
  // set of children, not `block_tags` — which only records *usage*
  // and would erase a tag the moment the user removes it from every
  // block. Union with `block_tags` covers a tag typed on a heading in Emacs,
  // which has no tag block until it is opened or applied in Aleph.
  const rows = rawAll(
    ctx.db,
    'SELECT DISTINCT tag FROM ( ' +
      'SELECT b.content AS tag FROM placements p ' +
      'JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND b.id NOT IN (SELECT block_id FROM trash) ' +
      'UNION ' +
      'SELECT tag FROM block_tags ' +
      ') ORDER BY tag',
    TAGS_BLOCK_ID,
  )
  const names = rows.map((row) => row[0] as string)
  return rankByWords(names, query, (t) => t.replace(/_/g, ' '), 0).map((r) => r.item)
}

/**
 * Tags whose schema contains *every* property in `propertyIds`. Used by the
 * search setup panel to constrain tag suggestions to those compatible with
 * already-selected property filters under match-all mode.
 */
export function getTagsWithProperties(ctx: Ctx, propertyIds: string[]): string[] {
  if (propertyIds.length === 0) {
    return []
  }
  const placeholders = propertyIds.map(() => '?').join(',')
  // Effective bindings (T7): a tag has a field it inherits.
  const sql =
    'SELECT tag FROM effective_tag_properties ' +
    `WHERE property_id IN (${placeholders}) ` +
    'GROUP BY tag ' +
    `HAVING COUNT(DISTINCT property_id) = ?${propertyIds.length + 1} ` +
    'ORDER BY tag'
  // The trailing `?N` is a numbered placeholder; better-sqlite3 treats it as
  // a named parameter, so the count is bound by name alongside the
  // positional IN-list.
  const stmt = ctx.db.prepare<unknown[], unknown[]>(sql).raw()
  const rows = stmt.all(propertyIds, { [propertyIds.length + 1]: propertyIds.length })
  return rows.map((row) => row[0] as string)
}

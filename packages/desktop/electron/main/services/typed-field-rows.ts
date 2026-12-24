// Typed field rows under a `Fields` block: a tag's fields kept with its
// container's rows, a typed row bound to its definition and unbound, the
// fields a row offers, and the `Fields` block a row sits in
// (docs/plans/split-blocks.md, seam 10).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { randomUUID } from 'node:crypto'
import { pluckGet, rawAll } from './sql-rows.js'
import { findOrCreatePropertyDefinition, getPropertyDefinitions } from './property-definitions.js'
import {
  typedWords,
  WordMatch,
  wordMatchOf,
  searchWords,
  type BoundFieldRow,
  type FieldCandidates,
  type PropertyDefinition,
  present,
  now as clockNow,
} from '@aleph/shared'
import { FIELDS_KIND, indexToKey } from '@aleph/org'
import { type Ctx } from './context.js'
import { FILLED_PROPERTY_ROW_IDS_SQL } from './filled-values.js'
import { soleLinkTarget } from './canonical.js'
import { statement } from '../db/statements.js'

/**
 * Rewrite a tag's bindings from what its `Fields` container now holds.
 *
 * This is what makes an outline operation a schema operation. The container's
 * child placements ARE the bindings — that is the shape the org file carries
 * — so dragging a definition in, dragging it out, reordering it or deleting
 * the row has to move `tag_properties` with it. Otherwise the index disagrees
 * with the file until the next launch silently corrects it.
 *
 * Idempotent, and safe to call for any parent: a parent that is not a Fields
 * container returns immediately. `required` is per-(tag, property) and lives
 * on the container's drawer, so it is carried across the rewrite by id.
 */
export function reconcileTagFields(ctx: Ctx, fieldsBlockId: string): void {
  const { db } = ctx
  const kind = pluckGet<string>(db, 'SELECT kind FROM blocks WHERE id = ?', fieldsBlockId)
  if (kind !== FIELDS_KIND) return
  const tag = pluckGet<string>(db, 'SELECT t.content FROM placements p JOIN blocks t ON t.id = p.parent_id WHERE p.block_id = ?', fieldsBlockId)
  if (tag === undefined || tag === '') return
  // A tag in the trash, or its Fields, binds nothing, as a load reads it
  // (EA4): its bindings went with it, and a live tag of the same name keeps
  // its own.
  const trashed = pluckGet<number>(
    db,
    'SELECT EXISTS (SELECT 1 FROM trash WHERE block_id = ? OR block_id IN (SELECT parent_id FROM placements WHERE block_id = ?))',
    fieldsBlockId,
    fieldsBlockId,
  )
  if (trashed === 1) return

  const bound = rawAll(
    db,
    'SELECT p.block_id FROM placements p ' +
      'WHERE p.parent_id = ? ' +
      '  AND p.block_id IN (SELECT id FROM property_definitions) ' +
      '  AND p.block_id NOT IN (SELECT block_id FROM trash) ' +
      'ORDER BY p.position ASC',
    fieldsBlockId,
  ).map((r) => r[0] as string)

  const now = clockNow()
  const wasRequired = new Set(rawAll(db, 'SELECT property_id FROM tag_properties WHERE tag = ? AND required = 1', tag).map((r) => r[0] as string))
  db.prepare('DELETE FROM tag_properties WHERE tag = ?').run(tag)
  const insert = db.prepare('INSERT OR IGNORE INTO tag_properties (tag, property_id, position, required, created_at) ' + 'VALUES (?, ?, ?, ?, ?)')
  // The blocks carrying the tag, or a tag that extends it, read the new
  // schema (./tag-fields.ts).
  bound.forEach((propertyId, i) => {
    insert.run(tag, propertyId, i, wasRequired.has(propertyId) ? 1 : 0, now)
  })
}

/**
 * A row typed inside a tag's `Fields` container becomes a field.
 *
 * This is how a tag gains a property now that the bespoke tag page is gone:
 * you type a name in the outline, exactly as you would add any other block,
 * and the row resolves to a property definition bound to the tag. No draft
 * row, no autocomplete panel, no "+ Add property" button — the outline
 * operation IS the schema operation.
 *
 * The typed block is a placeholder: it is replaced by a `ref:` clone of the
 * definition (found by name, created if new) and then trashed, so the
 * container ends up holding the same thing it would have held if the
 * definition had been dragged in. Returns the definition's id, or null when
 * there was nothing to do.
 */
export function bindTypedFieldRow(
  ctx: Ctx,
  blockId: string,
  /**
   * The definition to bind, when the user picked one from the Fields picker.
   * Skips the by-name lookup; the row's own text does not matter then, and
   * may be empty (the picker opens on an empty row).
   */
  pickedDefId?: string | null,
): BoundFieldRow | null {
  const { db } = ctx
  const name = (pluckGet<string>(db, 'SELECT content FROM blocks WHERE id = ?', blockId) ?? '').trim()
  const picked = pickedDefId ?? null
  if (name === '' && picked === null) return null
  // Already a definition (dragged in, or renamed in place) — nothing to
  // resolve, but the tag's column order may have changed.
  const isDef = pluckGet<number>(db, 'SELECT EXISTS(SELECT 1 FROM property_definitions WHERE id = ?)', blockId)
  const fieldsParents = fieldsParentsOfBlock(ctx, blockId)
  if (fieldsParents.length === 0) return null
  if (isDef) {
    for (const fields of fieldsParents) reconcileTagFields(ctx, fields)
    return { defId: blockId, placeholderId: blockId, defWasCreated: false, replacements: [] }
  }

  const now = clockNow()
  // A row whose whole content is a link (an @-mention, a pasted [[link]])
  // names a block by id. When that block is a definition, bind it; minting
  // a new property named after the link markup is what used to happen.
  // When it is anything else there is no field to bind, and the row is left
  // to the ordinary sole-link → clone conversion.
  const linked = picked ?? soleLinkTarget(name)
  let defId: string
  let defExisted: boolean
  if (linked !== null) {
    const linkedIsLiveDef =
      pluckGet<number>(db, 'SELECT EXISTS(SELECT 1 FROM property_definitions WHERE id = ? ' + 'AND id NOT IN (SELECT block_id FROM trash))', linked) === 1
    if (!linkedIsLiveDef) return null
    defId = linked
    defExisted = true
  } else {
    // Whether the definition already existed decides whether undo should
    // trash it. Asked before the call, because afterwards it exists either
    // way. Same trash rule as the lookup it predicts.
    defExisted =
      pluckGet<number>(
        db,
        'SELECT EXISTS(SELECT 1 FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
          'WHERE b.content = ? AND pd.id NOT IN (SELECT block_id FROM trash))',
        name,
      ) === 1
    defId = findOrCreatePropertyDefinition(db, name, now, null)
  }
  const replacements: BoundFieldRow['replacements'] = []
  for (const fields of fieldsParents) {
    const position = pluckGet<string>(db, 'SELECT position FROM placements WHERE block_id = ? AND parent_id = ?', blockId, fields) ?? indexToKey(0)
    // Replace the placeholder placement rather than repointing it. The
    // serializer picks the EARLIEST-inserted placement as the one that
    // renders full content, and the placeholder's row predates the
    // definition's placement under the Properties anchor — so an UPDATE
    // would leave the definition rendering in full under the tag and as a
    // link under Properties, which is backwards, and duplicated once the
    // Properties anchor synthesises it too.
    const placeholderPlacementId = pluckGet<string>(db, 'SELECT id FROM placements WHERE block_id = ? AND parent_id = ?', blockId, fields) ?? null
    statement(db, 'DELETE FROM placements WHERE block_id = ? AND parent_id = ?').run(blockId, fields)
    const createdPlacementId = randomUUID()
    statement(db, 'INSERT OR IGNORE INTO placements (id, block_id, parent_id, position, created_at, is_reference) ' + 'VALUES (?, ?, ?, ?, ?, 1)').run(
      createdPlacementId,
      defId,
      fields,
      position,
      now,
    )
    replacements.push({ fieldsId: fields, position, placeholderPlacementId, createdPlacementId })
  }
  // The placeholder has served its purpose. Trash it only when nothing else
  // holds it — the user may have typed into a block that lives elsewhere too.
  const remaining = pluckGet<number>(db, 'SELECT COUNT(*) FROM placements WHERE block_id = ?', blockId) ?? 0
  const placeholderTrashed = remaining === 0
  if (placeholderTrashed) {
    db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(blockId, now)
  }
  for (const fields of fieldsParents) reconcileTagFields(ctx, fields)
  ctx.requestOrgSync()
  return { defId, placeholderId: blockId, defWasCreated: !defExisted, replacements, placeholderTrashed }
}

/**
 * What the Fields picker lists for `tag` while the user types `query`.
 *
 * Ranked for the question the user is asking — "which property is this?":
 *   1. definitions holding a value on blocks carrying the tag, most blocks
 *      first — the strongest hint a property belongs to the tag;
 *   2. the rest, names starting with the query before names containing it,
 *      then alphabetical;
 *   3. definitions the tag already binds, last, flagged so the picker shows
 *      them greyed.
 * Trashed and nameless definitions never appear. The list is capped at
 * `FIELD_CANDIDATE_LIMIT`; `exactMatch` is decided over every definition,
 * so the cap can never make an existing name look free.
 */
const FIELD_CANDIDATE_LIMIT = 8

/** Ad-hoc keys are listed beside, and never crowd out, the definitions. */
const ADHOC_CANDIDATE_LIMIT = 3

/**
 * `bt` is one of a tag's blocks: it carries the tag, or a tag that extends it
 * (T7). Binds the tag's name twice.
 */
const TAG_AT_OR_BELOW_SQL = '(bt.tag = ? OR bt.tag IN (SELECT tag FROM tag_lineage WHERE ancestor = ?))'

export function searchFieldCandidates(ctx: Ctx, tag: string, query: string): FieldCandidates {
  const { db } = ctx
  const q = query.trim().toLowerCase()
  const defs = getPropertyDefinitions(ctx).filter((d) => d.name.trim() !== '')
  const usage = new Map(
    rawAll(
      db,
      'SELECT bp.property_id, COUNT(DISTINCT bp.block_id) FROM block_properties bp ' +
        'JOIN block_tags bt ON bt.block_id = bp.block_id ' +
        `WHERE ${TAG_AT_OR_BELOW_SQL} AND bp.property_id IS NOT NULL ` +
        'AND bp.block_id NOT IN (SELECT block_id FROM trash) ' +
        `AND bp.id IN (${FILLED_PROPERTY_ROW_IDS_SQL}) ` +
        'GROUP BY bp.property_id',
      tag,
      tag,
    ).map((r) => [r[0] as string, r[1] as number] as const),
  )
  const bound = new Set(rawAll(db, 'SELECT property_id FROM tag_properties WHERE tag = ?', tag).map((r) => r[0] as string))
  const exactMatch = q !== '' && defs.some((d) => d.name.trim().toLowerCase() === q)

  // A name by the search rule (S5): every typed word a beginning of one of
  // its words, accents and case aside; a name named from what was typed
  // first among equals. By the match alone: the picker makes what was typed.
  const typed = typedWords(query)
  const matchOf = (name: string) => (typed.words.length === 0 ? WordMatch.Exactly : wordMatchOf(searchWords(name), typed))
  const rank = (d: PropertyDefinition, match: WordMatch): [number, number, number, string] => {
    const name = d.name.toLowerCase()
    return [bound.has(d.id) ? 2 : (usage.get(d.id) ?? 0) > 0 ? 0 : 1, -(usage.get(d.id) ?? 0), match <= WordMatch.NamedFrom ? 0 : 1, name]
  }
  const candidates = defs
    .map((d) => ({ d, match: matchOf(d.name) }))
    .filter((m): m is { d: PropertyDefinition; match: WordMatch } => m.match !== null)
    .map(({ d, match }) => ({ d, key: rank(d, match) }))
    .sort((a, b) => {
      for (let i = 0; i < 4; i++) {
        const x = present(a.key[i])
        const y = present(b.key[i])
        if (x < y) return -1
        if (x > y) return 1
      }
      return 0
    })
    .slice(0, FIELD_CANDIDATE_LIMIT)
    .map(({ d }) => ({ definition: d, usageCount: usage.get(d.id) ?? 0, bound: bound.has(d.id) }))

  // Keys the tag's blocks hold values under with no definition behind them.
  // A key named exactly like a definition is left out: that definition is
  // in the list already, and it is what promoting the key would link to.
  const defNames = new Set(defs.map((d) => d.name.trim().toLowerCase()))
  const adhocKeys = rawAll(
    db,
    'SELECT bp.key, COUNT(DISTINCT bp.block_id) AS n FROM block_properties bp ' +
      'JOIN block_tags bt ON bt.block_id = bp.block_id ' +
      `WHERE ${TAG_AT_OR_BELOW_SQL} AND bp.property_id IS NULL ` +
      'AND bp.block_id NOT IN (SELECT block_id FROM trash) ' +
      `AND bp.id IN (${FILLED_PROPERTY_ROW_IDS_SQL}) ` +
      'GROUP BY bp.key ORDER BY n DESC, bp.key ASC',
    tag,
    tag,
  )
    .map((r) => ({ key: r[0] as string, usageCount: r[1] as number }))
    .filter((k) => !defNames.has(k.key.trim().toLowerCase()))
    .filter((k) => matchOf(k.key) !== null)
    .slice(0, ADHOC_CANDIDATE_LIMIT)
  return { candidates, adhocKeys, exactMatch: exactMatch || adhocKeys.some((k) => k.key.trim().toLowerCase() === q) }
}

/**
 * Undo a `bindTypedFieldRow`: put the typed row back as it was.
 *
 * Its own function rather than a batch of `removePlacement` /
 * `createPlacement` commands, from before the store's `removePlacement` undo
 * kept the placement's id (2026-12-02). The receipt names the original ids,
 * and this restores them, so the cycle survives any number of undo/redo
 * passes.
 */
export function unbindTypedFieldRow(ctx: Ctx, bound: BoundFieldRow): void {
  const { db } = ctx
  const now = clockNow()

  if (bound.placeholderTrashed) {
    db.prepare('DELETE FROM trash WHERE block_id = ?').run(bound.placeholderId)
  }
  for (const r of bound.replacements) {
    statement(db, 'DELETE FROM placements WHERE id = ?').run(r.createdPlacementId)
    if (r.placeholderPlacementId !== null) {
      statement(db, 'INSERT OR REPLACE INTO placements (id, block_id, parent_id, position, created_at) ' + 'VALUES (?, ?, ?, ?, ?)').run(
        r.placeholderPlacementId,
        bound.placeholderId,
        r.fieldsId,
        r.position,
        now,
      )
    }
  }
  // A definition this bind minted has no reason to outlive it. One that
  // already existed is someone else's, and stays.
  if (bound.defWasCreated) {
    db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(bound.defId, now)
  }
  for (const r of bound.replacements) reconcileTagFields(ctx, r.fieldsId)
  ctx.requestOrgSync()
}

/** The `Fields` container a placement sits in, if it sits in one. */
export function fieldsParentOfPlacement(ctx: Ctx, placementId: string): string | null {
  return (
    pluckGet<string>(
      ctx.db,
      'SELECT p.parent_id FROM placements p JOIN blocks b ON b.id = p.parent_id ' + 'WHERE p.id = ? AND b.kind = ?',
      placementId,
      FIELDS_KIND,
    ) ?? null
  )
}

/** Every `Fields` container currently holding `blockId`. */
export function fieldsParentsOfBlock(ctx: Ctx, blockId: string): string[] {
  return rawAll(
    ctx.db,
    'SELECT p.parent_id FROM placements p JOIN blocks b ON b.id = p.parent_id ' + 'WHERE p.block_id = ? AND b.kind = ?',
    blockId,
    FIELDS_KIND,
  ).map((r) => r[0] as string)
}

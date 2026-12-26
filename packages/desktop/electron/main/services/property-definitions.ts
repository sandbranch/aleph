// Property definitions: a field's definition found, made, changed and
// deleted, its options' container, its declaration as the reads take it, and
// a field name checked against the others (docs/plans/split-blocks.md, seam 9).
//
// Port of src-tauri/src/commands/blocks.rs. The SQL is carried over verbatim;
// only the parameter-binding idiom changes (rusqlite `?1`/`params![]` becomes
// better-sqlite3 `?` with positional arguments). Ordering clauses are
// load-bearing — sibling order and the canonical-placement choice both depend
// on them — so none of them were touched.

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { pluckGet, rawAll } from './sql-rows.js'
import { rewriteSavedQueries } from './query-rewrite.js'
import {
  newBlockId,
  readValuesMode,
  liveVariablesFor,
  optionsApply,
  type PropertyDefinition,
  bareKeyDefinition,
  type PrimitiveType,
  type PropertyDefinitionPatch,
  type FieldSetBy,
  type DateShow,
  now as clockNow,
} from '@aleph/shared'
import { tagSettingsByField } from './tag-field-settings.js'
import { PROPERTIES_BLOCK_ID, OPTIONS_KIND } from '@aleph/org'
import { AppError, type Ctx } from './context.js'
import { positionAfterLast } from './positions.js'
import { sourceOf } from './node-sources.js'
import { statement } from '../db/statements.js'
import { assertNameFreeOnHolders } from './properties-anchor.js'

/**
 * A new definition's block, named, and its place last under Properties:
 * what making a field writes before its declaration row.
 */
function insertDefinitionBlock(db: Database, defId: string, name: string, now: number): void {
  db.prepare('INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(defId, name, now, now)
  const placementId = randomUUID()
  const pos = positionAfterLast(db, PROPERTIES_BLOCK_ID)
  db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    placementId,
    defId,
    PROPERTIES_BLOCK_ID,
    pos,
    now,
  )
}

export function findOrCreatePropertyDefinition(db: Database, name: string, now: number, propType: string | null): string {
  // Try to find existing. A trashed definition is not a match: binding one
  // puts a field on the tag that renders nowhere and is not written.
  const existing = pluckGet<string>(
    db,
    'SELECT pd.id FROM property_definitions pd ' + 'CROSS JOIN blocks b ON b.id = pd.id ' + 'WHERE b.content = ? AND pd.id NOT IN (SELECT block_id FROM trash)',
    name,
  )
  if (existing !== undefined) {
    return existing
  }
  // Create new
  const defId = newBlockId(now)
  insertDefinitionBlock(db, defId, name, now)
  const resolvedType = propType ?? 'free'
  db.prepare('INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, ?, 1, ?, ?)').run(defId, resolvedType, now, now)
  return defId
}

/**
 * Read a definition's declaration columns.
 *
 * Kept in one place so the three read paths below cannot drift on the
 * defaults, which are what every pre-declaration property relies on.
 */
export function readDeclaration(row: unknown[], at: number): Pick<PropertyDefinition, 'valuesMode' | 'suggestSaved'> {
  return {
    valuesMode: readValuesMode(row[at] as string),
    suggestSaved: (row[at + 1] as number) !== 0,
  }
}

/** Whether a live field other than `except` has the name. A field in the trash holds no name. */
export function isFieldNameTaken(db: Database, name: string, except: string | null): boolean {
  return (
    statement(
      db,
      'SELECT 1 FROM property_definitions d JOIN blocks b ON b.id = d.id WHERE b.content = ? AND d.id IS NOT ? AND d.id NOT IN (SELECT block_id FROM trash)',
    ).get(name, except) !== undefined
  )
}

/**
 * Refuses a name another live field has, as a tag's rename refuses a tag's
 * (your answer of 2026-11-07): a row holds one field of a name, and a picker
 * can't tell two apart.
 */
function assertFieldNameFree(db: Database, name: string, except: string | null): void {
  if (isFieldNameTaken(db, name, except)) throw AppError.invalidInput(`A property named “${name}” exists.`)
}

export function createPropertyDefinition(ctx: Ctx, name: string, propType: string, multi: boolean): PropertyDefinition {
  const { db } = ctx
  assertFieldNameFree(db, name, null)
  const now = clockNow()
  const defId = newBlockId(now)
  insertDefinitionBlock(db, defId, name, now)
  db.prepare('INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(defId, propType, multi ? 1 : 0, now, now)
  ctx.requestOrgSync()
  // A new property accepts anything and offers what has been used before.
  // Constraining is a choice the user makes afterwards.
  return { ...bareKeyDefinition(name), id: defId, type: propType as PrimitiveType, multi, createdAt: now, updatedAt: now }
}

/**
 * What sets a definition's value, read from its stored `set_by`: its
 * formula, on every type (FX4, docs/plans/fx4-formulas-in-fields.md 2.4); a
 * system variable a field of its type can show live
 * (docs/plans/system-variables.md); null for anything else, which the user
 * sets.
 */
export function fieldSetBy(raw: unknown, type: PrimitiveType): FieldSetBy | null {
  if (raw === 'formula') return 'formula'
  return liveVariablesFor(type).find((v) => v.id === raw)?.id ?? null
}

/**
 * Change some of a definition's fields.
 *
 * A patch, not a full replacement: a caller that only wants to set the type
 * would otherwise have to resend `valuesMode` and `suggestSaved`, and any
 * caller that forgot would silently reset a property's declaration. The
 * chips each touch one field.
 */
export function updatePropertyDefinition(ctx: Ctx, id: string, patch: PropertyDefinitionPatch): PropertyDefinition {
  const { db } = ctx
  const now = clockNow()
  const before = getPropertyDefinition(ctx, id)
  const name = patch.name ?? before.name
  if (name !== before.name) {
    assertFieldNameFree(db, name, id)
    assertNameFreeOnHolders(db, id, name)
  }
  const propType = patch.type ?? before.type
  const valuesMode = patch.valuesMode ?? before.valuesMode
  const suggestSaved = patch.suggestSaved ?? before.suggestSaved
  const defaultValue = patch.defaultValue !== undefined ? patch.defaultValue : before.defaultValue
  const inverseName = patch.inverseName !== undefined ? patch.inverseName?.trim() || null : before.inverseName
  const partOf = patch.partOf ?? before.partOf
  const fromParent = patch.fromParent ?? before.fromParent
  const dateShow = readDateShow(patch.dateShow ?? before.dateShow)
  // A variable that can't fill the type goes with the type: a Text field
  // isn't set by Block created. A formula sets any type (FX4).
  const setBy = fieldSetBy(patch.setBy !== undefined ? patch.setBy : before.setBy, propType)
  // A field a variable or a formula sets holds one value, and Multi hides while it does:
  // setting Set by turns it off, so the file says what the field does, and
  // the field turned back to You starts single (filed 2026-10-19).
  const multi = setBy !== null ? false : (patch.multi ?? (before.setBy !== null ? false : before.multi))

  // Capture the old key before overwriting it — saved searches name
  // properties by key, so a rename has to carry them along.
  const oldName = before.name
  db.prepare('UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(name, now, id)
  db.prepare(
    'UPDATE property_definitions SET type = ?, multi = ?, values_mode = ?, suggest_saved = ?, ' +
      'default_value = ?, set_by = ?, inverse_name = ?, part_of = ?, from_parent = ?, date_show = ?, updated_at = ? WHERE id = ?',
  ).run(
    propType,
    multi ? 1 : 0,
    valuesMode,
    suggestSaved ? 1 : 0,
    defaultValue === '' ? null : defaultValue,
    setBy,
    inverseName,
    partOf ? 1 : 0,
    fromParent ? 1 : 0,
    dateShow,
    now,
    id,
  )
  // Declaring a property fixed is what brings its Options container into
  // being — but only on a type where a user-authored value list means
  // anything. `boolean` already defines its two values, and a `date` is
  // picked from the calendar.
  //
  // Going back to freeform, or retyping to one of those, leaves the container
  // alone: it holds real user blocks, so it stays and simply stops being
  // enforced. Coming back finds the list intact.
  if (valuesMode === 'fixed' && optionsApply(propType)) {
    ensureOptionsContainer(ctx, id, now)
  }
  // Update block_properties.key for all properties referencing this definition
  db.prepare('UPDATE block_properties SET key = ?, updated_at = ? WHERE property_id = ?').run(name, now, id)
  // Saved searches store the property *key* rather than its UUID
  // (decision [130]), which buys a readable `:QUERY:` line at the cost of
  // an identity that moves when the user renames. Carry them along, the
  // same way the tag rename path does — otherwise every saved search
  // naming this property silently stops matching.
  if (oldName !== name) {
    rewriteSavedQueries(db, { kind: 'property', field: 'key', old: oldName, next: name }, now)
  }
  ctx.requestOrgSync()
  return {
    id,
    name,
    type: propType,
    multi,
    valuesMode,
    suggestSaved,
    defaultValue: defaultValue === '' ? null : defaultValue,
    setBy,
    inverseName,
    partOf,
    fromParent,
    dateShow,
    onTags: before.onTags,
    tagSettings: before.tagSettings,
    ...sourceOf(ctx, id, propType, valuesMode),
    createdAt: before.createdAt,
    updatedAt: now,
  }
}

/**
 * The `:KIND: options` child that holds a property's options, created once.
 *
 * Options live here and nowhere else. A definition's other children are
 * ordinary content, which is what stops the old inference — a definition
 * that gains a child is not thereby constrained.
 */
function ensureOptionsContainer(ctx: Ctx, defId: string, now: number): string {
  const { db } = ctx
  const existing = pluckGet<string>(
    db,
    'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND b.kind = ? ' +
      'AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position ASC',
    defId,
    OPTIONS_KIND,
  )
  if (existing !== undefined) return existing

  const containerId = newBlockId(now)
  db.prepare('INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)').run(
    containerId,
    'Options',
    OPTIONS_KIND,
    now,
    now,
  )
  db.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
    randomUUID(),
    containerId,
    defId,
    positionAfterLast(db, defId),
    now,
  )
  return containerId
}

/** The definition's `Options` container, or null while it is freeform. */
export function getOptionsContainer(ctx: Ctx, defId: string): string | null {
  return (
    pluckGet<string>(
      ctx.db,
      'SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
        'WHERE p.parent_id = ? AND b.kind = ? ' +
        'AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position ASC',
      defId,
      OPTIONS_KIND,
    ) ?? null
  )
}

export function deletePropertyDefinition(ctx: Ctx, id: string): void {
  const now = clockNow()
  // Trash the block (cascades to property_definitions and tag_properties via FK)
  ctx.db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(id, now)
  ctx.requestOrgSync()
}

/** What a Date field shows, as the column holds it: anything but `day` or `time` is both. */
function readDateShow(v: unknown): DateShow {
  return v === 'day' || v === 'time' ? v : 'both'
}

/**
 * A definition from a row of the columns `getPropertyDefinitions` and
 * `getPropertyDefinition` select, in their order, with the per-tag settings
 * the caller read for it.
 */
function definitionOfRow(ctx: Ctx, row: unknown[], tagSettings: PropertyDefinition['tagSettings']): PropertyDefinition {
  const id = row[0] as string
  const type = row[2] as PrimitiveType
  const declaration = readDeclaration(row, 4)
  return {
    id,
    name: row[1] as string,
    type,
    multi: (row[3] as number) !== 0,
    ...declaration,
    ...sourceOf(ctx, id, type, declaration.valuesMode),
    defaultValue: (row[8] as string | null) ?? null,
    setBy: fieldSetBy(row[9], type),
    inverseName: (row[10] as string | null) ?? null,
    partOf: (row[11] as number) !== 0,
    fromParent: (row[12] as number) !== 0,
    dateShow: readDateShow(row[14]),
    onTags: JSON.parse(row[13] as string) as string[],
    tagSettings,
    createdAt: row[6] as number,
    updatedAt: row[7] as number,
  }
}

export function getPropertyDefinitions(ctx: Ctx): PropertyDefinition[] {
  const byField = tagSettingsByField(ctx.db)
  const rows = rawAll(
    ctx.db,
    'SELECT pd.id, b.content, pd.type, pd.multi, pd.values_mode, pd.suggest_saved, ' +
      'pd.created_at, pd.updated_at, pd.default_value, pd.set_by, pd.inverse_name, pd.part_of, pd.from_parent, ' +
      `(SELECT json_group_array(tag) FROM (SELECT tag FROM tag_properties WHERE property_id = pd.id ORDER BY tag)), pd.date_show ` +
      'FROM property_definitions pd ' +
      'CROSS JOIN blocks b ON b.id = pd.id ' +
      'WHERE b.id NOT IN (SELECT block_id FROM trash) ' +
      'ORDER BY pd.created_at ASC',
  )
  return rows.map((row) => definitionOfRow(ctx, row, byField.get(row[0] as string) ?? []))
}

export function getPropertyDefinition(ctx: Ctx, id: string): PropertyDefinition {
  const row = rawAll(
    ctx.db,
    'SELECT pd.id, b.content, pd.type, pd.multi, pd.values_mode, pd.suggest_saved, ' +
      'pd.created_at, pd.updated_at, pd.default_value, pd.set_by, pd.inverse_name, pd.part_of, pd.from_parent, ' +
      `(SELECT json_group_array(tag) FROM (SELECT tag FROM tag_properties WHERE property_id = pd.id ORDER BY tag)), pd.date_show ` +
      'FROM property_definitions pd ' +
      'CROSS JOIN blocks b ON b.id = pd.id ' +
      'WHERE pd.id = ?',
    id,
  )[0]
  if (row === undefined) {
    throw AppError.notFound(id)
  }
  return definitionOfRow(ctx, row, tagSettingsByField(ctx.db, id).get(id) ?? [])
}

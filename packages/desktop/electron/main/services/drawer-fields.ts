// A drawer's keys and values read into a block's fields, alike for a load
// reading the files (`org-sync/load.ts`), a reload (`org-sync/reload.ts`) and
// a paste reading its text (`paste-rows.ts`). Each reads the definitions and
// the bindings through `readFieldLookups`, and writes the rows through its own
// statements.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { buildPropertySlugIndex, parsePropertyValues, resolveDrawerKey } from '@aleph/org'
import { stripOrgLinks } from './org-links.js'
import { fieldRowId } from './tag-fields.js'
import { statement } from '../db/statements.js'

/** What resolves a drawer key to a field, read from the definitions and bindings. */
export interface FieldLookups {
  propDefIds: Set<string>
  propDefNames: Map<string, string>
  propSlugToIds: Map<string, string[]>
  tagPropSet: Set<string>
  /** The definitions in the trash, their names by id: a field's key names one by its id alone (`fieldOfKey`, backlog #1366). */
  trashedDefNames: Map<string, string>
}

/** The lookups from the definitions' ids, their names by id, and the bindings, as their reader found them. */
function fieldLookups(
  propDefIds: Set<string>,
  propDefNames: Map<string, string>,
  bindings: Array<{ tag: string; property_id: string }>,
  trashedDefNames: Map<string, string>,
): FieldLookups {
  const propSlugToIds = buildPropertySlugIndex([...propDefNames].map(([id, name]) => ({ id, name })))
  const tagPropSet = new Set(bindings.map((r) => `${r.tag}|${r.property_id}`))
  return { propDefIds, propDefNames, propSlugToIds, tagPropSet, trashedDefNames }
}

/**
 * The definitions and the bindings, as a drawer key resolves against them.
 * Read once for the tree pass, which would otherwise be N+1. A definition in
 * the trash names a field by its id alone (`fieldOfKey`): its holders' headings
 * link it and the trash file holds it (backlog #1366), and a hidden mark and a
 * view take it by its id too (backlog #1376). A slug and a tag's binding
 * resolve against the live definitions only (EA4).
 */
export function readFieldLookups(db: Database): FieldLookups {
  const propDefIds = new Set(
    (statement(db, 'SELECT id FROM property_definitions WHERE id NOT IN (SELECT block_id FROM trash)').all() as Array<{ id: string }>).map((r) => r.id),
  )
  const propDefNames = new Map<string, string>(
    (
      statement(
        db,
        'SELECT pd.id AS id, b.content AS content FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
          'WHERE pd.id NOT IN (SELECT block_id FROM trash)',
      ).all() as Array<{ id: string; content: string }>
    ).map((r) => [r.id, r.content]),
  )
  const trashedDefNames = new Map<string, string>(
    (
      statement(
        db,
        'SELECT pd.id AS id, b.content AS content FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id WHERE pd.id IN (SELECT block_id FROM trash)',
      ).all() as Array<{ id: string; content: string }>
    ).map((r) => [r.id, r.content]),
  )
  return fieldLookups(
    propDefIds,
    propDefNames,
    statement(db, 'SELECT tag, property_id FROM tag_properties').all() as Array<{ tag: string; property_id: string }>,
    trashedDefNames,
  )
}

/** The definition a field's key names: a live one by any of its keys, one in the trash by its id alone (backlog #1366). */
export function fieldOfKey(lookups: FieldLookups, key: string): string | null {
  const live = resolveDrawerKey(key, lookups.propDefIds, lookups.propSlugToIds)
  if (live !== null || !key.startsWith('prop@')) return live
  const id = key.slice('prop@'.length)
  return lookups.trashedDefNames.has(id) ? id : null
}

/**
 * A drawer's values grouped by key, in the order the keys first come:
 * Aleph writes one line per value, and a line typed in Emacs may hold
 * several links. Merging across lines is what stops a
 * UNIQUE(property_id, position) violation from dropping everything after
 * the first.
 */
export function groupDrawerValues(properties: ReadonlyArray<readonly [string, string]>): Array<[string, Array<[string, string | null]>]> {
  const grouped = new Map<string, Array<[string, string | null]>>()
  for (const [key, rawValue] of properties) {
    const parsed = parsePropertyValues(rawValue)
    const list = grouped.get(key)
    if (list !== undefined) list.push(...parsed)
    else grouped.set(key, parsed)
  }
  return [...grouped]
}

/** A drawer key's field row, as its writer stores it. */
export interface DrawerFieldRow {
  /** The row's id: a defined field's is the one its empty field reads under, so it holds across a rebuild (`fieldRowId`). */
  id: string
  /** The definition's name, or the key as written when it names none. */
  key: string
  /** The values' text, a link's label in place of the link. */
  value: string
  /** `tag` when a tag of the block binds the definition. */
  source: 'tag' | 'adhoc'
  propertyId: string | null
}

/** The row `key`'s `values` (at least one) make on `blockId`, which carries `tags`. */
export function drawerFieldRow(
  lookups: FieldLookups,
  blockId: string,
  key: string,
  tags: readonly string[],
  values: ReadonlyArray<[string, string | null]>,
): DrawerFieldRow {
  const propertyId = fieldOfKey(lookups, key)
  const source = propertyId !== null && tags.some((tag) => lookups.tagPropSet.has(`${tag}|${propertyId}`)) ? 'tag' : 'adhoc'
  const value = values.map(([v, r]) => (r === null ? stripOrgLinks(v) : v)).join(', ')
  const name = propertyId === null ? key : (lookups.propDefNames.get(propertyId) ?? lookups.trashedDefNames.get(propertyId) ?? key)
  const id = propertyId !== null ? fieldRowId(blockId, propertyId) : randomUUID()
  return { id, key: name, value, source, propertyId }
}

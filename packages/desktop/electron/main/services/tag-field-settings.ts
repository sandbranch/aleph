// A field's heading and part-of switch per tag that carries it
// (docs/plans/inverse-by-tag.md): a row per field and tag that differ from
// the field's own `inverse_name` and `part_of` (`tag_field_settings`,
// migrations v28, v29), the tag by its name, written to the definition's
// drawer as `:INVERSE_FOR:` and `:PART_OF_FOR:`. A holder answers to the first of its tags, in the order
// it got them, that carries the field and sets it; the field's own setting
// otherwise.

import type { Database } from 'better-sqlite3'
import { TAGS_BLOCK_ID, inverseSectionName, type TagFieldSetting, type TagFieldSettingPatch, present } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { statement } from '../db/statements.js'

/** Each tag whose Fields hold the field, in their order, with what it sets on it. */
export function getTagFieldSettings(ctx: Ctx, propertyId: string): TagFieldSetting[] {
  return tagSettingsByField(ctx.db, propertyId).get(propertyId) ?? []
}

/** Each field's tags, as `getTagFieldSettings` reads them, by the field's id: one field's, or every field's. */
export function tagSettingsByField(db: Database, propertyId?: string): Map<string, TagFieldSetting[]> {
  const rows = db
    .prepare(
      `SELECT tp.property_id AS property_id, min(t.id) AS tag_id, tp.tag AS tag, s.inverse_name AS inverse_name, s.part_of AS part_of
         FROM tag_properties tp
         JOIN blocks t ON t.content = tp.tag
         JOIN placements p ON p.block_id = t.id AND p.parent_id = '${TAGS_BLOCK_ID}'
         LEFT JOIN tag_field_settings s ON s.property_id = tp.property_id AND s.tag = tp.tag
        WHERE ${propertyId === undefined ? '1' : 'tp.property_id = ?'} AND t.id NOT IN (SELECT block_id FROM trash)
        GROUP BY tp.property_id, tp.tag
        ORDER BY tp.property_id, min(tp.rowid)`,
    )
    .all(...(propertyId === undefined ? [] : [propertyId])) as Array<{
    property_id: string
    tag_id: string
    tag: string
    inverse_name: string | null
    part_of: number | null
  }>
  const out = new Map<string, TagFieldSetting[]>()
  for (const r of rows) {
    const setting = { tagId: r.tag_id, tag: r.tag, inverseName: r.inverse_name, partOf: r.part_of === null ? null : r.part_of !== 0 }
    const list = out.get(r.property_id)
    if (list === undefined) out.set(r.property_id, [setting])
    else list.push(setting)
  }
  return out
}

function own(db: Database, propertyId: string): { inverseName: string | null; partOf: boolean } {
  const def = db.prepare('SELECT inverse_name, part_of FROM property_definitions WHERE id = ?').get(propertyId) as
    | { inverse_name: string | null; part_of: number }
    | undefined
  if (def === undefined) throw AppError.notFound(propertyId)
  return { inverseName: def.inverse_name, partOf: def.part_of !== 0 }
}

/** What a patch leaves a tag setting: a value equal to the field's own is no setting. */
function settingToKeep(
  patch: TagFieldSettingPatch,
  before: TagFieldSettingPatch,
  field: { inverseName: string | null; partOf: boolean },
): { inverseName: string | null; partOf: boolean | null } {
  let inverseName = patch.inverseName !== undefined ? patch.inverseName : before.inverseName ?? null
  let partOf = patch.partOf !== undefined ? patch.partOf : before.partOf ?? null
  if (inverseName !== null) inverseName = inverseName.trim()
  // As the field's own: no line of its own.
  if (inverseName !== null && inverseName === (field.inverseName ?? '')) inverseName = null
  if (partOf !== null && partOf === field.partOf) partOf = null
  return { inverseName, partOf }
}

/**
 * Set what a tag sets on a field; a setting equal to the field's own goes
 * back to "as the field", so the drawer writes only what differs. Returns
 * what it set before, for an undo.
 */
export function setTagFieldSetting(ctx: Ctx, propertyId: string, tag: string, patch: TagFieldSettingPatch): TagFieldSettingPatch {
  const { db } = ctx
  const field = own(db, propertyId)
  const was = db.prepare('SELECT inverse_name, part_of, position FROM tag_field_settings WHERE property_id = ? AND tag = ?').get(propertyId, tag) as
    | { inverse_name: string | null; part_of: number | null; position: number }
    | undefined
  const before: TagFieldSettingPatch = { inverseName: was?.inverse_name ?? null, partOf: was === undefined || was.part_of === null ? null : was.part_of !== 0 }
  const { inverseName, partOf } = settingToKeep(patch, before, field)
  if (inverseName === null && partOf === null) {
    db.prepare('DELETE FROM tag_field_settings WHERE property_id = ? AND tag = ?').run(propertyId, tag)
  } else {
    const position =
      was?.position ??
      ((db.prepare('SELECT coalesce(max(position), -1) + 1 FROM tag_field_settings WHERE property_id = ?').pluck().get(propertyId) as number | undefined) ?? 0)
    db.prepare(
      'INSERT INTO tag_field_settings (property_id, tag, inverse_name, part_of, position) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT (property_id, tag) DO UPDATE SET inverse_name = excluded.inverse_name, part_of = excluded.part_of',
    ).run(propertyId, tag, inverseName, partOf === null ? null : partOf ? 1 : 0, position)
  }
  numberTagFieldSettings(db, propertyId)
  ctx.requestOrgSync()
  return before
}

/**
 * A field's tags numbered in the order its drawer writes them, which a load
 * numbers them by: the tags with a heading of their own (`:INVERSE_FOR:`),
 * then those with a switch alone (`:PART_OF_FOR:`), each in the order they
 * came, and two of one number by the tag's name. The gesture numbers them so,
 * and so does a take of another device's rows: each device numbered its own
 * row first, and the merge holds both (#1940).
 */
export function numberTagFieldSettings(db: Database, propertyId: string): void {
  const order = statement(db, 'SELECT tag FROM tag_field_settings WHERE property_id = ? ORDER BY inverse_name IS NULL, position, tag', { pluck: true }).all(
    propertyId,
  ) as string[]
  const number = statement(db, 'UPDATE tag_field_settings SET position = ? WHERE property_id = ? AND tag = ? AND position IS NOT ?')
  order.forEach((t, i) => number.run(i, propertyId, t, i))
}

/**
 * SQL: the tag a holder's field answers to, the first of the holder's tags,
 * by name (the order the file writes them), whose `Fields` carry
 * the field, its own or by what it extends. `holder` and `propertyId` are
 * SQL expressions.
 */
function answeringTagSql(holder: string, propertyId: string): string {
  return (
    `(SELECT bt.tag FROM block_tags bt WHERE bt.block_id = ${holder} AND bt.tag IN ` +
    `(SELECT tag FROM effective_tag_properties WHERE property_id = ${propertyId} UNION SELECT tag FROM tag_properties WHERE property_id = ${propertyId}) ` +
    'ORDER BY bt.tag LIMIT 1)'
  )
}

/** SQL: `column` of the setting the holder's tag gives the field `def` (a `property_definitions` alias), or the field's own. */
export function holderSettingSql(holder: string, def: string, column: 'inverse_name' | 'part_of'): string {
  // Most fields set nothing per tag: their own setting, at one probe.
  return (
    `(CASE WHEN EXISTS (SELECT 1 FROM tag_field_settings sx WHERE sx.property_id = ${def}.id) ` +
    `THEN coalesce((SELECT s.${column} FROM tag_field_settings s WHERE s.property_id = ${def}.id AND s.tag = ${answeringTagSql(holder, `${def}.id`)}), ${def}.${column}) ` +
    `ELSE ${def}.${column} END)`
  )
}

/** SQL, true where the holder's field `def` makes it part of what it names: by its tag's switch, or the field's own. */
export function holderPartOfSql(holder: string, def: string): string {
  return `${holderSettingSql(holder, def, 'part_of')} = 1`
}

/**
 * The section each holder's field lists it under on the value's page: the
 * heading its tag gives the field, or the field's own; "Parts" for a
 * part-of field with none; null where it stays in References.
 */
function holderSections(db: Database, refs: ReadonlyArray<{ blockId: string; propertyId: string }>): Array<string | null> {
  if (refs.length === 0) return []
  const rows = db
    .prepare(
      `SELECT j.key AS i, ${holderSettingSql("(j.value ->> '$[0]')", 'pd', 'inverse_name')} AS name, ${holderSettingSql("(j.value ->> '$[0]')", 'pd', 'part_of')} AS part ` +
        "FROM json_each(?) j JOIN property_definitions pd ON pd.id = (j.value ->> '$[1]')",
    )
    .all(JSON.stringify(refs.map((r) => [r.blockId, r.propertyId]))) as Array<{ i: number; name: string | null; part: number | null }>
  const out: Array<string | null> = refs.map(() => null)
  for (const r of rows) out[r.i] = inverseSectionName({ inverseName: r.name || null, partOf: r.part === 1 })
  return out
}

/**
 * The section each holder's field lists it under, as `holderSections`
 * answers for the same refs: the definitions among them read once, and a
 * field no tag sets a heading or a switch on answering its own at once;
 * only the rest go through `holderSections`, which reads each holder's
 * tags (EA15b part 9, decision 6: 0.58 ms against 23.6 at 500k blocks, a
 * node 56,484 values name). A ref with no definition stays in References.
 */
export function sectionsByField(db: Database, refs: ReadonlyArray<{ blockId: string; propertyId: string | null }>): Array<string | null> {
  const out: Array<string | null> = refs.map(() => null)
  if (refs.length === 0) return out
  const ids = [...new Set(refs.flatMap((r) => (r.propertyId === null ? [] : [r.propertyId])))]
  if (ids.length === 0) return out
  const defs = new Map<string, { own: string | null; set: boolean }>()
  for (const d of statement(db, 'SELECT pd.id AS id, pd.inverse_name AS inverse_name, pd.part_of AS part_of, ' +
        'EXISTS (SELECT 1 FROM tag_field_settings s WHERE s.property_id = pd.id) AS set_by_tag ' +
        'FROM property_definitions pd WHERE pd.id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(ids)) as Array<{ id: string; inverse_name: string | null; part_of: number | null; set_by_tag: number }>) {
    defs.set(d.id, { own: inverseSectionName({ inverseName: d.inverse_name || null, partOf: d.part_of === 1 }), set: d.set_by_tag === 1 })
  }
  const byTag: number[] = []
  refs.forEach((r, i) => {
    const def = r.propertyId === null ? undefined : defs.get(r.propertyId)
    if (def === undefined) return
    if (def.set) byTag.push(i)
    else out[i] = def.own
  })
  if (byTag.length > 0) {
    const names = holderSections(
      db,
      byTag.map((i) => ({ blockId: present(refs[i]).blockId, propertyId: present(present(refs[i]).propertyId) })),
    )
    byTag.forEach((i, k) => {
      out[i] = names[k] ?? null
    })
  }
  return out
}

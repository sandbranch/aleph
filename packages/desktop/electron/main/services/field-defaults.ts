// A field's default (FD4, docs/plans/fields.md): when a tag is added to a
// block, each field the tag binds (its own and those it inherits) that has
// a default and no value on the block takes the default, as an ordinary
// value from then on. A Date's default is a system variable, copied now
// (docs/plans/system-variables.md): Today the day it is applied, Now the
// moment, Block created the block's own; an option is named by its link;
// anything else is the text. A field set by a variable takes no default.

import { present, now as clockNow } from '@aleph/shared'
import { formatDateValue, picksNodes, readValuesMode, resolveSystemVariable, systemVariable, type PrimitiveType } from '@aleph/shared'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { addPropertyValue } from './block-properties.js'
import { setDatePropertyValue } from './date-values.js'
import { effectiveFieldIds } from './tag-lineage.js'
import { fieldRowId } from './tag-fields.js'
import { stripOrgLinks } from './org-links.js'

/** The node an option default names, `[[id:X][Label]]`, or null for text. */
function optionTarget(raw: string): string | null {
  return /^\[\[id:([^\]]+)\](?:\[[^\]]*\])?\]$/.exec(raw.trim())?.[1] ?? null
}

/** The statements a fill reads, prepared once per call. */
function reads(ctx: Ctx) {
  const db = ctx.db
  return {
    def: statement(db, 'SELECT type, default_value, set_by, values_mode FROM property_definitions WHERE id = ?'),
    times: statement(db, 'SELECT created_at, updated_at FROM blocks WHERE id = ?'),
    holds: statement(
      db,
      'SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id ' +
        'WHERE bp.block_id = ? AND bp.property_id = ? LIMIT 1',
    ),
    hidden: statement(db, 'SELECT 1 FROM block_hidden_fields WHERE block_id = ? AND property_id = ?'),
  }
}

interface Def { type: PrimitiveType; default_value: string | null; set_by: string | null; values_mode: string | null }

/** The field's default, when it has one a block can take. */
function defaultOf(r: ReturnType<typeof reads>, propertyId: string): Def | null {
  const d = r.def.get(propertyId) as Def | undefined
  if (d === undefined || d.default_value === null || d.default_value === '' || d.set_by !== null) return null
  // A Default is left unapplied while Values is Nodes: a typed default would
  // write text into a field that takes only nodes (docs/plans/one-field-type-for-writing.md).
  if (picksNodes(d.type, readValuesMode(d.values_mode))) return null
  return d
}

/** Whether the block's field is empty and shown, so a default may fill it. */
function waitsForDefault(r: ReturnType<typeof reads>, blockId: string, propertyId: string): boolean {
  return r.holds.get(blockId, propertyId) === undefined && r.hidden.get(blockId, propertyId) === undefined
}

/** Writes `d` into the block's empty field; the value's id, or null when it can't. */
function writeDefault(ctx: Ctx, r: ReturnType<typeof reads>, at: { blockId: string; propertyId: string }, d: Def, now: number): string | null {
  const { blockId, propertyId } = at
  const field = { id: fieldRowId(blockId, propertyId), blockId, propertyId }
  const raw = present(d.default_value)
  if (d.type === 'date') {
    const variable = systemVariable(raw)
    if (variable === null || !variable.copies || variable.type !== 'date') return null
    const block = r.times.get(blockId) as { created_at: number; updated_at: number } | undefined
    if (block === undefined) return null
    const date = resolveSystemVariable(variable.id, {
      createdAt: block.created_at,
      updatedAt: block.updated_at,
      closedAt: null,
      now: new Date(now),
    })
    if (date === null) return null
    const value = addPropertyValue(ctx, field, '', null)
    setDatePropertyValue(ctx, value.id, formatDateValue(date))
    return value.id
  }
  // An option, by its link: the node itself, under its name now.
  const target = optionTarget(raw)
  if (target !== null) {
    const name = statement(ctx.db, 'SELECT content FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)', {
      pluck: true,
    }).get(target) as string | undefined
    if (name === undefined) return null
    return addPropertyValue(ctx, field, stripOrgLinks(name), target).id
  }
  return addPropertyValue(ctx, field, raw, null).id
}

/** Writes the defaults `tag` brings to `blockId`; the ids of the values written. */
export function applyFieldDefaults(ctx: Ctx, blockId: string, tag: string): string[] {
  const now = clockNow()
  const r = reads(ctx)
  const written: string[] = []
  for (const propertyId of new Set(effectiveFieldIds(ctx.db, tag))) {
    const d = defaultOf(r, propertyId)
    if (d === null || !waitsForDefault(r, blockId, propertyId)) continue
    const id = writeDefault(ctx, r, { blockId, propertyId }, d, now)
    if (id !== null) written.push(id)
  }
  return written
}

/**
 * The blocks already tagged whose field a newly set default would fill
 * (TASKS.md, your answer of 2026-10-13): live blocks carrying a tag that
 * binds the field, itself or through a tag it extends, with the field empty
 * and not taken off. None for a Today or Now default, which says when the
 * tag went on and has no answer for a block tagged long ago; Block created
 * fills each block's own date.
 */
function blocksToFill(ctx: Ctx, propertyId: string): { def: Def; blocks: string[] } | null {
  const db = ctx.db
  const r = reads(ctx)
  const d = defaultOf(r, propertyId)
  if (d === null) return null
  if (d.type === 'date' && systemVariable(d.default_value)?.id !== 'created') return null
  const tags = (db.prepare('SELECT DISTINCT tag FROM block_tags').pluck().all() as string[])
    .filter(tag => effectiveFieldIds(db, tag).includes(propertyId))
  if (tags.length === 0) return { def: d, blocks: [] }
  const blocks = (db
    .prepare(
      'SELECT DISTINCT block_id FROM block_tags WHERE tag IN (SELECT value FROM json_each(?)) AND implied = 0 ' +
        'AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY block_id',
    )
    .pluck()
    .all(JSON.stringify(tags)) as string[])
    .filter(id => waitsForDefault(r, id, propertyId))
  return { def: d, blocks }
}

/** How many empty fields `fillFieldDefault` would write now. */
export function countFieldDefaultFill(ctx: Ctx, propertyId: string): number {
  return blocksToFill(ctx, propertyId)?.blocks.length ?? 0
}

/**
 * Fill the field's default into the empty fields of the blocks already
 * tagged, in one transaction; the ids of the values written, which an undo
 * takes away.
 */
export function fillFieldDefault(ctx: Ctx, propertyId: string): string[] {
  const written: string[] = []
  ctx.db.transaction(() => {
    const fill = blocksToFill(ctx, propertyId)
    if (fill === null) return
    const now = clockNow()
    const r = reads(ctx)
    for (const blockId of fill.blocks) {
      const id = writeDefault(ctx, r, { blockId, propertyId }, fill.def, now)
      if (id !== null) written.push(id)
    }
  })()
  return written
}

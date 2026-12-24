// The rows' toolbar over a selection (backlog #112, docs/plans/rows-toolbar.md,
// parts 2 and 3): the tags and the fields the selected blocks hold, read in
// one call, and a field set on every selected block that has it, as one call
// whose receipt its undo reads. Repeat (#144) sets a field through the same
// call. Both writes run in steps (`write-line.ts`) from `LONG_ROWS` blocks.

import {
  formatDateValue,
  parseDateValue,
  type SelectionFacts,
  type SelectionField,
  type SetFieldReceipt,
  type SetFieldRequest,
  type SetFieldRow,
  type PrimitiveType,
  type ValuesMode,
  now,
} from '@aleph/shared'
import { statement } from '../db/statements.js'
import { addPropertyValue, putFieldRowsBack, removePropertyValue } from './block-properties.js'
import { inFieldSql } from './node-places.js'
import { takeAwayMade } from './take-away.js'
import { bringBackRemovedNode, removeValue } from './value-removal.js'
import { setDatePropertyValue } from './date-values.js'
import { stripOrgLinks } from './org-links.js'
import { boundFieldTags, fieldRowId } from './tag-fields.js'
import { syncBoxFromFieldRow } from './tag-tasks.js'
import { runSteps } from './write-line.js'
import { AppError, type Ctx, type WriteSteps } from './context.js'

interface Definition {
  name: string
  type: PrimitiveType
  valuesMode: ValuesMode
  /** A formula or a variable sets it: no one's to fill. */
  setBy: boolean
}

function definition(ctx: Ctx, propertyId: string): Definition | null {
  const row = statement(
    ctx.db,
    `SELECT b.content AS name, pd.type AS type, pd.values_mode AS mode, pd.set_by IS NOT NULL AS setBy
       FROM property_definitions pd JOIN blocks b ON b.id = pd.id
      WHERE pd.id = ? AND pd.id NOT IN (SELECT block_id FROM trash)`,
  ).get(propertyId) as { name: string; type: PrimitiveType; mode: ValuesMode; setBy: number } | undefined
  return row === undefined ? null : { name: row.name, type: row.type, valuesMode: row.mode, setBy: row.setBy !== 0 }
}

/**
 * The fields `blockId` shows that a value can be set on: those its tags give
 * it and it doesn't hide, then those it holds a row of, each a definition's.
 */
function settableFields(ctx: Ctx, blockId: string): string[] {
  const { db } = ctx
  const hidden = new Set(statement(db, 'SELECT property_id FROM block_hidden_fields WHERE block_id = ?', { pluck: true }).all(blockId) as string[])
  const out = new Set<string>()
  for (const pid of boundFieldTags(db, blockId).keys()) if (!hidden.has(pid)) out.add(pid)
  for (const pid of statement(db, 'SELECT property_id FROM block_properties WHERE block_id = ? AND property_id IS NOT NULL ORDER BY created_at, rowid', {
    pluck: true,
  }).all(blockId) as string[])
    out.add(pid)
  return [...out]
}

/** A block's values of a field, each by the text it reads as. */
function valueLabels(ctx: Ctx, blockId: string, propertyId: string): Array<{ label: string; refBlockId: string | null }> {
  const rows = statement(
    ctx.db,
    `SELECT bpv.value AS value, bpv.ref_block_id AS ref, vb.content AS content
       FROM block_properties bp
       JOIN block_property_values bpv ON bpv.property_id = bp.id
       LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id
      WHERE bp.block_id = ? AND bp.property_id = ?
      ORDER BY bpv.position`,
  ).all(blockId, propertyId) as Array<{ value: string; ref: string | null; content: string | null }>
  // A value that follows its node is stored empty (EA15b part 2): its node's text names it.
  return rows.map((r) => ({ label: r.value !== '' ? r.value : stripOrgLinks(r.content ?? ''), refBlockId: r.ref }))
}

/** What the blocks that have a field hold, from each one's values read as text. */
function summary(ctx: Ctx, propertyId: string, having: readonly string[], seen: ReadonlySet<string>): SelectionField['value'] {
  if (seen.size !== 1) return { kind: 'mixed' }
  const only = JSON.parse([...seen][0] ?? '[]') as string[]
  if (only.length === 0) return { kind: 'empty' }
  if (only.length > 1) return { kind: 'mixed' }
  const first = valueLabels(ctx, having[0] ?? '', propertyId)[0]
  return { kind: 'same', label: only[0] ?? '', refBlockId: first?.refBlockId ?? null }
}

/**
 * The tags and the fields the selected blocks hold (`selection_facts`): each
 * tag with the blocks that carry it, and each field a value can be set on
 * with the blocks that have it and what they hold, the same value, "mixed",
 * or none.
 */
export function selectionFacts(ctx: Ctx, blockIds: readonly string[]): SelectionFacts {
  const ids = [...new Set(blockIds)]
  const tags = new Map<string, string[]>()
  const carried = statement(ctx.db, 'SELECT tag FROM block_tags WHERE block_id = ? ORDER BY tag', { pluck: true })
  const fields = new Map<string, { def: Definition; blockIds: string[]; seen: Set<string> }>()
  const defs = new Map<string, Definition | null>()
  const settable = (pid: string): Definition | null => {
    if (!defs.has(pid)) defs.set(pid, definition(ctx, pid))
    const def = defs.get(pid) ?? null
    return def === null || def.setBy ? null : def
  }
  for (const blockId of ids) {
    for (const tag of carried.all(blockId) as string[]) tags.set(tag, [...(tags.get(tag) ?? []), blockId])
    for (const pid of settableFields(ctx, blockId)) {
      const def = settable(pid)
      if (def === null) continue
      const field = fields.get(pid) ?? { def, blockIds: [], seen: new Set<string>() }
      field.blockIds.push(blockId)
      field.seen.add(JSON.stringify(valueLabels(ctx, blockId, pid).map((v) => v.label)))
      fields.set(pid, field)
    }
  }
  return {
    tags: [...tags].map(([tag, carriers]) => ({ tag, blockIds: carriers })),
    fields: [...fields].map(([propertyId, { def, blockIds: having, seen }]) => ({
      propertyId,
      name: def.name,
      type: def.type,
      valuesMode: def.valuesMode,
      blockIds: having,
      value: summary(ctx, propertyId, having, seen),
    })),
  }
}

/** `setFieldOnBlocks` in one go: under `LONG_ROWS` blocks. */
export function setFieldOnBlocks(ctx: Ctx, request: SetFieldRequest): SetFieldReceipt {
  const out = ctx.db.transaction(() => runSteps(setFieldOnBlocksSteps(ctx, request).steps))()
  ctx.requestOrgSync()
  return out
}

/**
 * A field set on blocks (`set_field_on_blocks`): on each block that has the
 * field (`settableFields`), its values go and the one given takes their
 * place, one value whatever the field takes. A block that lacks the field is
 * skipped (your answer of 2026-12-12). The receipt holds each changed
 * block's field row and values as they were, for `undoSetFieldOnBlocks`. A
 * block a step.
 */
export function setFieldOnBlocksSteps(ctx: Ctx, request: SetFieldRequest): WriteSteps<SetFieldReceipt> {
  const { db } = ctx
  const { propertyId, value, refBlockId } = request
  const def = definition(ctx, propertyId)
  if (def === null) throw AppError.notFound(propertyId)
  if (def.setBy) throw AppError.invalidInput('a formula or a variable sets this field')
  const date = def.type === 'date' ? parseDateValue(value) : null
  if (def.type === 'date' && date === null) throw AppError.invalidInput(`not a date value: ${value}`)
  const ids = [...new Set(request.blockIds)]
  const rowOf = statement(db, 'SELECT * FROM block_properties WHERE block_id = ? AND property_id = ?')
  const valuesOf = statement(db, 'SELECT * FROM block_property_values WHERE property_id = ? ORDER BY position')
  const madeRef = statement(db, 'SELECT ref_block_id FROM block_property_values WHERE id = ?', { pluck: true })
  /** The field set on one block that has it: its values go, the one given takes their place. */
  const setOn = (blockId: string): SetFieldRow => {
    const row = (rowOf.get(blockId, propertyId) as Record<string, unknown> | undefined) ?? null
    const values = row === null ? [] : (valuesOf.all(row['id']) as Array<Record<string, unknown>>)
    // A value's node that lived in it alone goes to the Trash, as a removed value's does.
    const trashed = values.flatMap((v) => {
      const node = removeValue(ctx, v['id'] as string, true).trashed
      return node === null ? [] : [node]
    })
    const field = { id: row === null ? fieldRowId(blockId, propertyId) : (row['id'] as string), blockId, propertyId }
    // A Date's own block holds its Org stamp, as its picker writes it.
    const added = addPropertyValue(ctx, field, date === null ? value : '', date === null ? refBlockId : null)
    if (date !== null) setDatePropertyValue(ctx, added.id, formatDateValue(date))
    const made = refBlockId === null || date !== null ? (madeRef.get(added.id) as string | null) : null
    return { blockId, valueId: added.id, row, values, made, trashed }
  }
  function* steps(): Generator<number, SetFieldReceipt, void> {
    const rows: SetFieldRow[] = []
    let done = 0
    for (const blockId of ids) {
      if (settableFields(ctx, blockId).includes(propertyId)) rows.push(setOn(blockId))
      yield ++done
    }
    return { propertyId, asked: ids.length, rows }
  }
  return { kind: 'change', total: ids.length, steps: steps() }
}

/** `undoSetFieldOnBlocks` in one go. */
export function undoSetFieldOnBlocks(ctx: Ctx, receipt: SetFieldReceipt): void {
  ctx.db.transaction(() => {
    runSteps(undoSetFieldOnBlocksSteps(ctx, receipt).steps)
  })()
  ctx.requestOrgSync()
}

/**
 * The undo of `setFieldOnBlocks` (`undo_set_field_on_blocks`): on each block
 * it changed, the value it set goes, and the field's row and values come back
 * as they were; a row the set made goes with its value. A block a step.
 */
export function undoSetFieldOnBlocksSteps(ctx: Ctx, receipt: SetFieldReceipt): WriteSteps<void> {
  const { db } = ctx
  const valueExists = statement(db, 'SELECT 1 FROM block_property_values WHERE id = ?')
  const held = statement(db, `SELECT ${inFieldSql('?')} OR EXISTS (SELECT 1 FROM placements WHERE block_id = ?)`, { pluck: true })
  const dropMade = statement(
    db,
    'DELETE FROM block_properties WHERE block_id = ? AND property_id = ? AND id NOT IN (SELECT property_id FROM block_property_values)',
  )
  function* steps(): Generator<number, void, void> {
    let done = 0
    for (const { blockId, valueId, row, values, made, trashed } of receipt.rows) {
      if (valueExists.get(valueId) !== undefined) removePropertyValue(ctx, valueId)
      // The value's own node the set made goes with it, for good while nothing holds it.
      if (made !== null && held.get(made, made) === 0) takeAwayMade(ctx, made)
      for (const id of trashed) bringBackRemovedNode(ctx, id)
      if (row === null) dropMade.run(blockId, receipt.propertyId)
      else {
        putFieldRowsBack(ctx, row, values)
        // A field a tag maps the checkbox onto ticks it back as it was (T9).
        syncBoxFromFieldRow(db, row['id'] as string, now())
      }
      yield ++done
    }
  }
  return { kind: 'change', total: receipt.rows.length, steps: steps() }
}

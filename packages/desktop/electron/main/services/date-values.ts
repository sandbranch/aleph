// A Date field's value (docs/plans/datetime.md, DT1): a day, a moment or a
// range, kept in `bpv.value` as its value string, and in its own value block
// as the Org timestamp the file holds. The writer writes that block's
// stamp, bare, on the holder's drawer line (`ownLine`).

import { newBlockId, type TypedValue, now as clockNow } from '@aleph/shared'
import { formatDateValue, formatOrgDate, parseDateValue, parseOrgDate, repeaterOf, setRepeater } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { fieldCountSql } from './node-places.js'
import { AppError, type Ctx } from './context.js'

/**
 * Set a Date value to `value`, a value string, or '' for none. A repeater or
 * a warning the old stamp carried stays on the new one, unless `repeat`
 * names the repeater to write in its place (`+2w`), or '' to drop it (DT4,
 * docs/plans/datetime.md); a warning stays either way. A value pointing at
 * a node that lives elsewhere (a field retyped to Date while it held a node)
 * gets a block of its own.
 */
export function setDatePropertyValue(ctx: Ctx, valueId: string, value: string, repeat?: string): void {
  const { db } = ctx
  const parsed = value === '' ? null : parseDateValue(value)
  if (value !== '' && parsed === null) throw AppError.invalidInput(`not a date value: ${value}`)
  const row = statement(
    db,
    `SELECT bpv.ref_block_id AS ref, vb.content AS content,
            (SELECT COUNT(*) FROM placements WHERE block_id = bpv.ref_block_id) AS placed,
            (SELECT COUNT(*) FROM placements WHERE parent_id = bpv.ref_block_id) AS children,
            ${fieldCountSql('bpv.ref_block_id')} AS users
       FROM block_property_values bpv
       LEFT JOIN blocks vb ON vb.id = bpv.ref_block_id
      WHERE bpv.id = ?`,
  ).get(valueId) as { ref: string | null; content: string | null; placed: number; children: number; users: number } | undefined
  if (row === undefined) throw AppError.notFound(valueId)

  const now = clockNow()
  const kept = parseOrgDate(row.content ?? '')?.cookies ?? ''
  if (repeat !== undefined && repeat !== '' && repeaterOf(repeat) === null) throw AppError.invalidInput(`not a repeater: ${repeat}`)
  const cookies = repeat === undefined ? kept : setRepeater(kept, repeat)
  const text = parsed === null ? '' : formatOrgDate(parsed, cookies)
  const own = row.ref !== null && row.content !== null && row.placed === 0 && row.children === 0 && row.users === 1
  let ref = row.ref
  if (own) {
    statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(text, now, ref)
  } else {
    ref = newBlockId(now)
    statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(
      ref,
      text,
      now,
      now,
    )
  }
  statement(db, 'UPDATE block_property_values SET ref_block_id = ?, value = ?, updated_at = ? WHERE id = ?').run(
    ref,
    parsed === null ? '' : formatDateValue(parsed),
    now,
    valueId,
  )
  ctx.requestOrgSync()
}

/** A Date value's first day, on `bpv`: its value string starts with it. */
export const DATE_FIRST_DAY_SQL = 'substr(bpv.value, 1, 10)'
/** A Date value's last day: its range's end, or its first. */
export const DATE_LAST_DAY_SQL =
  "(CASE WHEN instr(bpv.value, '/') > 0 THEN substr(bpv.value, instr(bpv.value, '/') + 1, 10) ELSE substr(bpv.value, 1, 10) END)"
/** A Date value's first point, its range's start or the value itself: `2026-10-08` or `2026-10-08T14:00`. */
const DATE_FIRST_POINT_SQL = "(CASE WHEN instr(bpv.value, '/') > 0 THEN substr(bpv.value, 1, instr(bpv.value, '/') - 1) ELSE bpv.value END)"
/** A Date value's last point, its range's end or the value itself. */
const DATE_LAST_POINT_SQL = "(CASE WHEN instr(bpv.value, '/') > 0 THEN substr(bpv.value, instr(bpv.value, '/') + 1) ELSE bpv.value END)"
/**
 * The moment a Date value starts, as `YYYY-MM-DDTHH:MM` text: its time, or
 * its day's start for a day with none (2026-10-12: a clause compares with a
 * moment).
 */
export const DATE_START_MOMENT_SQL = `(CASE WHEN length(${DATE_FIRST_POINT_SQL}) > 10 THEN substr(${DATE_FIRST_POINT_SQL}, 1, 16) ELSE substr(${DATE_FIRST_POINT_SQL}, 1, 10) || 'T00:00' END)`
/** The moment it ends: its last time, or its last day's end, `T24:00`, which sorts after every time of the day. */
export const DATE_END_MOMENT_SQL = `(CASE WHEN length(${DATE_LAST_POINT_SQL}) > 10 THEN substr(${DATE_LAST_POINT_SQL}, 1, 16) ELSE substr(${DATE_LAST_POINT_SQL}, 1, 10) || 'T24:00' END)`
/**
 * `bp` is a Date field's row, a field a person fills. A field a variable
 * sets reads its value from the node, and the values it held before stay in
 * the file, unread (docs/engine.md, Set by; backlog #1670).
 */
export const DATE_FIELD_SQL = "bp.property_id IN (SELECT id FROM property_definitions WHERE type = 'date' AND set_by IS NULL)"

/**
 * The ids of the Date values the day `?` falls in: a day or a moment on it,
 * found by its first ten characters, and a range covering it, found among
 * the ranges that end on the day or after (migration v38's two indexes,
 * whose WHERE these repeat, named so the planner never reads a field's every
 * value). Binds three `?`: the day, three times. Today's page reads its own
 * values and the ranges still running, never every date in the workspace.
 */
export const DATE_VALUES_COVERING_DAY_SQL = `
  SELECT bpv.id FROM block_property_values bpv INDEXED BY idx_bpv_date_day JOIN block_properties bp ON bp.id = bpv.property_id
   WHERE substr(bpv.value, 1, 10) = ? AND bpv.value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' AND instr(bpv.value, '/') = 0
     AND ${DATE_FIELD_SQL}
  UNION
  SELECT bpv.id FROM block_property_values bpv INDEXED BY idx_bpv_date_range JOIN block_properties bp ON bp.id = bpv.property_id
   WHERE bpv.value GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*/*' AND substr(bpv.value, instr(bpv.value, '/') + 1, 10) >= ? AND substr(bpv.value, 1, 10) <= ?
     AND ${DATE_FIELD_SQL}`

/**
 * The blocks holding a value of the field `?` that the day `?` falls in
 * (#1587, D15): the values on the day by migration v38's two indexes
 * (`DATE_VALUES_COVERING_DAY_SQL`), then their holders. "Due is this day"
 * reads the few values on its day, never every holder of Due. Binds four
 * `?`: the day three times, then the field's definition.
 */
export const DATE_HOLDERS_ON_DAY_SQL = `SELECT hp.block_id AS id FROM (${DATE_VALUES_COVERING_DAY_SQL}) d
  CROSS JOIN block_property_values dv ON dv.id = d.id
  CROSS JOIN block_properties hp ON hp.id = dv.property_id
  WHERE hp.property_id = ?`

/**
 * The day an "is" clause's one date value falls on (D15): `today` for Today
 * and Now, a day or a moment's own day; null for "this day" left unresolved,
 * a value naming a node, more than one value, or text that is no date.
 */
export function clauseDay(values: readonly TypedValue[], today: string): string | null {
  if (values.length !== 1) return null
  const v = values[0]
  if (v?.type !== 'date' || (v.refBlockId !== undefined && v.refBlockId !== null)) return null
  if (v.dateConstant === 'today' || v.dateConstant === 'now') return today
  if (v.dateConstant !== undefined) return null
  return /^\d{4}-\d{2}-\d{2}/.test(v.raw) ? v.raw.slice(0, 10) : null
}

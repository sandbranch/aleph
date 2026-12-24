// A tick on a repeating task (docs/plans/datetime.md, DT3), as Emacs does
// it: every active stamp of the task's that carries a repeater moves on
// (its planning line, its Date values, its note), the task stays to do with
// no done time, and `:LAST_REPEAT:` records the tick. Emacs's log line is
// not written.

import type { Database } from 'better-sqlite3'
import { formatDateValue, parseOrgDate, repeatOrgDates, type RepeatReceipt, present, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { type Ctx } from './context.js'

/**
 * Move the task's repeating stamps on, at `now`. Null when none repeats,
 * and nothing is written: the tick is an ordinary one.
 */
export function repeatTask(db: Database, blockId: string, now: number): RepeatReceipt | null {
  const at = new Date(now)
  const block = statement(db, 'SELECT planning, note, last_repeat FROM blocks WHERE id = ?').get(blockId) as
    | { planning: string | null; note: string; last_repeat: number | null }
    | undefined
  if (block === undefined) return null
  const planning = block.planning === null ? null : repeatOrgDates(block.planning, at)
  const note = repeatOrgDates(block.note, at)
  const values = (
    statement(
      db,
      `SELECT bpv.id AS valueId, bpv.value AS value, vb.id AS refBlockId, vb.content AS content, pd.type AS type
         FROM block_property_values bpv
         JOIN block_properties bp ON bp.id = bpv.property_id
         JOIN blocks vb ON vb.id = bpv.ref_block_id
         LEFT JOIN property_definitions pd ON pd.id = bp.property_id
        WHERE bp.block_id = ? AND instr(vb.content, '<') > 0
          AND vb.id NOT IN (SELECT block_id FROM placements)`,
    ).all(blockId) as Array<{ valueId: string; value: string; refBlockId: string; content: string; type: string | null }>
  )
    .map(v => ({ ...v, next: repeatOrgDates(v.content, at) }))
    .filter(v => v.next !== null)
  if (planning === null && note === null && values.length === 0) return null

  const receipt: RepeatReceipt = {
    blockId,
    planning: block.planning,
    note: block.note,
    lastRepeat: block.last_repeat,
    values: values.map(({ valueId, value, refBlockId, content }) => ({ valueId, value, refBlockId, content })),
  }
  statement(
    db,
    "UPDATE blocks SET task_state = 'todo', closed_at = NULL, planning = ?, note = ?, last_repeat = ?, updated_at = ? WHERE id = ?",
  ).run(planning ?? block.planning, note ?? block.note, now, now, blockId)
  for (const v of values) {
    statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(v.next, now, v.refBlockId)
    // A Date value keeps its value string; any other keeps its text.
    const read = v.type === 'date' ? parseOrgDate(present(v.next)) : null
    statement(db, 'UPDATE block_property_values SET value = ?, updated_at = ? WHERE id = ?').run(
      read === null ? v.next : formatDateValue(read.value),
      now,
      v.valueId,
    )
  }
  return receipt
}

/** Put back what a repeating tick moved. The task's state is the caller's. */
export function undoRepeat(ctx: Ctx, receipt: RepeatReceipt): void {
  const { db } = ctx
  const now = clockNow()
  statement(db, 'UPDATE blocks SET planning = ?, note = ?, last_repeat = ?, updated_at = ? WHERE id = ?').run(
    receipt.planning,
    receipt.note,
    receipt.lastRepeat,
    now,
    receipt.blockId,
  )
  for (const v of receipt.values) {
    statement(db, 'UPDATE blocks SET content = ?, updated_at = ? WHERE id = ?').run(v.content, now, v.refBlockId)
    statement(db, 'UPDATE block_property_values SET value = ?, updated_at = ? WHERE id = ?').run(v.value, now, v.valueId)
  }
  ctx.requestOrgSync()
}

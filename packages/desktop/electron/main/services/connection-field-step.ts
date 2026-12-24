// The step a connection's property write records (`set_property`,
// `clear_property`; backlog #1852). The write takes a field's values off by
// the rule of a value you remove (`removeValue`): a node the field alone held
// goes to the Trash when it holds something. Its undo takes off what the
// write left in the field with no rule, then takes the value nodes the write
// made away for good, since an undo leaves nothing in the Trash
// (`take-away.ts`), brings the nodes it put in the Trash back out of it, and
// gives the field its values again. Its redo brings the made nodes back under
// their ids, so the next undo finds them, and names them as the values.

import type { ConnectionStep, WorkspaceOp } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'

const PLUCK = { pluck: true }

/**
 * Runs a property write, `run`, and gives its step the undo and the redo
 * that follow what it made and what it put in the Trash. `before` is the
 * field's values on `holder` as ops, read before the write.
 */
export function fieldWriteStep<T extends { text: string; step: ConnectionStep }>(
  db: Database,
  holder: string,
  field: string,
  before: WorkspaceOp[],
  run: () => T,
): T {
  const inTrash = statement(db, 'SELECT 1 FROM trash WHERE block_id = ? AND root_id IS NULL')
  const refs = before.flatMap((op) => (op.op === 'field' && op.ref !== undefined ? [op.ref] : []))
  const trashedAlready = new Set(refs.filter((ref) => inTrash.get(ref) !== undefined))
  // A block the write makes has a rowid past every block there before it.
  const last = statement(db, 'SELECT ifnull(MAX(rowid), 0) FROM blocks', PLUCK).get() as number
  const done = run()
  const made = statement(
    db,
    `SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
      JOIN blocks b ON b.id = v.ref_block_id WHERE bp.block_id = ? AND b.rowid > ?`,
    PLUCK,
  ).all(holder, last) as string[]
  const trashed = refs.filter((ref) => !trashedAlready.has(ref) && inTrash.get(ref) !== undefined)
  const undo: WorkspaceOp[] = [
    { op: 'unfield', id: holder, field, undo: true },
    ...made.map((id): WorkspaceOp => ({ op: 'take-away', id })),
    ...trashed.map((id): WorkspaceOp => ({ op: 'bring-back', id })),
    ...before,
  ]
  const redo: WorkspaceOp[] =
    made.length === 0
      ? done.step.redo
      : [...made.map((id): WorkspaceOp => ({ op: 'bring-back', id })), ...made.map((ref): WorkspaceOp => ({ op: 'field', id: holder, field, ref }))]
  return { ...done, step: { ...done.step, undo, redo } }
}

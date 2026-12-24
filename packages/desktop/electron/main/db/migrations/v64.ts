import type { Database } from 'better-sqlite3'

// What a Trash entry keeps of what its going changed
// (docs/plans/restore-puts-links-back.md; backlog #50 and #68). `unlinked`
// holds, as JSON, each mention a Delete everywhere made plain text with its
// text before, and each value it gave a plain node, so the Trash's Restore
// points them back. `value_from` holds, as JSON, the row and the field a
// value's node left, so the Trash names them. Both are set on an entry's own
// row alone, and the trash file keeps them as drawer lines.

export function v64(db: Database): void {
  db.exec('ALTER TABLE trash ADD COLUMN unlinked TEXT')
  db.exec('ALTER TABLE trash ADD COLUMN value_from TEXT')
}

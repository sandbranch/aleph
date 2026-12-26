import type { Database } from 'better-sqlite3'

// A list's numbers (docs/plans/numbered-rows.md): its rows show their place
// in it, worked out in the window. Written to the list's drawer as
// `:NUMBERED: t`.
export function v67(db: Database): void {
  db.exec('ALTER TABLE block_views ADD COLUMN numbered INTEGER NOT NULL DEFAULT 0')
}

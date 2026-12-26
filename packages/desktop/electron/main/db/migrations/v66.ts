import type { Database } from 'better-sqlite3'

// The weekly review's Finished list reads a repeating task by the last time it
// was done (docs/plans/weekly-review.md): a repeating task sets its box again,
// so `closed_at` is empty and `last_repeat` is what says when.

export function v66(db: Database): void {
  db.exec('CREATE INDEX idx_blocks_last_repeat ON blocks(last_repeat) WHERE last_repeat IS NOT NULL')
}

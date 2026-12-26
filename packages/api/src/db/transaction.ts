// One write to the database, whole or not at all. `BEGIN IMMEDIATE` takes the write lock at
// its start, so what the run reads can't change under it.

import type { DatabaseSync } from 'node:sqlite'

function rollBack(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK')
  } catch {
    // why: SQLite ends a transaction itself after an error such as a full disk, and that first error is the one to report.
  }
}

/** Commits when `keep` accepts the run's answer, and rolls back when it refuses it or the run throws. `run` is synchronous. */
export function inTransaction<T>(db: DatabaseSync, run: () => T, keep: (result: T) => boolean): T {
  db.exec('BEGIN IMMEDIATE')
  let committed = false
  try {
    const result = run()
    if (keep(result)) {
      db.exec('COMMIT')
      committed = true
    }
    return result
  } finally {
    if (!committed) rollBack(db)
  }
}

// The instance's schema changes after the baseline (`../schema.ts`), in order. The migration
// at position i takes a database from version BASELINE_VERSION + i to the next. Forward-only
// (CLAUDE.md rule 6): a change is a new function at the end of the list, never an edit to one
// already in it. The version is SQLite's `user_version`.

import type { DatabaseSync } from 'node:sqlite'
import { BASELINE_SCHEMA, BASELINE_VERSION } from '../schema.js'
import { inTransaction } from '../transaction.js'

export const MIGRATIONS: ReadonlyArray<(db: DatabaseSync) => void> = []

/** The version a database has once every migration has run. */
export const DATABASE_VERSION = BASELINE_VERSION + MIGRATIONS.length

const versionOf = (db: DatabaseSync): number => Number(db.prepare('PRAGMA user_version').get()?.['user_version'])

/** Makes one change and records the version it reaches, both or neither. */
function reach(db: DatabaseSync, version: number, change: (db: DatabaseSync) => void): void {
  inTransaction(
    db,
    () => {
      change(db)
      db.exec(`PRAGMA user_version = ${version}`)
    },
    () => true,
  )
}

function createBaseline(db: DatabaseSync): void {
  // A file at version 0 that holds a table is some other program's.
  if (db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get() !== undefined) throw new Error("The file holds a database that is not an instance's.")
  reach(db, BASELINE_VERSION, () => {
    db.exec(BASELINE_SCHEMA)
  })
}

/** Gives an empty database the baseline and runs what a lower version still misses. Throws for a higher version. */
export function runMigrations(db: DatabaseSync): void {
  if (versionOf(db) === 0) createBaseline(db)
  const version = versionOf(db)
  if (version > DATABASE_VERSION) {
    throw new Error(`The database is at version ${version}, written by a newer instance. This one reads up to ${DATABASE_VERSION}.`)
  }
  for (const [i, migrate] of MIGRATIONS.slice(version - BASELINE_VERSION).entries()) reach(db, version + i + 1, migrate)
}

// Database open + migrate + seed.
//
// Each workspace keeps its index in a folder of its own
// (`../workspace-index.ts`); every function here takes that folder.

import Database from 'better-sqlite3'
import type { Database as Db } from 'better-sqlite3'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { runMigrations } from './migrations/index.js'
import { seedIfNeeded } from './seed.js'

export const DB_FILENAME = 'index.db'

/**
 * The pages of the WAL from which a commit checkpoints it: SQLite's own
 * default, named so the write line can put it back after a large write,
 * whose commit leaves the checkpoint to a task of its own (EA15b part 4b,
 * E44, `services/write-line.ts`).
 */
export const WAL_AUTOCHECKPOINT = 1000

/** Every file SQLite creates for an index named `name`. */
export function indexFiles(name: string = DB_FILENAME): string[] {
  return [name, `${name}-wal`, `${name}-shm`]
}

/**
 * Delete the index in `dir`, so the next open builds it from the org file:
 * when it is corrupt, and for Rebuild Index.
 */
export function removeIndex(dir: string, name: string = DB_FILENAME): void {
  for (const file of indexFiles(name)) {
    const p = join(dir, file)
    if (!existsSync(p)) continue
    try {
      rmSync(p)
    } catch (err) {
      console.error(`[db] failed to remove ${p}:`, err)
    }
  }
}

/**
 * Open (creating if needed) the derived SQLite index, bring its schema up to
 * date, and seed the anchors. An index at a version this build can't upgrade
 * throws `IndexVersionMismatch`, and the open rebuilds it.
 *
 * WAL is enabled so the background org flusher can read on a second
 * connection without blocking writes from IPC handlers.
 */
export function openDatabase(dir: string, name: string = DB_FILENAME): Db {
  mkdirSync(dir, { recursive: true })
  return prepareDatabase(new Database(join(dir, name)))
}

/** The index held in memory, with no file to leave behind: for a tool that builds one and drops it. */
export function openMemoryDatabase(): Db {
  return prepareDatabase(new Database(':memory:'))
}

function prepareDatabase(db: Db): Db {
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  // A write that replaces a row (INSERT OR REPLACE) deletes the old one
  // first, and every trigger hears that delete: the kept counts (EA8) heard
  // only the insert, so a tag given again counted its row twice.
  db.pragma('recursive_triggers = ON')

  runMigrations(db)
  seedIfNeeded(db)

  return db
}

export { INDEX_VERSION, IndexVersionMismatch, runMigrations } from './migrations/index.js'
export { seedIfNeeded, LIBRARY_BLOCK_ID } from './seed.js'

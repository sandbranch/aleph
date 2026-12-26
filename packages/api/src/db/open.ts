// Opening the instance's database file: where it may sit, and how SQLite is set for it.

import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { runMigrations } from './migrations/index.js'

/** The nearest of `folder` and the folders above it that holds a `home.org`, or undefined when none does. */
function workspaceAround(folder: string): string | undefined {
  for (let at = folder; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, 'home.org'))) return at
    if (path.dirname(at) === at) return undefined
  }
}

/** Where `folder` really sits, or will once it is made: the links of the part that is there are followed. */
function realPlaceOf(folder: string): string {
  if (existsSync(folder)) return realpathSync(folder)
  const parent = path.dirname(folder)
  return parent === folder ? folder : path.join(realPlaceOf(parent), path.basename(folder))
}

/**
 * Opens the database at `file`, making it and its folder when they aren't there, and brings it up to date.
 * A folder that holds a `home.org` is a workspace, which a sync may copy with all it holds
 * while SQLite writes, so no database is opened in one, at any depth. A folder reached
 * through a link is judged where it really sits, and a refused one is not made.
 */
export function openDatabase(file: string): DatabaseSync {
  const folder = path.dirname(path.resolve(file))
  const workspace = workspaceAround(realPlaceOf(folder))
  if (workspace !== undefined) {
    throw new Error(`The database can't be in ${folder}, because ${workspace} holds a home.org and is therefore a workspace.`)
  }
  mkdirSync(folder, { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = FULL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  runMigrations(db)
  return db
}

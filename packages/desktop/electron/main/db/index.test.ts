// The index's schema: the baseline, made in an empty index, and no other
// version opened (docs/plans/no-legacy-paths.md).

import { describe, expect, it } from 'vitest'
import Sqlite from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { INDEX_VERSION, IndexVersionMismatch, openDatabase } from './index.js'
import { v51 } from './migrations/v51.js'
import { v68 } from './migrations/v68.js'

function withDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-index-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('the index schema', () => {
  it("is made whole in an empty index, at this build's version, with the anchors", () => {
    withDir((dir) => {
      const db = openDatabase(dir)
      expect(db.pragma('user_version', { simple: true })).toBe(INDEX_VERSION)
      expect(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'blocks'").pluck().get()).toBe(1)
      expect(db.prepare('SELECT COUNT(*) FROM blocks').pluck().get()).toBeGreaterThan(0)
      db.close()
      // Opened again, it is left as it is.
      const again = openDatabase(dir)
      expect(again.pragma('user_version', { simple: true })).toBe(INDEX_VERSION)
      again.close()
    })
  })

  it('refuses an index from before the baseline, or from a newer build', () => {
    withDir((dir) => {
      const old = new Sqlite(join(dir, 'index.db'))
      old.exec('CREATE TABLE schema_version (version INTEGER)')
      old.close()
      expect(() => openDatabase(dir)).toThrow(IndexVersionMismatch)
    })
    withDir((dir) => {
      const newer = new Sqlite(join(dir, 'index.db'))
      newer.pragma(`user_version = ${INDEX_VERSION + 1}`)
      newer.exec('CREATE TABLE t (x)')
      newer.close()
      expect(() => openDatabase(dir)).toThrow(IndexVersionMismatch)
    })
  })

  // SQLite checks the whole schema again at a DROP COLUMN or a RENAME COLUMN, and that check can't resolve an aliased
  // UPDATE in a trigger ("no such column: k.tag_id", backlog #2059). Any table's column change would then fail.
  it('lets a later migration drop and rename a column, whatever table it touches', () => {
    withDir((dir) => {
      const db = openDatabase(dir)
      db.exec('CREATE TABLE scratch_columns (kept TEXT, renamed TEXT, dropped TEXT)')
      expect(() => db.exec('ALTER TABLE scratch_columns DROP COLUMN dropped')).not.toThrow()
      expect(() => db.exec('ALTER TABLE scratch_columns RENAME COLUMN renamed TO named')).not.toThrow()
      db.close()
    })
  })
})

// A node holds one field row per definition (backlog #1374): v51 takes the index's uniqueness from a row's name to its
// definition. A node's rows of one definition under two names, which the old index let stand, become one.
describe('v51, a field row unique by its definition', () => {
  it('joins two rows of one definition on a node, values in order, and then holds rows by definition and loose ones by name', () => {
    withDir((dir) => {
      const db = openDatabase(dir)
      db.exec(`
        DROP INDEX uq_block_properties_block_field;
        DROP INDEX uq_block_properties_block_adhoc_key;
        CREATE UNIQUE INDEX uq_block_properties_block_key ON block_properties(block_id, key);
        INSERT INTO blocks (id, content, created_at, updated_at) VALUES ('node', 'A node', 0, 0), ('def', 'Venue', 0, 0), ('def2', 'Venue', 0, 0), ('v1', 'One', 0, 0), ('v2', 'Two', 0, 0);
        INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES ('def', 'free', 1, 0, 0);
        INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES
          ('a', 'node', 'Venue', '', 'adhoc', 'def', 0, 0), ('b', 'node', 'Old venue', '', 'adhoc', 'def', 0, 0);
        INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES
          ('x', 'a', 'One', 'v1', 0, 0, 0), ('y', 'b', 'Two', 'v2', 0, 0, 0);
      `)
      db.transaction(() => {
        v51(db)
      })()
      expect(db.prepare('SELECT id FROM block_properties').pluck().all()).toEqual(['a'])
      expect(db.prepare("SELECT id FROM block_property_values WHERE property_id = 'a' ORDER BY position").pluck().all()).toEqual(['x', 'y'])
      const insert = db.prepare(
        "INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES (?, 'node', ?, '', 'adhoc', ?, 0, 0)",
      )
      db.prepare("INSERT INTO property_definitions (id, type, multi, created_at, updated_at) VALUES ('def2', 'free', 1, 0, 0)").run()
      // A second definition of the name, as one in the Trash leaves it, and a loose field of it.
      insert.run('c', 'Venue', 'def2')
      insert.run('d', 'Venue', null)
      expect(() => insert.run('e', 'Other', 'def')).toThrow(/UNIQUE/u)
      expect(() => insert.run('f', 'Venue', null)).toThrow(/UNIQUE/u)
      db.close()
    })
  })
})

// A file held back on a computer that doesn't write the files keeps what its save rendered (backlog #2007): v68 gives
// the mark its render. A mark from before it knows none, and keeps waiting for the role.
describe('v68, a held-back file’s render kept with its mark', () => {
  it('keeps each mark, with no render known, and then stores a render beside one', () => {
    withDir((dir) => {
      const db = openDatabase(dir)
      db.exec(`
        DROP TABLE org_files_ahead;
        CREATE TABLE org_files_ahead (path TEXT PRIMARY KEY) WITHOUT ROWID;
        INSERT INTO org_files_ahead (path) VALUES ('home.org');
      `)
      db.transaction(() => {
        v68(db)
      })()
      expect(db.prepare('SELECT path, rendered, rendered_blob AS blob FROM org_files_ahead').all()).toEqual([{ path: 'home.org', rendered: 0, blob: null }])
      db.prepare("INSERT INTO org_files_ahead (path, rendered, rendered_blob) VALUES ('notes.org', 1, 'abc')").run()
      expect(db.prepare("SELECT rendered_blob FROM org_files_ahead WHERE path = 'notes.org'").pluck().get()).toBe('abc')
      db.close()
    })
  })
})

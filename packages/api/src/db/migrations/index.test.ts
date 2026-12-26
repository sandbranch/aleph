import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { BASELINE_VERSION } from '../schema.js'
import { DATABASE_VERSION, MIGRATIONS, runMigrations } from './index.js'

const versionOf = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()?.['user_version']
const schemaOf = (db: DatabaseSync) => db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all()
const tablesOf = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row['name'])

describe('the instance’s migrations', () => {
  it('give a new database the six tables, at the version of this build', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    expect(DATABASE_VERSION).toBe(BASELINE_VERSION + MIGRATIONS.length)
    expect(versionOf(db)).toBe(DATABASE_VERSION)
    expect(tablesOf(db)).toEqual(['authors', 'blocks', 'devices', 'handles', 'profiles', 'removals'])
  })

  it('change nothing when they run again', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.prepare("INSERT INTO authors (author, registered_at) VALUES ('ana', '2026-12-23T10:15:00Z')").run()
    const before = schemaOf(db)
    runMigrations(db)
    expect(schemaOf(db)).toEqual(before)
    expect(versionOf(db)).toBe(DATABASE_VERSION)
    expect(db.prepare('SELECT count(*) AS rows FROM authors').get()?.['rows']).toBe(1)
  })

  it('refuse a database written by a newer instance', () => {
    const db = new DatabaseSync(':memory:')
    runMigrations(db)
    db.exec(`PRAGMA user_version = ${DATABASE_VERSION + 1}`)
    expect(() => {
      runMigrations(db)
    }).toThrow('written by a newer instance')
  })

  it('leave a database that another program made as it is', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE notes (text TEXT)')
    expect(() => {
      runMigrations(db)
    }).toThrow("not an instance's")
    expect(tablesOf(db)).toEqual(['notes'])
  })
})

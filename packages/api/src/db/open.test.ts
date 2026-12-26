import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { openDatabase } from './open.js'

// A workspace and a data folder side by side, so that the second is beside the first and outside it.
const root = mkdtempSync(path.join(tmpdir(), 'aleph-instance-'))
const workspace = path.join(root, 'workspace')
const below = path.join(workspace, 'projects', 'server')
const data = path.join(root, 'data')
mkdirSync(below, { recursive: true })
mkdirSync(data)
writeFileSync(path.join(workspace, 'home.org'), '* Home\n')
symlinkSync(below, path.join(root, 'linked'))

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('openDatabase', () => {
  it('refuses a folder that holds a home.org, and makes no file in it', () => {
    const file = path.join(workspace, 'instance.sqlite')
    expect(() => openDatabase(file)).toThrow('is therefore a workspace')
    expect(existsSync(file)).toBe(false)
  })

  it('refuses a folder two levels down in a workspace, and names the workspace', () => {
    const file = path.join(below, 'instance.sqlite')
    expect(() => openDatabase(file)).toThrow(/workspace holds a home\.org and is therefore a workspace/)
    expect(existsSync(file)).toBe(false)
  })

  it('refuses a link to a folder in a workspace', () => {
    expect(() => openDatabase(path.join(root, 'linked', 'instance.sqlite'))).toThrow('is therefore a workspace')
    expect(existsSync(path.join(below, 'instance.sqlite'))).toBe(false)
  })

  it('makes the folder it is given, and none where it refuses one', () => {
    const made = path.join(root, 'new', 'data')
    openDatabase(path.join(made, 'instance.sqlite')).close()
    expect(existsSync(made)).toBe(true)
    for (const folder of [path.join(workspace, 'new'), path.join(root, 'linked', 'new')]) {
      expect(() => openDatabase(path.join(folder, 'instance.sqlite'))).toThrow('is therefore a workspace')
      expect(existsSync(folder)).toBe(false)
    }
  })

  it('opens a database in a folder beside a workspace, in write-ahead mode', () => {
    const db = openDatabase(path.join(data, 'instance.sqlite'))
    expect(db.prepare('PRAGMA journal_mode').get()?.['journal_mode']).toBe('wal')
    expect(db.prepare('PRAGMA synchronous').get()?.['synchronous']).toBe(2)
    expect(db.prepare('PRAGMA foreign_keys').get()?.['foreign_keys']).toBe(1)
    expect(db.prepare('PRAGMA busy_timeout').get()?.['timeout']).toBe(5000)
    db.close()
  })
})

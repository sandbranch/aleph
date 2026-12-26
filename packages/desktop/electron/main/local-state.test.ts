// What an old index hands a rebuild (`readLocalState`): the org files it recorded, so a rebuild reads Aleph's copy of
// one the folder lacks (backlog #2019, docs/plans/returning-files.md, decision 11), apart from the `.aleph/` copies'
// records it already carried. And what a rebuild names for the shared record (#2031): the blocks the old index held
// that the new one lacks (`droppedBy`), kept to Aleph's last write of the files when the rebuild can't vouch for the
// old index (`lastWriteIds`).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from './db/index.js'
import { markIndexDirty, recordFound } from './org-file-state.js'
import { recordFile } from './workspace-files.js'
import { droppedBy, lastWriteIds, readLocalState } from './local-state.js'

let root: string
let db: Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aleph-local-state-'))
  db = openDatabase(root)
})

afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})

/** A block `id` in `into`, placed under `parent` when given. */
function block(into: Database, id: string, parent: string | null = null): void {
  into.prepare('INSERT INTO blocks (id, content, created_at, updated_at) VALUES (?, ?, 0, 0)').run(id, id)
  into.prepare('INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, 0)').run(`p-${id}`, id, parent, 'a')
}

const drawer = (id: string) => `:PROPERTIES:\n:ID: ${id}\n:END:\n`
/** Copies that hold one file, `home.org`, with two headings. */
const copies = { readAll: () => new Map([['home.org', `* Call the plumber\n${drawer('id-plumber')}* Buy oat milk\n${drawer('id-milk')}`]]) }

describe('the local state an old index hands a rebuild', () => {
  it('names the org files the index recorded, apart from the records of the folder’s copies', () => {
    recordFound(
      db,
      new Map([
        ['home.org', { blob: 'a'.repeat(40), size: 10, mtimeMs: 1 }],
        ['library/2026-10.org', { blob: 'b'.repeat(40), size: 20, mtimeMs: 2 }],
      ]),
      [],
    )
    recordFile(db, 'trash.org', 'c'.repeat(64), 3)
    const local = readLocalState(db)
    expect([...(local?.orgFiles ?? [])].sort()).toEqual(['home.org', 'library/2026-10.org'])
    expect([...(local?.records.keys() ?? [])]).toEqual(['trash.org'])
  })

  it('names none from an index that keeps no record of the org files', () => {
    db.exec('DROP TABLE org_files')
    expect(readLocalState(db)?.orgFiles).toEqual([])
  })
})

describe('what a rebuild names for the shared record (#2031)', () => {
  it('readLocalState names the blocks the index holds and whether it held an edit the files lack', () => {
    block(db, 'id-home')
    block(db, 'id-note', 'id-home')
    db.prepare("INSERT INTO org_file_state (id, sha256, size, written_at, dirty, build) VALUES (1, '', 0, 0, 0, 'test')").run()
    const local = readLocalState(db)
    // A fresh index holds the anchors too (Root, Home and the rest).
    expect(local?.blocks).toEqual(expect.arrayContaining(['id-home', 'id-note']))
    expect(local?.blocks).toHaveLength(db.prepare('SELECT count(*) FROM blocks').pluck().get() as number)
    expect(local?.dirty).toBe(false)
    markIndexDirty(db)
    expect(readLocalState(db)?.dirty).toBe(true)
    db.exec('DROP TABLE org_file_state')
    expect(readLocalState(db)?.dirty).toBe(false)
  })

  it('droppedBy names what the new index lacks with the lists it stood in, and keeps to `written` when given', () => {
    for (const id of ['id-home', 'id-plumber', 'id-milk']) block(db, id, id === 'id-home' ? null : 'id-home')
    const was = readLocalState(db)
    if (was === null) throw new Error('the old index did not read')
    const fresh = openDatabase(join(root, 'fresh'))
    try {
      block(fresh, 'id-home')
      const dropped = droppedBy(fresh, was)
      expect([...dropped.blocks].sort()).toEqual(['id-milk', 'id-plumber'])
      expect(dropped.lists).toEqual(['id-home'])
      expect(droppedBy(fresh, was, new Set(['id-plumber']))).toEqual({ blocks: ['id-plumber'], lists: ['id-home'] })
      expect(droppedBy(fresh, { blocks: [], placements: was.placements })).toEqual({ blocks: [], lists: [] })
    } finally {
      fresh.close()
    }
  })

  it('lastWriteIds is null for a clean index whose recorded files all loaded, and when the caller gave the text', () => {
    const loaded = new Map([['home.org', '']])
    expect(lastWriteIds({ orgFiles: ['home.org'], dirty: false }, loaded, copies)).toBeNull()
    expect(lastWriteIds({ orgFiles: ['home.org', 'library/2026-10.org'], dirty: true }, null, copies)).toBeNull()
  })

  it('lastWriteIds reads the copies’ heading ids when the index held an edit the files lack, or a recorded file did not load', () => {
    // The joined text holds the anchors' headings too (Root, Home, the Library, the Calendar).
    const holdsBoth = (ids: ReadonlySet<string> | null) => ids !== null && ids.has('id-plumber') && ids.has('id-milk')
    expect(holdsBoth(lastWriteIds({ orgFiles: ['home.org'], dirty: true }, new Map([['home.org', '']]), copies))).toBe(true)
    expect(holdsBoth(lastWriteIds({ orgFiles: ['home.org', 'library/2026-10.org'], dirty: false }, new Map([['home.org', '']]), copies))).toBe(true)
  })
})

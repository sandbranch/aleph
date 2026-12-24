// The tag lineage cache across connections (backlog #1787): a read on one
// connection sees a commit another made to the same file. The snapshot worker
// reads on its own read-only connection, whose `total_changes()` never moves,
// so the cache key also holds `PRAGMA data_version`.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database, { type Database as Db } from 'better-sqlite3'
import { DB_FILENAME, openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { setTagExtends } from './tag-extends.js'
import { addTag } from './tag-edits.js'
import { lineageOf, liveTagIdOf, parentsOf } from './tag-lineage.js'

const ROOT = '00000000-0000-0000-0000-000000000001'
const HOME = '00000000-0000-0000-0000-000000000008'
const STAMP = '[2026-11-24 Tue 10:00]'
const head = (lvl: number, title: string, at: string) => `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n:END:\n`
const BARE = head(1, 'Root', ROOT) + head(2, 'Library', '00000000-0000-0000-0000-000000000002') + head(2, 'Home', HOME)

let dir: string
let writer: Db
let reader: Db | undefined
let ctx: Ctx

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-tag-lineage-connections-'))
  writer = openDatabase(dir)
  ctx = { db: writer, requestOrgSync: () => {} }
  loadWorkspace(writer, BARE)
})

afterEach(() => {
  reader?.close()
  writer.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('the tag lineage on a second connection to one file', () => {
  it('shows a read-only connection a tag’s Extends that the other connection changed after its first read', () => {
    const node = createBlock(ctx, 'Plot', null, HOME, 'zz1').block.id
    addTag(ctx, node, 'oak')
    addTag(ctx, node, 'tree')
    addTag(ctx, node, 'plant')
    const oak = liveTagIdOf(writer, 'oak')
    if (oak === null) throw new Error('no oak tag')
    reader = new Database(join(dir, DB_FILENAME), { readonly: true, fileMustExist: true })
    expect(lineageOf(reader, 'oak')).toEqual([{ tag: 'oak', depth: 0 }])
    expect(parentsOf(reader, oak)).toEqual([])

    setTagExtends(ctx, oak, ['tree'])
    expect(lineageOf(reader, 'oak')).toEqual([
      { tag: 'tree', depth: 1 },
      { tag: 'oak', depth: 0 },
    ])
    expect(parentsOf(reader, oak)).toEqual(['tree'])

    setTagExtends(ctx, oak, ['plant'])
    expect(parentsOf(reader, oak)).toEqual(['plant'])
  })
})

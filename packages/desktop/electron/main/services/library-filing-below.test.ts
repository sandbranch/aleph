// What a move refiles under the moved row (backlog #2001), at 25,000 rows.
// A row moved under a row in the Trash takes what stands under it out of
// the live outline, so a clone under it is down to its one place elsewhere,
// and the Library lets it go, as a load of the files does. The refile walks
// the rows under the moved row in one statement and asks the filing of the
// few whose filing a place's liveness can change: a clone, a node a field
// holds, a row standing in for a node. A row in one place keeps its filing,
// and its liveness is not asked, so the statements a move runs stay as many
// at 25,000 rows as at 100. Measured on 2026-12-24: 38 ms at 25,000 rows and
// 80 ms at 50,000, 95 statements at either size; `BELOW_ROWS` runs it larger.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { LIBRARY_BLOCK_ID } from '@aleph/shared'
import { drawer } from '../../../test-support/org-headings.js'
import { counted } from '../../../test-support/counted.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import type { Ctx } from './context.js'
import { createBlock } from './block-edits.js'
import { createPlacement, movePlacement } from './placement-edits.js'
import { positionAfterLast } from './positions.js'
import { trashBlock } from './trash.js'

const HOME = '00000000-0000-0000-0000-000000000008'
const MOVED = 'a2001000-0000-4000-b000-000000000001'
const rowId = (i: number) => `a2001000-0000-4000-a000-${String(i).padStart(12, '0')}`
const ROWS = Number(process.env['BELOW_ROWS'] ?? 25_000)
const CLONES = 3

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-filing-below-'))
  db = openDatabase(dir)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** A row under Home with `n` rows under it, ten to a parent row, so the walk goes deep as well as wide. */
function movedRowOf(n: number): string {
  const parts = [`* Root\n${drawer('00000000-0000-0000-0000-000000000001')}** Home\n${drawer(HOME)}`]
  parts.push(`*** A row that will move\n${drawer(MOVED)}`)
  for (let i = 1; i <= n; i++) {
    const stars = i % 10 === 1 ? '****' : '*****'
    parts.push(`${stars} Row ${String(i)} under the row that will move\n${drawer(rowId(i))}`)
  }
  return parts.join('')
}

/** The workspace at `n` rows, a few of them clones Home holds too, and a row in the Trash to move under. */
function setUp(n: number): { ctx: Ctx; deleted: string; clones: string[] } {
  loadWorkspace(db, movedRowOf(n))
  const ctx: Ctx = { db, requestOrgSync: () => {} }
  const clones = Array.from({ length: CLONES }, (_, i) => rowId(Math.floor(((i + 1) * n) / (CLONES + 1))))
  for (const id of clones) createPlacement(ctx, id, HOME, positionAfterLast(db, HOME))
  const deleted = createBlock(ctx, 'A row to delete', null, HOME, positionAfterLast(db, HOME)).block.id
  trashBlock(ctx, deleted)
  return { ctx, deleted, clones }
}

const filed = (id: string): boolean => db.prepare('SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(id, LIBRARY_BLOCK_ID) !== undefined
const placementOf = (id: string, parent: string): string =>
  db.prepare('SELECT id FROM placements WHERE block_id = ? AND parent_id = ?').pluck().get(id, parent) as string

/** The move under the row in the Trash: its statements, the rows they read, and its time. */
function moveUnderDeleted(n: number): { runs: number; rows: number; ms: number; clones: string[] } {
  const { deleted, clones, ctx } = setUp(n)
  expect(clones.every(filed)).toBe(true)
  const t0 = performance.now()
  const { runs, rows } = counted(db, () => movePlacement(ctx, placementOf(MOVED, HOME), deleted, positionAfterLast(db, deleted)))
  const ms = performance.now() - t0
  expect(clones.some(filed)).toBe(false)
  return { runs, rows, ms, clones }
}

describe('a row moved under a row in the Trash, with rows under it', () => {
  it('lets its clones go from the Library, as a load does', () => {
    expect(moveUnderDeleted(100).clones).toHaveLength(CLONES)
  })

  it(`refiles at ${ROWS.toLocaleString('en')} rows with the statements it runs at 100, inside a gesture's 250 ms`, () => {
    const small = moveUnderDeleted(100)
    db.close()
    rmSync(dir, { recursive: true, force: true })
    dir = mkdtempSync(join(tmpdir(), 'aleph-filing-below-'))
    db = openDatabase(dir)
    const large = moveUnderDeleted(ROWS)
    expect(large.runs).toBe(small.runs)
    expect(large.rows).toBe(small.rows)
    expect(large.ms).toBeLessThan(250)
  }, 120_000)
})

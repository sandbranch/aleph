// Which rows a returning file brings back, read from the index (#2019,
// docs/plans/returning-files.md, step 4): a Trash entry it tops comes back
// through Restore, a row deleted for good through the file's text, and a row
// live anywhere, trashed inside another's entry, or in Aleph's own copy of
// the file stays as the index has it.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dayBlockId } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import type { Ctx } from '../services/context.js'
import { trashBlock } from '../services/trash.js'
import { deleteForGood } from '../services/trash-view.js'
import { loadWorkspace } from './load.js'
import { liveIn, returningRows } from './returning.js'

const STAMP = '[2026-10-20 Tue 09:00]'
const id = (n: number): string => `bb000000-0000-4000-a000-${String(n).padStart(12, '0')}`
const PAGE = id(1)
const MILK = id(2)
const PLUMBER = id(3)
const NINE = id(4)
const QUOTE = id(5)
const BOOKS = id(6)
const GARDEN = id(7)

const heading = (level: number, key: string, title: string): string => `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${key}\n:CREATED: ${STAMP}\n:END:\n`

/** The workspace: a Library page of errands, the plumber's row with two rows under it, and a second page. */
const SOURCE =
  heading(1, '00000000-0000-0000-0000-000000000001', 'Root') +
  heading(2, '00000000-0000-0000-0000-000000000002', 'Library') +
  heading(3, PAGE, 'Errands') +
  heading(4, MILK, 'Buy oat milk') +
  heading(4, PLUMBER, 'Call the plumber') +
  heading(5, NINE, 'After nine') +
  heading(5, QUOTE, 'Ask for a quote') +
  heading(3, GARDEN, 'Garden') +
  heading(4, BOOKS, 'Return the library books')

/** The month's file as an older copy holds it: the books' row still under the errands, where it stood before it moved. */
const FILE =
  heading(1, PAGE, 'Errands') +
  heading(2, MILK, 'Buy oat milk') +
  heading(2, PLUMBER, 'Call the plumber') +
  heading(3, NINE, 'After nine') +
  heading(3, QUOTE, 'Ask for a quote') +
  heading(2, BOOKS, 'Return the library books')

function withCtx<T>(fn: (ctx: Ctx) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'aleph-returning-'))
  try {
    const db = openDatabase(dir)
    try {
      loadWorkspace(db, SOURCE)
      return fn({ db, requestOrgSync: () => {} })
    } finally {
      db.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const nothing = { restore: [], graft: new Set() }

describe('returningRows', () => {
  it('gives nothing for rows the index holds live', () => {
    withCtx((ctx) => {
      expect(returningRows(ctx.db, FILE, null)).toEqual(nothing)
      expect(liveIn(ctx.db)(MILK)).toBe(true)
    })
  })

  it('gives nothing for a row that moved to another page since', () => {
    withCtx((ctx) => {
      // The books' row lives under the garden now; the file has it under the errands.
      expect(returningRows(ctx.db, heading(1, PAGE, 'Errands') + heading(2, BOOKS, 'Return the library books'), null)).toEqual(nothing)
    })
  })

  it('names a row whose Trash entry it tops for Restore', () => {
    withCtx((ctx) => {
      trashBlock(ctx, PLUMBER)
      expect(returningRows(ctx.db, FILE, null)).toEqual({ restore: [PLUMBER], graft: new Set() })
      expect(liveIn(ctx.db)(PLUMBER)).toBe(false)
    })
  })

  it('gives nothing for a row trashed inside its parent’s entry', () => {
    withCtx((ctx) => {
      trashBlock(ctx, PLUMBER)
      const rows = returningRows(ctx.db, heading(1, PAGE, 'Errands') + heading(2, NINE, 'After nine'), null)
      expect(rows).toEqual(nothing)
      expect(liveIn(ctx.db)(NINE)).toBe(false)
    })
  })

  it('names a row deleted for good, and the rows under it, for the graft', () => {
    withCtx((ctx) => {
      trashBlock(ctx, PLUMBER)
      deleteForGood(ctx, [PLUMBER])
      expect(returningRows(ctx.db, FILE, null)).toEqual({ restore: [], graft: new Set([PLUMBER, NINE, QUOTE]) })
      expect(liveIn(ctx.db)(PLUMBER)).toBe(false)
    })
  })

  it('takes no row Aleph’s own copy of the file holds', () => {
    withCtx((ctx) => {
      trashBlock(ctx, PLUMBER)
      // Aleph wrote the file with the plumber's row in it: the row was trashed after that write, and the file brings nothing back.
      expect(returningRows(ctx.db, FILE, FILE)).toEqual(nothing)
    })
  })

  it('names a Calendar day written bare that the index no longer holds for the graft', () => {
    withCtx((ctx) => {
      const day = dayBlockId(2026, 10, 24)
      const calendar = `* 2026\n** 2026-10 October\n*** 2026-10-24 Saturday\n${heading(4, MILK, 'Buy oat milk')}`
      const rows = returningRows(ctx.db, calendar, null)
      expect(rows.restore).toEqual([])
      expect(rows.graft.has(day)).toBe(true)
      expect(rows.graft.has(MILK)).toBe(false)
    })
  })
})

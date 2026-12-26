// A long column is worked out in slices that end by 8 ms (backlog #1710,
// #1292): each stops before the row (a property's column) or the batch (the
// day's column) that would take it past `SLICE_MS - SLICE_RESERVE_MS`, where
// it once ran one batch over. The time here is the test's own, a set cost for each
// row worked out, so what is held is when a slice stops and not how fast the
// machine is; `formula-perf-lists.test.ts` reads the real times on the Mac.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { FORMULA_BUILT_IN_FIELDS, present } from '@aleph/shared'
import { INVOICE, INVOICES, LIST, TOTAL } from '../../../test-support/invoice-workspace.js'
import { openDatabase } from '../db/index.js'
import { loadWorkspace } from '../org-sync/load.js'
import { createBlock } from './block-edits.js'
import type { Ctx } from './context.js'
import { FormulaKeeper } from './formula-kept.js'
import { SLICE_MS, SLICE_RESERVE_MS, Slice, whileFits } from './formula-slices.js'
import { addTag } from './tag-edits.js'

let dir: string
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-formula-slices-'))
  db = openDatabase(dir)
  loadWorkspace(db, INVOICES)
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** What a batch of 64 rows takes, ms: 3 end at 6.6, a fourth at 8.8. */
const BATCH_MS = 2.2
const ROWS = 640

describe('a column longer than one slice', () => {
  // A property's column asks before each row, so its longest slice ends within a row of the reserve; the day's asks before each batch of 64.
  const END = SLICE_MS - SLICE_RESERVE_MS
  for (const [what, def, longestFrom, longestTo] of [
    ['a property set by a formula', TOTAL, END - BATCH_MS / 64, END],
    ['the day each node sits in', FORMULA_BUILT_IN_FIELDS.day, 3 * BATCH_MS - 1e-5, 3 * BATCH_MS + 1e-5],
  ] as const) {
    it(`stops each slice before the piece that would take it past ${String(END)} ms: ${what}`, async () => {
      const ctx: Ctx = { db, requestOrgSync: () => {} }
      for (let i = 0; i < ROWS; i++) addTag(ctx, createBlock(ctx, `Invoice ${String(i)}`, null, LIST, `x${String(i).padStart(4, '0')}`).block.id, 'invoice')
      const keeper = new FormulaKeeper({ limits: { thread: 100 } })
      keeper.open(ctx)
      await keeper.settled()
      const list = present(keeper.keptList(INVOICE))
      const ask = () => (def === TOTAL ? keeper.columnAcross(ctx, INVOICE, TOTAL) : keeper.builtIn(ctx, list, def))
      ask()
      await keeper.settled()
      const column = present(list.columns.get(def))
      column.allStale()

      // The clock stands but for the rows worked out.
      vi.spyOn(performance, 'now').mockImplementation(() => ((column.length - column.stale) / 64) * BATCH_MS)
      const slices: number[] = []
      const plain = globalThis.setImmediate
      vi.spyOn(globalThis, 'setImmediate').mockImplementation((slice: () => void) =>
        plain(() => {
          const from = performance.now()
          slice()
          slices.push(performance.now() - from)
        }),
      )
      ask()
      await keeper.settled()
      expect(column.stale).toBe(0)
      expect(slices.length).toBeGreaterThan(2)
      const longest = Math.max(...slices)
      expect(longest).toBeGreaterThan(longestFrom)
      expect(longest).toBeLessThanOrEqual(longestTo)
      expect(longest).toBeLessThanOrEqual(SLICE_MS)
    })
  }
})

describe('a slice', () => {
  /** How many batches of the lengths given a slice runs, the last length for every one after. */
  const batches = (...lengths: number[]) => {
    let now = 100
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const slice = new Slice()
    let ran = 0
    while (ran < 50 && slice.fits()) now += present(lengths[Math.min(ran++, lengths.length - 1)])
    return ran
  }

  it('runs one piece however long, and stops once its longest so far would not end by the reserve', () => {
    expect(batches(20)).toBe(1)
    expect(batches(4)).toBe(1)
    expect(batches(5)).toBe(1)
    // A slow piece among quick ones: a second as slow would end at 8.5.
    expect(batches(0.5, 4, 0.5)).toBe(2)
    expect(batches(1)).toBe(7)
  })

  it('is over once it has said no', () => {
    vi.spyOn(performance, 'now').mockReturnValue(100)
    const slice = new Slice()
    expect(slice.fits()).toBe(true)
    expect(slice.over).toBe(false)
    vi.spyOn(performance, 'now').mockReturnValue(105)
    expect(slice.fits()).toBe(false)
    expect(slice.over).toBe(true)
  })

  it('gives its pieces while the slice fits, and every one with no slice', () => {
    expect([...whileFits(3)]).toEqual([0, 1, 2])
    let asked = 0
    expect([...whileFits(5, () => ++asked <= 2)]).toEqual([0, 1])
    expect(asked).toBe(3)
  })
})

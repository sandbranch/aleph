// A list as the window holds it: its length and runs of rows (EA10,
// docs/plans/ea10-long-lists-by-window.md, §3).

import { describe, expect, it } from 'vitest'
import { present, type BlockWithPlacement, type ListWindow } from '@aleph/shared'
import { firstRunOf, fitEdit, heldOf, heldWhole, indexOf, isWhole, keepWithin, letGoAfter, letGoAt, missing, readsFor, readsOf, rowAt, runAt, withWindows, type HeldList, type LetGo } from './held-list.js'

function row(n: number): BlockWithPlacement {
  return {
    block: { id: `b${n}`, content: `row ${n}`, type: null, kind: null, createdAt: 1, updatedAt: 1 },
    placement: { id: `p${n}`, blockId: `b${n}`, parentId: 'list', position: `a${String(n).padStart(4, '0')}`, createdAt: 1 },
    placementCount: 1,
    referenceCount: 1,
  }
}

/** Rows `from` to `to`, inclusive. */
const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i))
const win = (start: number, count: number, length: number): ListWindow => ({ start, rows: rows(start, start + count - 1), length })

/** A list of 1,000 rows holding 100 to 199 and 500 to 549. */
const twoRuns = (): HeldList => withWindows(heldOf(win(100, 100, 1_000)), [win(500, 50, 1_000)])

describe('a list held as runs', () => {
  it('counts the rows that open a list held as its first rows and a run further on', () => {
    const opened = withWindows(heldOf(win(0, 100, 1_000)), [win(900, 100, 1_000)])
    expect(firstRunOf(opened)).toBe(100)
    // With rows drawn ahead of them, the run ends that much further down.
    expect(firstRunOf(opened, 2)).toBe(102)
    expect(firstRunOf(heldOf(win(0, 100, 1_000)))).toBeNull()
    expect(firstRunOf(twoRuns())).toBeNull()
    expect(firstRunOf(heldWhole(rows(0, 9)))).toBeNull()
  })

  it('answers rows by their index in the list, and indexes by placement', () => {
    const h = twoRuns()
    expect(h.runs).toEqual([[100, 100], [500, 50]])
    expect(rowAt(h, 150)?.block.id).toBe('b150')
    expect(rowAt(h, 520)?.block.id).toBe('b520')
    expect(rowAt(h, 300)).toBeUndefined()
    expect(indexOf(h, 'p549')).toBe(549)
    expect(indexOf(h, 'p300')).toBe(-1)
    expect(isWhole(h)).toBe(false)
    expect(isWhole(heldWhole(rows(0, 9)))).toBe(true)
  })

  it('gives a run with whether it reaches the list ends', () => {
    const h = withWindows(twoRuns(), [win(950, 50, 1_000)])
    expect(runAt(h, 120)).toMatchObject({ start: 100, reachesStart: false, reachesEnd: false })
    expect(runAt(h, 990)).toMatchObject({ start: 950, reachesEnd: true })
    expect(present(runAt(h, 990)).rows).toHaveLength(50)
  })

  it('joins windows that meet into one run, and takes a window over what it held', () => {
    const h = withWindows(twoRuns(), [win(200, 300, 1_000)])
    expect(h.runs).toEqual([[100, 450]])
    expect(h.rows.map((r) => r.block.id).slice(0, 2)).toEqual(['b100', 'b101'])
  })

  it('holds only the new windows when the list changed length', () => {
    const h = withWindows(twoRuns(), [win(0, 10, 1_001)])
    expect(h.runs).toEqual([[0, 10]])
    expect(h.length).toBe(1_001)
  })

  it('lets go of rows outside the ranges kept', () => {
    const h = keepWithin(twoRuns(), [[150, 160], [540, 2_000]])
    expect(h.runs).toEqual([[150, 11], [540, 10]])
  })

  it('names the ranges no window holds, and reads them past a run where one meets them', () => {
    const h = twoRuns()
    expect(missing(h, 90, 210)).toEqual([[90, 99], [200, 210]])
    expect(missing(h, 0, 2_000)).toEqual([[0, 99], [200, 499], [550, 999]])
    expect(readsFor(h, 90, 210)).toEqual([
      { at: { before: 'p100', index: 100 }, count: 10 },
      { at: { after: 'p199', index: 199 }, count: 11 },
    ])
    expect(readsFor(h, 700, 720)).toEqual([{ at: { index: 700 }, count: 21 }])
  })

  it('reads each run again from its first row, as long as it is, and a run from 0 from the start', () => {
    const h = withWindows(twoRuns(), [win(0, 20, 1_000)])
    expect(readsOf(h, 500)).toEqual([
      { at: { index: 0 }, count: 20 },
      { at: { from: 'p100', index: 100 }, count: 100 },
      { at: { from: 'p500', index: 500 }, count: 50 },
    ])
    expect(readsOf({ rows: [], runs: [], length: 0 }, 500)).toEqual([{ at: { index: 0 }, count: 500 }])
  })

  it('reads a list held whole from its start, at least its first read, so it stays whole as it grows', () => {
    expect(readsOf(heldWhole(rows(0, 9)), 500)).toEqual([{ at: { index: 0 }, count: 500 }])
    expect(readsOf(heldWhole(rows(0, 599)), 500)).toEqual([{ at: { index: 0 }, count: 600 }])
  })
})

describe('an edit made at the key, on a list held in part', () => {
  it('takes a row between two rows of a run, and moves the runs after it', () => {
    const h = twoRuns()
    const made = { ...row(9_999), placement: { ...row(9_999).placement, id: 'new' } }
    const after = [...h.rows.slice(0, 50), made, ...h.rows.slice(50)]
    const fit = present(fitEdit(h, after))
    expect(fit.runs).toEqual([[100, 101], [501, 50]])
    expect(fit.length).toBe(1_001)
    expect(rowAt(fit, 150)?.placement.id).toBe('new')
  })

  it('lets a row go, the runs after it one earlier', () => {
    const h = twoRuns()
    const after = h.rows.filter((r) => r.placement.id !== 'p120')
    expect(present(fitEdit(h, after)).runs).toEqual([[100, 99], [499, 50]])
  })

  it('refuses a row brought past a run that doesn’t end the list, or before one that doesn’t start it', () => {
    const h = twoRuns()
    const made = { ...row(9_999), placement: { ...row(9_999).placement, id: 'new' } }
    expect(fitEdit(h, [...h.rows.slice(0, 100), made, ...h.rows.slice(100)])).toBeNull()
    expect(fitEdit(h, [made, ...h.rows])).toBeNull()
    expect(fitEdit(h, [...h.rows, made])).toBeNull()
  })

  it('takes a row at the end of a run that ends the list, and at the start of one that starts it', () => {
    const h = withWindows(heldOf(win(0, 10, 100)), [win(90, 10, 100)])
    const made = { ...row(9_999), placement: { ...row(9_999).placement, id: 'new' } }
    expect(present(fitEdit(h, [...h.rows, made])).runs).toEqual([[0, 10], [90, 11]])
    expect(present(fitEdit(h, [made, ...h.rows])).runs).toEqual([[0, 11], [91, 10]])
  })

  it('refuses a held row moved back across a gap', () => {
    const h = twoRuns()
    const moved = present(h.rows[120])
    const after = [...h.rows.slice(0, 10), moved, ...h.rows.slice(10, 120), ...h.rows.slice(121)]
    expect(fitEdit(h, after)).toBeNull()
  })

  it('takes a whole list as it is', () => {
    const h = heldWhole(rows(0, 4))
    expect(fitEdit(h, rows(1, 4))).toEqual(heldWhole(rows(1, 4)))
  })
})

// A row window keeps a measured height by its row's placement: a row let go
// above the view, named by its index again, took the estimate back, and the
// view moved by the difference (backlog #2021).
describe('the rows a list let go', () => {
  const first = () => heldOf(win(0, 300, 1_000))
  /** The placement at each of `indexes`, as the window keys them. */
  const at = (letGo: readonly LetGo[], ...indexes: number[]) => indexes.map((i) => letGoAt(letGo, i))

  it('keep their placements at their indexes, as the view moves on and back', () => {
    const on = keepWithin(first(), [[100, 299]])
    const gone = letGoAfter(first(), [], on)
    expect(gone).toEqual([{ start: 0, ids: rows(0, 99).map((r) => r.placement.id) }])
    const further = keepWithin(on, [[150, 299]])
    const more = letGoAfter(on, gone, further)
    expect(more).toHaveLength(1)
    expect(at(more, 0, 99, 100, 149, 150, 300)).toEqual(['p0', 'p99', 'p100', 'p149', undefined, undefined])
    // Read again, a row is held and in no gap.
    const back = withWindows(further, [win(100, 50, 1_000)])
    expect(at(letGoAfter(further, more, back), 99, 100, 149)).toEqual(['p99', undefined, undefined])
  })

  it('follow the held row beside them when a row is made or taken away between', () => {
    const middle = keepWithin(first(), [[100, 199]])
    const gone = letGoAfter(first(), [], middle)
    const made = present(fitEdit(middle, [...rows(100, 150), row(5_000), ...rows(151, 199)]))
    const after = letGoAfter(middle, gone, made)
    expect(at(after, 0, 99, 200, 201, 300)).toEqual(['p0', 'p99', undefined, 'p200', 'p299'])
    const taken = present(fitEdit(made, [...rows(100, 150), ...rows(151, 199)]))
    expect(at(letGoAfter(made, after, taken), 99, 200, 299)).toEqual(['p99', 'p200', 'p299'])
  })

  it('leave out a row held again elsewhere, and everything once the list is another or whole', () => {
    const middle = keepWithin(first(), [[100, 199]])
    const gone = letGoAfter(first(), [], middle)
    const moved = present(fitEdit(middle, [...rows(100, 150), row(40), ...rows(151, 199)]))
    expect(at(letGoAfter(middle, gone, moved), 39, 40, 41)).toEqual(['p39', undefined, 'p41'])
    expect(letGoAfter(middle, gone, { ...heldOf(win(700, 50, 1_000)) })).toEqual([])
    expect(letGoAfter(middle, gone, heldWhole(rows(0, 9)))).toEqual([])
    expect(letGoAfter(middle, gone, middle)).toBe(gone)
  })
})

// A parent's rows planned from the last text (#1977, docs/plans/save-long-lists.md):
// each case drops what a save would drop, plans, and writes the plan out, a
// run as its text and a row to write as a marker.

import { present } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { HeadingCut } from './cut.js'
import { planRows, type NamedRow, type RowPlan } from './held-rows.js'
import { HOME_BLOCK_ID } from './types.js'

const id = (n: number) => `c1977000-0000-4000-b000-${String(n).padStart(12, '0')}`
const PAGE = id(100)
const R1 = id(1)
const R2 = id(2)
const R3 = id(3)
const R4 = id(4)
const R5 = id(5)
const R = [R1, R2, R3, R4, R5]
const R3A = id(31)
const N1 = id(201)
const N2 = id(202)

const drawer = (block: string) => `:PROPERTIES:\n:ID: ${block}\n:END:\n`
const full = (level: number, title: string, block: string) => `${'*'.repeat(level)} ${title}\n${drawer(block)}`

/** Each row's subtree as the text holds it: Row 3 with a row under it. */
const ROW_TEXT = new Map<string, string>(R.map((row, k) => [present(row), full(2, `Row ${k + 1}`, present(row)) + (row === R3 ? full(3, 'Row 3a', R3A) : '')]))
const TEXT = `${drawer(HOME_BLOCK_ID)}#+title: Home\n${full(1, 'Page', PAGE)}${R.map((row) => ROW_TEXT.get(present(row))).join('')}${full(1, 'After', id(300))}`

/** The cut of the text with `drop`'s headings dropped, as a save drops what its writes reached, and the page itself. */
function cutWith(drop: readonly string[]): HeadingCut {
  const cut = new HeadingCut(TEXT, HOME_BLOCK_ID)
  for (const block of [...drop, PAGE]) cut.drop(block)
  return cut
}

/** The plan written out: a run as its text at the rows' level, a row to write as a marker. */
function written(plan: RowPlan): string {
  return plan.rows.map((row) => (typeof row === 'string' ? `<${row}>\n` : row.text(2))).join('')
}

/** The expected text: a row of the text as its subtree, any other id as a marker. */
function expected(...rows: Array<string | [string]>): string {
  return rows.map((row) => (typeof row === 'string' ? present(ROW_TEXT.get(row)) : `<${row[0]}>\n`)).join('')
}

function plan(changed: readonly string[], named: readonly NamedRow[], drop: readonly string[] = changed, minLevel = 0): RowPlan | null {
  return planRows(cutWith(drop), PAGE, new Set(changed), minLevel, () => named)
}

describe('planRows', () => {
  it('takes the whole list as one run when nothing is named', () => {
    const p = present(plan([], []))
    expect(p.rows).toHaveLength(1)
    expect(p.list).toEqual(R)
    expect(p.open).toEqual([])
    expect(written(p)).toBe(expected(...R))
  })

  it('writes a named row that keeps its place between two runs', () => {
    const p = present(plan([R3], [{ id: R3, before: R2 }]))
    expect(p.list).toEqual(R)
    expect(p.open).toEqual([R3])
    expect(written(p)).toBe(expected(R1, R2, [R3], R4, R5))
  })

  const placed: Array<[string, string | null, Array<string | [string]>]> = [
    ['first', null, [[N1], R1, R2, R3, R4, R5]],
    ['in the middle', R2, [R1, R2, [N1], R3, R4, R5]],
    ['last', R5, [R1, R2, R3, R4, R5, [N1]]],
  ]
  it.each(placed)('places a new row %s', (_where, before, rows) => {
    const p = present(plan([N1], [{ id: N1, before }]))
    expect(p.list).toEqual(rows.map((row) => (typeof row === 'string' ? row : row[0])))
    expect(p.open).toEqual([N1])
    expect(written(p)).toBe(expected(...rows))
  })

  it('places two new rows one after the other', () => {
    const p = present(
      plan(
        [N1, N2],
        [
          { id: N1, before: R2 },
          { id: N2, before: N1 },
        ],
      ),
    )
    expect(p.list).toEqual([R1, R2, N1, N2, R3, R4, R5])
    expect(written(p)).toBe(expected(R1, R2, [N1], [N2], R3, R4, R5))
  })

  it('moves a row within the list', () => {
    const p = present(plan([R4], [{ id: R4, before: R1 }]))
    expect(p.list).toEqual([R1, R4, R2, R3, R5])
    expect(written(p)).toBe(expected(R1, [R4], R2, R3, R5))
  })

  it('leaves a removed row out, in two runs', () => {
    const p = present(plan([R3], []))
    expect(p.rows).toHaveLength(2)
    expect(p.list).toEqual([R1, R2, R4, R5])
    expect(written(p)).toBe(expected(R1, R2, R4, R5))
  })

  it('writes a row dropped but not named, between two runs', () => {
    const p = present(plan([R3A], [], [R3A]))
    expect(p.list).toEqual(R)
    expect(p.open).toEqual([R3])
    expect(written(p)).toBe(expected(R1, R2, [R3], R4, R5))
  })

  it('answers null when a row’s `before` is outside the parent', () => {
    expect(plan([N1], [{ id: N1, before: R3A }])).toBeNull()
  })

  it('answers null when a row’s `before` is behind the cursor', () => {
    expect(
      plan(
        [N1, N2],
        [
          { id: N1, before: R4 },
          { id: N2, before: R2 },
        ],
      ),
    ).toBeNull()
  })

  it('answers null above `minLevel`, asking no named row', () => {
    const p = planRows(cutWith([]), PAGE, new Set(), 2, () => {
      throw new Error('asked')
    })
    expect(p).toBeNull()
  })
})

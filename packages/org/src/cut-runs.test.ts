// A save by runs (#1977, docs/plans/save-long-lists.md): a parent's rows read
// from the cut of the last text, a run of them taken whole, and the cut of a
// text written from runs made with no scan, equal to a scan's.

import { present } from '@aleph/shared'
import { describe, expect, it } from 'vitest'
import { CutTrace, HeadingCut, scanHeadings } from './cut.js'
import { HOME_BLOCK_ID } from './types.js'

const id = (n: number) => `c1977000-0000-4000-a000-${String(n).padStart(12, '0')}`
const PAGE = id(1)
const R1 = id(2)
const R1A = id(3)
const R2 = id(4)
const R3 = id(5)
const R3A = id(6)
const R3B = id(7)
const HOLDER = id(8)
const VALUE = id(9)
const RX = id(10)
const LINKED = id(11)
const MADE = id(12)

const drawer = (block: string) => `:PROPERTIES:\n:ID: ${block}\n:END:\n`
const stars = (level: number) => `${'*'.repeat(level)} `
/** A heading written in full: its stars, its title and its drawer. */
const full = (level: number, title: string, block: string) => `${stars(level)}${title}\n${drawer(block)}`
/** A placement line. */
const link = (level: number, block: string, label: string) => `${stars(level)}[[id:${block}][${label}]]\n`
const TOP = `${drawer(HOME_BLOCK_ID)}#+title: Home\n`

/** The page's rows, `level` the page's own: Row 1 with a row under it, Row 2, Row 3 with two levels under it. */
function rows(level: number): string {
  return (
    full(level + 1, 'Row 1', R1) +
    full(level + 2, 'Row 1a', R1A) +
    full(level + 1, 'Row 2', R2) +
    'A note of Row 2.\n' +
    full(level + 1, 'Row 3', R3) +
    full(level + 2, 'Row 3a', R3A) +
    full(level + 3, 'Row 3b', R3B)
  )
}

/** Home with the page, a holder of a Properties outline, the page again as a placement line, and a block written only as one. */
const HOME = [
  TOP,
  full(1, 'Page', PAGE),
  rows(1),
  full(1, 'Holder', HOLDER),
  `** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n`,
  '*** role\n',
  link(4, VALUE, 'A value'),
  full(2, 'Row x', RX),
  full(1, 'Second place', id(13)),
  link(2, PAGE, 'Page'),
  link(1, LINKED, 'Linked'),
].join('')

/** The index of each block's first heading in `cut`. */
function at(cut: HeadingCut, block: string): number {
  for (let i = 0; i < cut.headings; i++) if (cut.idAt(i) === block) return i
  throw new Error(`no heading of ${block}`)
}

describe('HeadingCut.rowsUnder', () => {
  const cut = new HeadingCut(HOME, HOME_BLOCK_ID)

  it('gives a page’s rows, passing the rows under them', () => {
    const under = cut.rowsUnder(PAGE)
    expect(under).toEqual({ level: 1, rows: [at(cut, R1), at(cut, R2), at(cut, R3)], end: at(cut, HOLDER) })
  })

  it('gives the file node’s rows at level 0', () => {
    expect(cut.rowsUnder(HOME_BLOCK_ID)).toEqual({
      level: 0,
      rows: [at(cut, PAGE), at(cut, HOLDER), at(cut, id(13)), at(cut, LINKED)],
      end: cut.headings,
    })
  })

  it('passes a Properties outline that stands first', () => {
    expect(cut.rowsUnder(HOLDER)).toEqual({ level: 1, rows: [at(cut, RX)], end: at(cut, id(13)) })
  })

  it('takes the heading written in full when a placement line names the parent too', () => {
    expect(cut.rowsUnder(PAGE)?.level).toBe(1)
  })

  it('answers null for an unknown parent, and for one written only as a placement line', () => {
    expect(cut.rowsUnder(id(99))).toBeNull()
    expect(cut.rowsUnder(LINKED)).toBeNull()
  })
})

describe('HeadingCut.runOf', () => {
  const cut = new HeadingCut(HOME, HOME_BLOCK_ID)

  it.each([2, 3])('writes a run as its rows written one by one, at level %i', (level) => {
    const run = cut.runOf(at(cut, R1), at(cut, R3))
    const each = [R1, R2].map((row) => present(cut.get(row, PAGE, level))).join('')
    expect(run.text(level)).toBe(each)
  })

  it('ends a run that reaches the parent’s end where its subtree ends', () => {
    const under = present(cut.rowsUnder(PAGE))
    expect(cut.runOf(at(cut, R2), under.end).text(2)).toBe([R2, R3].map((row) => present(cut.get(row, PAGE, 2))).join(''))
  })
})

describe('CutTrace.run', () => {
  it.each([1, 2])('cuts a text written from runs as a scan does, the page at level %i', (level) => {
    const text = `${TOP}${level === 2 ? full(1, 'Wrapper', id(14)) : ''}${full(level, 'Page', PAGE)}${rows(level)}`
    const cut = new HeadingCut(text, HOME_BLOCK_ID)
    const under = present(cut.rowsUnder(PAGE))
    const [r1, r2, r3] = under.rows.map(Number)
    const first = cut.runOf(present(r1), present(r2))
    const second = cut.runOf(present(r2), under.end)
    // As the save writes it: the head rendered, Row 1 taken whole, a row made after it, and Rows 2 and 3 taken whole.
    expect(r3).toBeDefined()
    const trace = new CutTrace()
    const parts: string[] = [TOP]
    if (level === 2) {
      trace.heading(parts.length, id(14), 1, true)
      parts.push(stars(1), `Wrapper\n${drawer(id(14))}`)
    }
    trace.heading(parts.length, PAGE, level, true)
    parts.push(stars(level), `Page\n${drawer(PAGE)}`)
    trace.run(parts.length, first, level + 1)
    parts.push(first.text(level + 1))
    trace.heading(parts.length, MADE, level + 1, true)
    parts.push(stars(level + 1), `Made\n${drawer(MADE)}`)
    trace.run(parts.length, second, level + 1)
    parts.push(second.text(level + 1))
    trace.parts(parts)
    const written = parts.join('')
    const headings = trace.headings(written, cut)
    expect(headings).not.toBeNull()
    expect(headings).toEqual(scanHeadings(written))
  })

  it('cuts a run moved one level deeper as a scan does', () => {
    const cut = new HeadingCut(`${TOP}${full(1, 'Page', PAGE)}${rows(1)}`, HOME_BLOCK_ID)
    const under = present(cut.rowsUnder(PAGE))
    const run = cut.runOf(present(under.rows[0]), under.end)
    const trace = new CutTrace()
    const parts = [TOP, stars(1), `Wrapper\n${drawer(id(14))}`, stars(2), `Page\n${drawer(PAGE)}`, run.text(3)]
    trace.heading(1, id(14), 1, true)
    trace.heading(3, PAGE, 2, true)
    trace.run(5, run, 3)
    trace.parts(parts)
    const written = parts.join('')
    const headings = trace.headings(written, cut)
    expect(headings).not.toBeNull()
    expect(headings).toEqual(scanHeadings(written))
  })
})

describe('HeadingCut.rowOf', () => {
  it('finds a dropped row, and no row of another parent', () => {
    const cut = new HeadingCut(HOME, HOME_BLOCK_ID)
    cut.drop(R2)
    expect(cut.holds(R2, PAGE)).toBe(false)
    expect(cut.rowOf(R2, PAGE)).toBe(at(cut, R2))
    expect(cut.standing(at(cut, R2))).toBe(false)
    expect(cut.standing(at(cut, R1))).toBe(true)
    expect(cut.rowOf(R1A, PAGE)).toBe(-1)
  })
})

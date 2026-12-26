// Nesting is read from lists, so no depth of it runs the engine's stack out
// (#2023). Each text of `DEEP` made the readers before throw, so none had a
// reading to hold: these say what each reads as and why, by the reading a
// shallow text of the same shape has always had. The fixture holds every
// reader's whole answer for them.

import { describe, expect, it } from 'vitest'
import { DEEP } from './row-text-golden.js'
import { contentPieces, contentToPlainText, linkPieces, typedPieces } from './row-text.js'

describe('nesting of any depth reads (#2023)', () => {
  // A link whose label holds links is one link, its label their labels, at
  // two levels (`[[id:a][[[id:a][x]]]]` reads as `x`) and so at any.
  it('5,000 links, each in the label of the one before, are one link', () => {
    expect(linkPieces(DEEP.links)).toEqual([{ kind: 'link', id: 'a', label: 'x', em: [] }])
    expect(contentToPlainText(DEEP.links)).toBe('x')
    expect(typedPieces(DEEP.links)).toEqual([{ kind: 'link', id: 'a', label: 'x', em: [] }])
    expect(contentPieces(DEEP.links)).toEqual([{ kind: 'raw', text: DEEP.links, em: [] }])
  })

  // A formula in a label reads as its text, and a link in a formula by its
  // label (FX5 2.8), so only the braces of each level are left around the `x`.
  it('2,000 formulas in labels read as their text', () => {
    const label = `${'{='.repeat(2000)}x${'}'.repeat(2000)}`
    expect(linkPieces(DEEP.formulas)).toEqual([{ kind: 'link', id: 'a', label, em: [] }])
    expect(contentToPlainText(DEEP.formulas)).toBe(label)
  })

  // By Org's rule the first marker opens a span that only the last one can
  // close, since a marker may not be followed by its like there. What it holds
  // reads the same way, so each level takes a marker off each end and gives
  // the same style again, until two are left, which open nothing. A highlight
  // takes two off each end, and the last four `=` are verbatim holding `==`.
  // So a run of 10, or of 1,000, has always read as these do.
  const RUNS = [
    ['*', { kind: 'text', text: '**', em: ['bold'] }],
    ['/', { kind: 'text', text: '//', em: ['italic'] }],
    ['_', { kind: 'text', text: '__', em: ['underline'] }],
    ['+', { kind: 'text', text: '++', em: ['strike'] }],
    ['=', { kind: 'code', text: '==', mark: '=', em: ['highlight'] }],
  ] as const

  it.each(RUNS)('32 KiB of %s reads as a short run of it does', (mark, piece) => {
    const run = mark.repeat(32 * 1024)
    expect(DEEP.runs).toContain(run)
    expect(linkPieces(run)).toEqual([piece])
    expect(linkPieces(mark.repeat(12))).toEqual([piece])
    expect(contentToPlainText(run)).toBe(piece.text)
    // A text read as typed has no emphasis to read.
    expect(typedPieces(run)).toEqual([{ kind: 'text', text: run, em: [] }])
  })

  // A body's escapes are taken out on a copy of it, read as the text they
  // leave, so a link an escape hid is made. The copies together stay within
  // `COPY_LENGTHS` lengths of the text: past that a body is read where it
  // lies, its escapes still leave the text, and a link one hid is not made.
  it('copies formula bodies to take their escapes out, up to eight lengths of the text in all', () => {
    const hidden = '[\u200b[id:b][y]\u200b]'
    const nest = (levels: number) => '[[id:a][{=\u200b'.repeat(levels) + hidden + '}]]'.repeat(levels)
    const around = (levels: number, inside: string) => `${'{='.repeat(levels)}${inside}${'}'.repeat(levels)}`
    expect(contentToPlainText(nest(8))).toBe(around(8, 'y'))
    expect(contentToPlainText(nest(1000))).toBe(around(1000, '[[id:b][y]]'))
  })
})

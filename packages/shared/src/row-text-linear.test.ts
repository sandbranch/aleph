// A row's text is read in time in proportion to its length (#2022): each shape
// here once sent a reader over the rest of the text again from every place,
// so eight times the text took sixty-four times as long. Held by the ratio of
// the two times, which `timeRatio` keeps steady on a loaded machine.

import { describe, expect, it } from 'vitest'
import { linkSpans } from './link-spans.js'
import { contentToPlainText, linkPieces, typedPieces } from './row-text.js'
import { timeRatio } from './test-timing.js'

const SHORT = 32 * 1024
const LONG = 8 * SHORT
/** Time in proportion to the length gives 8, its square 64. */
const MOST = 20

const repeated = (unit: string) => (length: number) => unit.repeat(Math.ceil(length / unit.length))

/** A name for the shape, the text of it at a length, and the reader that was slow on it. */
const SHAPES: ReadonlyArray<readonly [string, (length: number) => string, (text: string) => unknown]> = [
  ['a highlight never closed', repeated(' ==a'), linkPieces],
  ['a bold never closed', repeated(' *a'), linkPieces],
  ['code never closed', repeated(' ~a'), linkPieces],
  ['verbatim never closed', repeated(' =a'), linkPieces],
  ['a formula never closed', repeated('{='), linkPieces],
  ['a formula holding a string never closed', repeated('{="'), linkPieces],
  ["an id link's label never closed", repeated('[[id:a]['), linkPieces],
  ["a file link's label never closed", repeated('[[file:a]['), linkPieces],
  ["a link's address never closed", repeated('[[id:'), linkPieces],
  ["a web link's label never closed", repeated('[[http://a]['), linkPieces],
  ["a web link's label holding a line break", (length) => `${repeated('[[http://a][')(length)}\n]]`, linkPieces],
  ['backslashes in a web address', (length) => `[[http://${'\\'.repeat(length)}a]`, linkPieces],
  ['punctuation after a bare address', (length) => `http://${'.'.repeat(length)}a`, linkSpans],
  ['links, then code never closed', repeated('[[id:a][b]] ~a '), linkPieces],
  ['links, then a bold never closed', repeated('[[id:a][b]] *a '), linkPieces],
  ['a formula in a label, holding addresses never closed', (length) => `[[id:a][{=${repeated('[[id:')(length)}}]]`, linkPieces],
  ['a text read as typed', repeated('[[id:a]['), typedPieces],
  ['the link spans of a label never closed', repeated('[[id:a]['), linkSpans],
  // Spans inside spans, each marker a span can nest with (#2023).
  ['a run of stars', repeated('*'), linkPieces],
  ['a run of slashes', repeated('/'), linkPieces],
  ['a run of underscores', repeated('_'), linkPieces],
  ['a run of pluses', repeated('+'), linkPieces],
  ['a run of equals signs, highlight in highlight', repeated('='), linkPieces],
  ['stars and slashes by turns', repeated('*/'), linkPieces],
]

describe("reading a row's text takes time in proportion to its length (#2022)", () => {
  it.each(SHAPES)('%s', (_name, make, read) => {
    expect(timeRatio(read, make(SHORT), make(LONG))).toBeLessThan(MOST)
  })
})

/** `levels` links, each in the label of the one before, every label with the same words of its own. */
const nested = (open: string, shut: string) => (levels: number) => open.repeat(levels) + 'x' + ` ${'word '.repeat(36)}${shut}`.repeat(levels)

const NESTINGS: ReadonlyArray<readonly [string, (levels: number) => string]> = [
  ['links in labels', nested('[[id:a][', ']]')],
  ['formulas in labels', nested('[[id:a][{=1+', '}]]')],
  ['formulas never closed in labels', nested('[[id:a][{=', ']]')],
  // Each body is copied to take its escapes out, and holds the levels below.
  ['formulas with escapes in labels', nested('[[id:a][{=\u200b', '}]]')],
]

// Ten times the levels and ten times the text: reading each label again from
// the start of it, as recursion on the label's own text did, takes a hundred
// times as long.
describe('reading nested markup takes time in proportion to its length (#2023)', () => {
  it.each(NESTINGS)('%s', (_name, make) => {
    for (const read of [linkPieces, contentToPlainText]) {
      expect(timeRatio(read, make(100), make(1000))).toBeLessThan(MOST)
    }
  })
})

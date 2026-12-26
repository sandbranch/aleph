// The code readers take time in proportion to the text (#2024):
// each shape here once sent one of them over the rest of the text again from
// every place, so eight times the text took sixty-four times as long. Held by
// the ratio of the two times, which `timeRatio` keeps steady on a loaded machine.

import { describe, expect, it } from 'vitest'
import { findCodeSpans, readInline } from './org-code.js'
import { timeRatio } from './test-timing.js'

const SHORT = 32 * 1024
const LONG = 8 * SHORT
/** Time in proportion to the length gives 8, its square 64. */
const MOST = 20

const repeated = (unit: string) => (length: number) => unit.repeat(Math.ceil(length / unit.length))

/** A name for the shape, the text of it at a length, and what was slow on it. */
const SHAPES: ReadonlyArray<readonly [string, (length: number) => string, (text: string) => unknown]> = [
  ['code never closed', repeated(' ~a'), readInline],
  ['verbatim never closed', repeated(' =a'), findCodeSpans],
  ['links, then code never closed', repeated('[[id:a][b]] ~a '), readInline],
]

describe('the code readers take time in proportion to the text (#2024)', () => {
  it.each(SHAPES)('%s', (_name, make, read) => {
    expect(timeRatio(read, make(SHORT), make(LONG))).toBeLessThan(MOST)
  })
})

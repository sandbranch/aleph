// The writer and the escapes take time in proportion to the text (#2024, #2029):
// each shape here once sent it over the rest of the text again from
// every place, so eight times the text took sixty-four times as long. Held by
// the ratio of the two times, which `timeRatio` keeps steady on a loaded machine.

import { describe, expect, it } from 'vitest'
import { escapeFormulaMarkup } from './formula/stored.js'
import { textToContent, writeInline } from './org-inline.js'
import { escapeOrgLabel } from './org-label.js'
import { escapeLinkTarget } from './org-web-link.js'
import { timeRatio } from './test-timing.js'

const SHORT = 32 * 1024
const LONG = 8 * SHORT
/** Time in proportion to the length gives 8, its square 64. */
const MOST = 20

const repeated = (unit: string) => (length: number) => unit.repeat(Math.ceil(length / unit.length))
const typed = (text: string) => textToContent(text, { decimalMark: '.', separator: ',' })

/** A name for the shape, the text of it at a length, and what was slow on it. */
const SHAPES: ReadonlyArray<readonly [string, (length: number) => string, (text: string) => unknown]> = [
  ['a formula never closed, typed', repeated('{='), typed],
  ['code spans, typed', repeated('`a` '), typed],
  ['emphasis spans, typed', repeated('*a* '), typed],
  ['code holding markers that would close it', repeated('a~ '), (text) => writeInline([{ kind: 'code', text, mark: '~' }])],
  ['code holding a run of its marker', (length) => `a${'~'.repeat(length)}[`, (text) => writeInline([{ kind: 'code', text, mark: '~' }])],
  ['bold code holding stars that would close it', repeated('a*-'), (text) => writeInline([{ kind: 'code', text, mark: '~', em: ['bold'] }])],
  ['a formula never closed, after a quote', repeated('{"='), typed],
  ['formulas in a row, typed', repeated('{=1} '), typed],
  ['formulas, then verbatim never closed', repeated('{=1} =a '), typed],
  ['code holding formulas, typed', repeated('{=1} `{=a}` '), typed],
  ['formulas held as text', repeated('{=a} '), (text) => writeInline([{ kind: 'text', text }])],
  ['backslashes in a web address', (length) => `${'\\'.repeat(length)}a`, escapeLinkTarget],
  ['a label of markers never closed', repeated('*a '), escapeOrgLabel],
  ['a label of spans', repeated('*a* '), escapeOrgLabel],
  ["a formula's text of markers never closed", repeated('*a '), escapeFormulaMarkup],
  ["a formula's text of spans", repeated('*a* '), escapeFormulaMarkup],
  ["a formula's text of links and spans", repeated('[[id:a][b]] *a* '), escapeFormulaMarkup],
]

describe('the writer and the escapes take time in proportion to the text (#2024, #2029)', () => {
  // "A formula never closed, typed" takes about 2 s of processor time for one read of the long text, and vitest's
  // limit counts the wall clock: at a load of 44 the case took 7.6 s (#2072). The others end within 4 s.
  it.each(SHAPES)('%s', { timeout: 20_000 }, (_name, make, read) => {
    expect(timeRatio(read, make(SHORT), make(LONG))).toBeLessThan(MOST)
  })
})

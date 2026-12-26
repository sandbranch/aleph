// A link's label, and a heading, are read in time in proportion to their
// length (#2024): each shape here once sent a reader over the rest of the text
// again from every place, so eight times the text took sixty-four times as
// long. The parser reads every heading of every file at a load. Held by the
// ratio of the two times, which `timeRatio` keeps steady on a loaded machine.

import { describe, expect, it } from 'vitest'
import { joinFolder, splitText } from './folder.js'
import { flattenOrgLabel } from './links.js'
import { parse } from './parse.js'
import { readSrcBegin } from './src-block.js'
import { parseTrashPlace } from './trash.js'
import { timeRatio } from '../../shared/src/test-timing.js'

const SHORT = 32 * 1024
const LONG = 8 * SHORT
/** Time in proportion to the length gives 8, its square 64. */
const MOST = 20

const repeated = (unit: string) => (length: number) => unit.repeat(Math.ceil(length / unit.length))
const spaces = (length: number) => `${' '.repeat(length)}x`

const ID = '0198c0de-7a1b-7000-8000-000000000001'
const file = (heading: string, after = '') => `* ${heading}\n:PROPERTIES:\n:ID: ${ID}\n:END:\n${after}`
const load = (text: string) => parse(text, 'UTC')
const split = (text: string) => splitText(text, 'UTC')
const join = (text: string) => joinFolder(new Map([['home.org', text]]))
const joinCalendar = (text: string) => joinFolder(new Map([['calendar.org', text]]))

/** A name for the shape, the text of it at a length, and the reader that was slow on it. */
const SHAPES: ReadonlyArray<readonly [string, (length: number) => string, (text: string) => unknown]> = [
  ['a formula never closed', repeated('{='), flattenOrgLabel],
  ['a formula holding a string never closed', repeated('{="'), flattenOrgLabel],
  ["an id link's label never closed", repeated('[[id:a]['), flattenOrgLabel],
  ["a file link's label never closed", repeated('[[file:a]['), flattenOrgLabel],
  ["a link's address never closed", repeated('[[id:'), flattenOrgLabel],
  ["a web link's label never closed", repeated('[[http://a]['), flattenOrgLabel],
  ["a web link's address never closed", repeated('[[http://a'), flattenOrgLabel],
  ["a web link's label of markers never closed", (length) => `[[http://a][${repeated('*a ')(length)}]]`, flattenOrgLabel],
  ["a formula's body of markers never closed", (length) => `{=${repeated('~a ')(length)}}`, flattenOrgLabel],
  ['links, then a formula never closed', repeated('[[id:a][b]] {= '), flattenOrgLabel],
  ['a heading of spaces, then a letter', (length) => file(spaces(length)), load],
  ['a note line of spaces, then a letter', (length) => file('a', `${spaces(length)}\n`), load],
  ['a heading of spaces before its tags', (length) => file(`a${spaces(length)}  :t:`), load],
  ["a drawer's creation time holding spaces", (length) => `* a\n:PROPERTIES:\n:CREATED: x${spaces(length)}\n:END:\n`, split],
  ["a file's creation time holding spaces", (length) => `:PROPERTIES:\n:CREATED: x${spaces(length)}\n:END:\n`, join],
  ["a file's first heading of spaces", (length) => file(spaces(length)), joinCalendar],
  ["a trash place's links never closed", repeated('[[id:'), parseTrashPlace],
  ['a source block line of spaces holding a line separator', (length) => `#+begin_src${spaces(length)}\u2028y`, readSrcBegin],
]

describe('reading a label or a heading takes time in proportion to its length (#2024)', () => {
  it.each(SHAPES)('%s', (_name, make, read) => {
    expect(timeRatio(read, make(SHORT), make(LONG))).toBeLessThan(MOST)
  })
})

// Ten times the levels is ten times the text: reading each label again from
// the start of it takes a hundred times as long.
describe('reading nested links takes time in proportion to its length (#2024)', () => {
  const words = 'word '.repeat(36)
  it.each([
    ['links in labels', '[[id:a][', ']]'],
    ['formulas in labels', '[[id:a][{=1+', '}]]'],
    ['links in formulas in labels', '[[id:a][{=', '}]]'],
  ])('%s', (_name, open, shut) => {
    const make = (levels: number) => `${open.repeat(levels)}x${` ${words}${shut}`.repeat(levels)}`
    expect(timeRatio(flattenOrgLabel, make(100), make(1000))).toBeLessThan(MOST)
  })
})

// Each of these made the reader before run the engine's stack out, so a file
// holding one failed to load. They read as a shallow one of the same shape
// does: a link by its label, and a formula by its braces around its text.
describe('nesting of any depth reads (#2024)', () => {
  const links = (levels: number) => `${'[[id:a]['.repeat(levels)}x${']]'.repeat(levels)}`
  const formulas = (levels: number) => `${'[[id:a][{='.repeat(levels)}x${'}]]'.repeat(levels)}`
  const around = (levels: number) => `${'{='.repeat(levels)}x${'}'.repeat(levels)}`

  it.each([3, 5000, 20_000])('%i links, each in the label of the one before', (levels) => {
    expect(flattenOrgLabel(links(levels))).toBe('x')
    expect(load(file(links(levels)))[0]?.content).toBe(links(levels))
  })

  it.each([3, 5000, 20_000])('%i formulas, each in a link in the one before', (levels) => {
    expect(flattenOrgLabel(formulas(levels))).toBe(around(levels))
    expect(load(file(formulas(levels)))[0]?.content).toBe(formulas(levels))
  })
})

import { describe, expect, it } from 'vitest'
import { NAME_RULES_UNICODE, profileNameProblems } from './published-format.js'
import { CONTROL, DEFAULT_IGNORABLE, FORMAT, LINE_SEPARATOR, PARAGRAPH_SEPARATOR, PRIVATE_USE, UNASSIGNED, WHITE_SPACE } from './unicode-17.js'

const LAST = 0x10ffff

/** The table's ranges as pairs of code points, read here apart from the code that reads them for the rules. */
const pairsOf = (ranges: string): Array<[number, number]> =>
  ranges
    .trim()
    .split(/\s+/)
    .map((range) => {
      const [first = '', last = first] = range.split('-')
      return [Number.parseInt(first, 16), Number.parseInt(last, 16)]
    })

/** A flag for each code point: 1 when `ranges` holds it. */
function setOf(ranges: string): Uint8Array {
  const set = new Uint8Array(LAST + 1)
  for (const [first, last] of pairsOf(ranges)) set.fill(1, first, last + 1)
  return set
}

const TABLE = [
  { name: 'CONTROL', ranges: CONTROL, engine: /\p{Cc}/u },
  { name: 'FORMAT', ranges: FORMAT, engine: /\p{Cf}/u },
  { name: 'LINE_SEPARATOR', ranges: LINE_SEPARATOR, engine: /\p{Zl}/u },
  { name: 'PARAGRAPH_SEPARATOR', ranges: PARAGRAPH_SEPARATOR, engine: /\p{Zp}/u },
  { name: 'PRIVATE_USE', ranges: PRIVATE_USE, engine: /\p{Co}/u },
  { name: 'UNASSIGNED', ranges: UNASSIGNED, engine: /\p{Cn}/u },
  { name: 'WHITE_SPACE', ranges: WHITE_SPACE, engine: /\p{White_Space}/u },
  { name: 'DEFAULT_IGNORABLE', ranges: DEFAULT_IGNORABLE, engine: /\p{Default_Ignorable_Code_Point}/u },
].map((property) => ({ ...property, set: setOf(property.ranges) }))

const inTable = (name: string, codePoint: number): boolean => TABLE.some((property) => property.name === name && property.set[codePoint] === 1)
const named = (codePoint: number): string => `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`

/**
 * Where the table and the engine running the test disagree. An engine that carries 17.0 must agree
 * on every code point. A later one has assigned characters since, so it must agree on each code
 * point the table assigns, which Unicode's stability policy keeps the same.
 */
function differences(): string[] {
  const out: string[] = []
  const exact = process.versions.unicode === NAME_RULES_UNICODE
  const unassigned = setOf(UNASSIGNED)
  for (let codePoint = 0; codePoint <= LAST; codePoint++) {
    if (!exact && unassigned[codePoint] === 1) continue
    const character = String.fromCodePoint(codePoint)
    for (const { name, set, engine } of TABLE) {
      if ((set[codePoint] === 1) !== engine.test(character)) out.push(`${name} ${named(codePoint)}`)
    }
  }
  return out
}

/** Each code point at either end of a range of the table, and the ones just outside it. */
function edges(): number[] {
  const near = TABLE.flatMap(({ ranges }) => pairsOf(ranges).flatMap(([first, last]) => [first - 1, first, last, last + 1]))
  return [...new Set(near)].filter((codePoint) => codePoint >= 0 && codePoint <= LAST)
}

const says = (name: string, words: string): boolean => profileNameProblems(name).some((problem) => problem.includes(words))

/** The rules that read the table, each as the name that asks it of one code point and what the table says the answer is. */
function wrongAnswers(codePoint: number): string[] {
  const c = String.fromCodePoint(codePoint)
  const joiner = codePoint === 0x200c || codePoint === 0x200d
  const selector = (codePoint >= 0xfe00 && codePoint <= 0xfe0f) || (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
  const notShown = ['CONTROL', 'FORMAT', 'LINE_SEPARATOR', 'PARAGRAPH_SEPARATOR'].some((name) => inTable(name, codePoint))
  const white = inTable('WHITE_SPACE', codePoint)
  const blank = !notShown && !selector && (inTable('DEFAULT_IGNORABLE', codePoint) || [0x2800, 0x16fe4, 0x1d159].includes(codePoint))
  const asked: Array<[rule: string, name: string, words: string, expected: boolean]> = [
    ['unassigned', `a${c}b`, 'leaves unassigned', inTable('UNASSIGNED', codePoint)],
    ['private use', `a${c}b`, 'private-use', inTable('PRIVATE_USE', codePoint)],
    ['hidden', `a${c}b`, 'control or format', notShown && !joiner],
    ['blank', `a${c}b`, 'shows as nothing', blank],
    ['edge', c, 'starts or ends with white space', white],
    ['twice', `a${c}${c}b`, 'two white-space characters', white],
    ['joiner', `a\u200d${c}b`, 'joiner or non-joiner', white || notShown],
    ['selector', `a${c}\ufe0fb`, 'shows as nothing', white || joiner || selector || blank || codePoint === 0xe007f],
  ]
  return asked.filter(([, name, words, expected]) => says(name, words) !== expected).map(([rule]) => `${rule} ${named(codePoint)}`)
}

describe('the table of Unicode 17.0', () => {
  it('holds what the engine’s own data says, for every code point it assigns', () => {
    expect(differences().slice(0, 20)).toEqual([])
  })

  it('is what the name’s rules read, to both ends of each of its ranges', () => {
    const points = edges()
    expect(points.length).toBeGreaterThan(1500)
    expect(points.flatMap(wrongAnswers).slice(0, 20)).toEqual([])
  })
})

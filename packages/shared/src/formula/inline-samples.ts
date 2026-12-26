// Headings for the tests of a formula in a sentence (FX5,
// docs/plans/fx5-formulas-in-a-sentence.md): the ones the plan measured in
// Emacs, and a seeded set of pieces mixing text, emphasis, code, links and
// formulas whose bodies are heavy with Org's markers. One set for the
// writer's tests here and for the crosscheck against uniorg in `@aleph/org`,
// so both hold the same headings.

import { ZWSP, type Emphasis, type InlinePiece } from '../org-code.js'
import { present } from '../present'

/**
 * Section 1's table: a heading as typed, and with the escapes that make
 * Emacs (31.1, Org 9.8.7) read each formula as text with its links
 * followable. A heading Emacs reads so already is its own second entry.
 */
export const INLINE_FORMULA_MEASURED: ReadonlyArray<readonly [typed: string, escaped: string]> = [
  ['we have {=[[id:a][Left]]} left', 'we have {=[[id:a][Left]]} left'],
  ['we have {=[[id:a][Left]]*2} left, a=.', `we have {=${ZWSP}[[id:a][Left]]*2} left, a=.`],
  ['{=2 *3* 4}', `{=2 *${ZWSP}3* 4}`],
  ['*bold {=[[id:a][L]]} end*', '*bold {=[[id:a][L]]} end*'],
  ['*bold {=2* 3} end*', `*bold {=2${ZWSP}* 3} end*`],
  ['say =b {=[[id:a][L]]} more', `say =${ZWSP}b {=[[id:a][L]]} more`],
  ['a ~x {=1~ +2} y', `a ~x {=1${ZWSP}~ +2} y`],
  ['{=TODAY()} and {=[[id:a][L]]<=[[id:b][M]]} x=.', `{=${ZWSP}TODAY()} and {=${ZWSP}[[id:a][L]]<=[[id:b][M]]} x=.`],
  ['x^{=1+2}', `x^${ZWSP}{=1+2}`],
  ['y_{=[[id:a][L]]}', `y_${ZWSP}{=[[id:a][L]]}`],
  ['{=[@[[id:p][Price]]]*[[id:l][List]][[[id:q][Qty]]]}', '{=[@[[id:p][Price]]]*[[id:l][List]][[[id:q][Qty]]]}'],
  ['macro {{{n(1)}}} and {=SUM([[id:a][L]];"}")} tail', 'macro {{{n(1)}}} and {=SUM([[id:a][L]];"}")} tail'],
  ['{=} bare', '{=} bare'],
  ['{={1;2}} nested', '{={1;2}} nested'],
  // Code to Emacs, and a formula between two marks to Aleph, as a link there is.
  ['~{=1+2}~', '~{=1+2}~'],
]

const LINK = '[[id:a][L]]'
const WORDS = ['a', 'b', ' ', ' ', '-', '(', ')', '.', ',']
const MARKS = [...WORDS, '*', '/', '_', '+', '~', '=', '^', '{', '}', '{=']
// A body scans whole: each string is closed and each brace has its pair.
const BODY = ['1', '2', ' ', ' ', '*', '/', '=', '~', '_', '+', '-', '<=', '>=', '(', ')', ';', '.', '^', 'SUM', 'x', LINK, '"a* b"', '"="', '{1;2}']
const STYLES: readonly Emphasis[] = ['bold', 'italic', 'underline', 'strike', 'highlight']

/** A seeded pick of a number below `n`, the same ones for a seed. */
export function seededBelow(seed: number): (n: number) => number {
  // mulberry32: every bit of it is spread, which a pick among four needs.
  let state = seed >>> 0
  return (n) => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), state | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
}

/** `count` headings as pieces, the same ones for a seed. */
export function inlineFormulaSamples(count: number, seed = 5): InlinePiece[][] {
  const rand = seededBelow(seed)
  const run = (from: readonly string[], most: number): string => {
    let out = ''
    for (let k = 1 + rand(most); k > 0; k--) out += present(from[rand(from.length)])
    return out
  }
  const piece = (): InlinePiece => {
    const em = STYLES.filter(() => rand(4) === 0)
    const kind = rand(8)
    // Text that holds markers goes unstyled: a style around its own marker
    // is the writer's matter, with or without a formula beside it.
    if (kind === 0) return { kind: 'text', text: run(WORDS, 5), em }
    if (kind < 3) return { kind: 'text', text: run(MARKS, 5), em: [] }
    // Code holds a character at least: spaces alone are written as spaces.
    if (kind === 3) return { kind: 'code', text: `c${run(MARKS, 4).replace(/[~={]/gu, 'c')}`, mark: '~', em }
    if (kind === 4) return { kind: 'raw', text: LINK, em }
    return { kind: 'formula', body: run(BODY, 6), em }
  }
  return Array.from({ length: count }, () => Array.from({ length: 1 + rand(5) }, piece))
}

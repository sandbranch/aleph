// Writes `fixtures/row-text-golden.json` (#2022): a corpus of row texts and
// segment lists, each with what the readers give for it. The corpus is the same
// for every run: hand-made shapes of every marker the readers know, then
// seeded random mixes. Writing it again after a reader changes takes the new
// reading as the truth, so run it only for a change of output that is meant:
//   pnpm row-text-golden

import { writeFileSync } from 'node:fs'
import { seededBelow } from '../src/formula/inline-samples.js'
import { present } from '../src/present.js'
import { DEEP, readingOf, styledReadingOf } from '../src/row-text-golden.js'

const ZWSP = '\u200b'

/** The markers a span opens with: emphasis's, code's and the backtick. */
const MARKS = ['*', '/', '_', '+', '==', '~', '=', '`']
/** Links, formulas and the pieces that look like them. */
const ATOMS = [
  '[[id:a][L]]',
  '[[id:b]]',
  '[[file:assets/p.png][p]]',
  '[[https://x.test][w]]',
  '[[https://x.test]]',
  '{=1+2}',
  '{=[[id:a][L]]*2}',
  '{="a}"}',
  'https://x.test/y',
]
/** The openers that never close, which the readers once scanned again from each. */
const UNCLOSED = [
  ' ==a',
  ' *a',
  ' ~a',
  ' =a',
  ' /a',
  '{=',
  '{="',
  '{={',
  '[[id:a][',
  '[[file:a][',
  '[[id:',
  '[[file:',
  '[[http://a][',
  '[[http://',
  '{=[[id:',
  '`a ',
]

const rand = seededBelow(2022)
const pick = (from: readonly string[]): string => present(from[rand(from.length)])

/** Each marker alone, at the start, at the end, unclosed, escaped and doubled. */
function alone(m: string): string[] {
  const z = ZWSP
  return [
    m,
    `${m}a`,
    `a${m}`,
    `${m}a${m}`,
    `a ${m}b${m} c`,
    `a${m}b${m}c`,
    `${m} a ${m}`,
    `${m}a ${m}`,
    `${m} a${m}`,
    `${m}${m}`,
    `${m}${m}a${m}${m}`,
    `${m}a${m}${m}b${m}`,
    `a ${m}b`,
    `b${m} a`,
    `${m}a${m}.`,
    `(${m}a${m})`,
    `${z}${m}a${m}`,
    `${m}${z}a${m}`,
    `${m}a${z}${m}`,
    `${m}a${m}${z}`,
    `a${z}${m}b${m}${z}c`,
    `${m}a\nb${m}`,
    `${m}a${m}\n${m}b`,
    `${m}a${m} ${m}b${m} ${m}c`,
  ]
}

/** `m` and `n` nested, crossed and side by side. */
function paired(m: string, n: string): string[] {
  return [`${m}${n}a${n}${m}`, `${m}a ${n}b${n} c${m}`, `${m}${n}a${m}${n}`, `${m}a${m} ${n}b${n}`, `${m} ${n}a${n}`, `${m}a ${n}b${m} c${n}`]
}

/** `m` around and beside an atom. */
function beside(m: string, atom: string): string[] {
  return [`${m}${atom}${m}`, `${m}a ${atom}${m}`, `${m}${atom} a${m}`, `${m}a${atom}`, `${atom}${m}a${m}`, `a ${m}b ${atom} c${m} d`, `${atom} ${m}${atom}`]
}

/** An opener that never closes: repeated, ended by part of a closer, beside an atom and before each other opener. */
function unclosed(u: string): string[] {
  const out: string[] = []
  for (const k of [1, 3, 24]) out.push(u.repeat(k), `${u.repeat(k)}]]`, `${u.repeat(k)}${u.trim()}]`, `x${u.repeat(k)}}`, `${u.repeat(k)}\n]]`)
  for (const atom of ATOMS) out.push(`${atom}${u}${u}`, `${u}${atom}${u}`)
  for (const v of UNCLOSED) out.push(`${u}${v}a]]`)
  return out
}

function texts(): string[] {
  const out: string[] = ['', ' ', ZWSP, 'a', 'plain words, no marks', '[[', ']]', '{=', '}', '"']
  for (const m of MARKS) out.push(...alone(m))
  for (const m of MARKS) for (const n of MARKS) out.push(...paired(m, n))
  for (const m of MARKS) for (const atom of ATOMS) out.push(...beside(m, atom))
  out.push(...UNCLOSED.flatMap(unclosed))
  // Links with labels that hold links, broken ones, and long runs in an address.
  out.push(
    '[[id:a][x [[id:b][y]] z]]',
    '[[id:a][[[file:p][y]]]]',
    '[[id:a][[[id:b][',
    '[[id:a][[[id:b][y]]',
    '[[id:a]]]',
    '[[id:a]x',
    '[[id:a][]]',
    '[[id:a][{=1+2}]]',
    '[[id:a][{=[[id:b][y]]}]]',
    '[[id:a][*b*]] *c*',
    '[[id:a][a\nb]]',
    '[[http://a][b\nc]]',
    '[[http://a][b]]\n[[http://c][d]]',
    '[[http://a\\]b][c]]',
    '[[http://a\\\\]',
    '[[http://\\\\\\\\a]]',
    '[[http://a\\[[http://b]]',
    '[[http://a[[http://b]]',
    'http://a.......',
    'http://a...b',
    'www.a)]}\'"!?;:,.',
    'www....',
    'xhttp://a',
    '(http://a)',
    `{=${ZWSP}http://a.....b}`,
    `{=${ZWSP}[[http://a][b]]}`,
    '{={1;2}}',
    '{=SUM([[id:a][L]];"}")} tail',
    '{="a""}b"}',
    '{="}',
    '{=""}',
    '{="""}',
    '{=""""}',
    '{=a{b}c}',
    '{={}',
    '{=}}',
  )
  const tokens = [
    ...MARKS,
    ...MARKS,
    ' ',
    ' ',
    ' ',
    ' ',
    'a',
    'a',
    'b',
    '.',
    ',',
    '!',
    '(',
    ')',
    '-',
    "'",
    '"',
    '"',
    '{',
    '}',
    '{=',
    '[',
    ']',
    '[[',
    ']]',
    '][',
    'id:',
    'file:',
    'http://',
    'www.',
    '\\',
    ZWSP,
    '\n',
    '[[id:a][',
    '[[id:',
    '[[file:a][',
    '[[https://x.test][',
    ...ATOMS,
  ]
  const seen = new Set(out)
  console.log(`${String(seen.size)} hand-made`)
  const want = seen.size + 500
  while (seen.size < want) {
    let t = ''
    for (let k = 1 + rand(14); k > 0; k--) t += pick(tokens)
    seen.add(t)
  }
  return [...seen]
}

/** Segment lists for `readStyled`: text heavy with markers, atoms between. */
function styled(): Array<Array<string | [string]>> {
  const atoms = ATOMS.slice(0, 8)
  const words = [...MARKS, ...MARKS, ' ', ' ', ' ', 'a', 'b', '.', ')', '(', '-', ZWSP]
  const lists: Array<Array<string | [string]>> = []
  for (const m of MARKS)
    for (const atom of atoms) lists.push([`${m}a `, [atom], ` b${m}`], [m, [atom], m], [`${m} `, [atom], `a${m} ${m}b`], [`a ${m}b`, [atom], `${m}c${m}`])
  const seen = new Set(lists.map((l) => JSON.stringify(l)))
  while (seen.size < 400) {
    const list: Array<string | [string]> = []
    for (let k = 1 + rand(7); k > 0; k--) {
      if (rand(3) === 0) list.push([pick(atoms)])
      else {
        let t = ''
        for (let j = 1 + rand(6); j > 0; j--) t += pick(words)
        list.push(t)
      }
    }
    seen.add(JSON.stringify(list))
  }
  return [...seen].map((l) => JSON.parse(l) as Array<string | [string]>)
}

const lines = <T>(cases: readonly T[], read: (c: T) => unknown): string => cases.map((c) => JSON.stringify([c, read(c)])).join(',\n')
// The deep ones go first, so adding one changes no line already held.
const all = [DEEP.links, DEEP.formulas, ...DEEP.runs, ...texts()]
const lists = styled()
writeFileSync(
  new URL('../fixtures/row-text-golden.json', import.meta.url),
  `{"texts": [\n${lines(all, readingOf)}\n],\n"styled": [\n${lines(lists, styledReadingOf)}\n]}\n`,
)
console.log(`${String(all.length)} texts, ${String(lists.length)} segment lists`)

// What every reader of a link's label gives, held as a fixture (#2024,
// `test-support/label-golden.json`, a line a text): `flattenOrgLabel`, the
// readers of a sole link and `parse` on headings. The fixture was written
// before the readers were made linear, so this holds that they give what they
// gave. The texts are invented, from a fixed seed. `LABEL_GOLDEN=write` writes
// the file afresh, which is for a deliberate change to what a reader gives.
// It is not in `fixtures/`, which git ignores here.

import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { flattenOrgLabel, labelAsText, parseOrgLink, parsePlacementLine, parseSolePlacementHeading } from './links.js'
import { parse } from './parse.js'

const Z = '\u200b'
const ID = '0198c0de-7a1b-7000-8000-000000000001'
const MARKS = ['~', '=', '*', '/', '+', '_', '`', '==']
const ATOMS = [
  '[[id:a][x]]',
  `[[id:${ID}][Ana]]`,
  '[[ref:a][x]]',
  '[[file:assets/a.png][pic]]',
  '[[http://a.test][web *bold*]]',
  '[[https://a.test]]',
  '[[id:a]]',
  '[[id:a][[[id:b][y]]]]',
  '[[id:a][[[file:p][y]] z]]',
  '{=1+2}',
  '{=SUM([[id:a][L]];"}")}',
  `{=${Z}[[http://a][b]]}`,
  `[[http://a][${Z}${Z}]x]${Z}]]`,
]
const OPENERS = ['[[id:', '[[id:a][', '[[ref:', '[[file:', '[[file:a][', '[[http', '[[http://', '[[http://a][', '{=', '{="', '[[', '][', ']]']

// A Lehmer generator: the seed gives the same texts on every run.
let state = 2024
const rand = (n: number): number => {
  state = (state * 48271) % 0x7fffffff
  return state % n
}
const pick = (list: readonly string[]): string => list[rand(list.length)] ?? ''

function handMade(): string[] {
  const out = [
    '',
    ' ',
    Z,
    'a',
    'plain words, no marks',
    '   leading and trailing   ',
    '\ta\t',
    'a\nb',
    '\n\n  second line  \nthird',
    'x  :a:b:',
    '[[id:a][b]]  ',
    `\ufeffa [[id:a][\ufeffb]] \ufeffc`,
    '\ud800 [[id:a][\udc00]]',
  ]
  for (const m of MARKS) out.push(`${m}a${m}`, `a ${m}b${m} c`, `${m}a`, `${Z}${m}a${m}`, `${m}a\\${m}`)
  for (const m of MARKS) for (const a of ATOMS) out.push(`${m}${a}${m}`, `${m}a ${a} b${m}`, `${a}${m}x${m}`, `[[id:a][${m}${a}${m}]]`)
  for (const a of ATOMS) for (const b of ATOMS) out.push(`${a}${b}`)
  for (const o of OPENERS) {
    for (const k of [1, 2, 3, 12]) out.push(o.repeat(k), `${o.repeat(k)}x${']]'.repeat(k)}`, `${o.repeat(k)}x}`)
    for (const a of ATOMS) out.push(`${o}${a}`, `${o}${a}]]`, `${a}${o}`, `${o}a\n${a}`)
    for (const p of OPENERS) out.push(`${o}${p}a]]`, `${o}x${p}y]]]]`)
  }
  return out
}

function texts(): string[] {
  const tokens = [
    ...MARKS,
    ...OPENERS,
    ...OPENERS,
    ...ATOMS,
    ' ',
    ' ',
    ' ',
    'a',
    'a',
    'b',
    '.',
    '(',
    '"',
    '{',
    '}',
    '}',
    '[',
    ']',
    ']]',
    ']]',
    'id:',
    'http://',
    '\\',
    Z,
    Z + Z,
    '\t',
    '\n',
    ':',
    '  :t:',
    'TODO ',
  ]
  const seen = new Set(handMade())
  const want = seen.size + 2500
  while (seen.size < want) {
    let t = ''
    for (let k = 1 + rand(12); k > 0; k--) t += pick(tokens)
    seen.add(t)
  }
  return [...seen]
}

/** 0 for an answer that is the text itself, which keeps the fixture small. */
const unchanged = (answer: unknown, text: string): unknown => (answer === text ? 0 : answer)

/** What `parse` reads from headings holding the text: its words, level, task, tags and note. */
const headings = (text: string): unknown[] =>
  parse(`* ${text}\n** TODO ${text}  :tag:\n`, 'UTC').map((b) => [unchanged(b.content, text), b.level, b.task, b.tags, b.note])

/** Every reader's answer for one text. */
const readingOf = (text: string): unknown[] => [
  unchanged(flattenOrgLabel(text), text),
  unchanged(labelAsText(text), text),
  parseOrgLink(text),
  parseSolePlacementHeading(text),
  parsePlacementLine(text),
  headings(text),
]

describe("what a label's readers give (#2024)", () => {
  it('reads 4,000 texts and more as they were held', () => {
    const file = new URL('../test-support/label-golden.json', import.meta.url)
    const lines = texts().map((t) => JSON.stringify([t, readingOf(t)]))
    expect(lines.length).toBeGreaterThan(4000)
    if (process.env['LABEL_GOLDEN'] === 'write') writeFileSync(file, `[\n${lines.join(',\n')}\n]\n`)
    // One entry a line, between the brackets' lines.
    const held = readFileSync(file, 'utf8')
      .split('\n')
      .slice(1, -2)
      .map((line) => line.replace(/,$/u, ''))
    expect(held).toHaveLength(lines.length)
    expect(lines.filter((line, k) => line !== held[k])).toEqual([])
  })
})

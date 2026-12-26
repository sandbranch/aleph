// What the code readers and the writer give, held as a fixture (#2024,
// `fixtures/writer-golden.json`, a line a case): `readInline`,
// `findCodeSpans`, `textToContent` at both decimal marks, `writeInline` and
// `escapeLinkTarget`. The fixture was written before they were made linear, so
// this holds that they give what they gave. The texts are invented, from a
// fixed seed. `WRITER_GOLDEN=write` writes the file afresh, which is for a
// deliberate change to what one of them gives.

import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findCodeSpans, readInline, ZWSP, type Emphasis, type InlinePiece } from './org-code.js'
import { textToContent, writeInline } from './org-inline.js'
import { escapeLinkTarget } from './org-web-link.js'
import { contentPieces } from './row-text.js'

const MARKS = ['~', '=', '*', '/', '+', '_', '`', '==']
const ATOMS = [
  '[[id:a][x]]',
  '[[file:assets/a.png][pic]]',
  '[[http://a.test][web *bold*]]',
  '[[https://a.test]]',
  '[[id:a]]',
  '{=1+2}',
  '{=2 *3* 4}',
  '{=SUM([[id:a][L]];"}")}',
  '{=x_2^3}',
  '{=a =b ~c~}',
  'http://a.test',
  'www.a.test',
]
const OPENERS = ['[[id:', '[[id:a][', '[[file:', '[[http', '[[http://', '[[http://a][', '{=', '{="', '[[', '][', ']]']
const TOKENS = [
  ...MARKS,
  ...MARKS,
  ...OPENERS,
  ...ATOMS,
  ' ',
  ' ',
  ' ',
  'a',
  'a',
  'b',
  '1,5',
  '1.5',
  ';',
  '.',
  '(',
  '-',
  '"',
  '{',
  '}',
  '}',
  '[',
  ']',
  '\\',
  ZWSP,
  ZWSP + ZWSP,
  '\t',
  '\n',
]
const EMPHASES: readonly Emphasis[] = ['bold', 'italic', 'underline', 'strike', 'highlight']

// A Lehmer generator: the seed gives the same texts on every run.
let state = 2024
const rand = (n: number): number => {
  state = (state * 48271) % 0x7fffffff
  return state % n
}
const pick = <T>(list: readonly T[]): T => list[rand(list.length)] as T

const words = (most: number): string => {
  let t = ''
  for (let k = 1 + rand(most); k > 0; k--) t += pick(TOKENS)
  return t
}

function handMade(): string[] {
  const out = ['', ' ', ZWSP, 'a', 'plain words, no marks', 'a\nb', '\ud800 `a` \udc00']
  for (const m of MARKS) out.push(`${m}a${m}`, `a ${m}b${m} c`, `${m}a`, `${ZWSP}${m}a${m}`, `${m}a\\${m}`, `${m}a${m}${m}`)
  for (const m of MARKS) for (const a of ATOMS) out.push(`${m}${a}${m}`, `${m}a ${a} b${m}`, `${a}${m}x${m}`, `\`${m}${a}${m}\``)
  for (const m of MARKS) {
    for (const k of [2, 3, 7, 12]) out.push(`${m}a `.repeat(k), m.repeat(k), `{${m}`.repeat(k), `${m}a `.repeat(k) + `b${m}`, `\`${`a${m}`.repeat(k)}[\``)
    for (const n of MARKS) out.push(`${m}${n}a${n}${m}`, `${m}a ${n}b${m} c${n}`, `{=1} ${m}a ${n}b c${m}`, `\`a${m}~${n}-\``)
  }
  for (const o of OPENERS) for (const k of [1, 2, 3, 12]) out.push(o.repeat(k), `${o.repeat(k)}x${']]'.repeat(k)}`, `${o.repeat(k)}x}`)
  return out
}

function texts(): string[] {
  const seen = new Set(handMade())
  const want = seen.size + 2500
  while (seen.size < want) seen.add(words(12))
  return [...seen]
}

function pieceLists(): InlinePiece[][] {
  const lists: InlinePiece[][] = []
  while (lists.length < 1500) {
    const pieces: InlinePiece[] = []
    for (let k = 1 + rand(5); k > 0; k--) {
      const em = EMPHASES.filter(() => rand(6) === 0)
      const kind = rand(8)
      if (kind < 4) pieces.push({ kind: 'text', text: words(5), em })
      else if (kind < 6) pieces.push({ kind: 'code', text: words(5), mark: rand(2) === 0 ? '~' : '=', em })
      else if (kind === 6) pieces.push({ kind: 'raw', text: pick(ATOMS.slice(0, 5)), em })
      else pieces.push({ kind: 'formula', body: words(4), em })
    }
    lists.push(pieces)
  }
  return lists
}

/** An answer, or that asking threw; 0 when the answer is the input itself, which keeps the fixture small. */
function answer(ask: () => unknown, input?: unknown): unknown {
  try {
    const got = ask()
    return got === input ? 0 : got
  } catch {
    return 'threw'
  }
}

const readingOf = (text: string): unknown[] => [
  answer(() => readInline(text)),
  answer(() => findCodeSpans(text).map((s) => [s.start, s.end, s.mark])),
  answer(() => findCodeSpans(text, 2, text.length - 2).map((s) => [s.start, s.end, s.mark])),
  answer(() => textToContent(text, { decimalMark: '.', separator: ',' }), text),
  answer(() => textToContent(text, { decimalMark: ',', separator: ';' }), text),
  answer(() => writeInline(contentPieces(text)), text),
  answer(() => escapeLinkTarget(text), text),
]

describe('what the code readers and the writer give (#2024)', () => {
  it('gives for 4,000 cases and more what was held', () => {
    const file = new URL('../fixtures/writer-golden.json', import.meta.url)
    const lines = [...texts().map((t) => JSON.stringify([t, readingOf(t)])), ...pieceLists().map((p) => JSON.stringify([p, answer(() => writeInline(p))]))]
    expect(lines.length).toBeGreaterThan(4000)
    if (process.env['WRITER_GOLDEN'] === 'write') writeFileSync(file, `[\n${lines.join(',\n')}\n]\n`)
    // One case a line, between the brackets' lines.
    const held = readFileSync(file, 'utf8')
      .split('\n')
      .slice(1, -2)
      .map((line) => line.replace(/,$/u, ''))
    expect(held).toHaveLength(lines.length)
    expect(lines.filter((line, k) => line !== held[k])).toEqual([])
  })
})

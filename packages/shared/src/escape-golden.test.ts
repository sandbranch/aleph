// What `escapeOrgLabel` and `escapeFormulaMarkup` give, held as a fixture
// (#2029, `fixtures/escape-golden.json`, a line a case: the text, the label,
// the formula's text). They decide what is written into the user's files. The
// fixture was written before they were made linear, so this holds that they
// give what they gave. The texts are invented, from a fixed seed.
// `ESCAPE_GOLDEN=write` writes the file afresh, which is for a deliberate
// change to what one of them gives.

import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { seededBelow } from './formula/inline-samples.js'
import { escapeFormulaMarkup } from './formula/stored.js'
import { ZWSP } from './org-code.js'
import { escapeOrgLabel } from './org-label.js'
import { present } from './present.js'

const MARKS = ['*', '/', '_', '+', '=', '~', '`']
const TOKENS = [
  ...MARKS,
  ...MARKS,
  ...MARKS,
  ...[' ', ' ', ' ', 'a', 'a', 'b', '-', '(', ')', '{', '}', '"', '.', '[', ']', '\\', ZWSP, '\n'],
  ...['[[id:', '[[id:a][x]]', '[[http://a.test][*w*]]', '][', ']]', 'www.', 'https://', '{=', '^'],
]

function texts(): string[] {
  const rand = seededBelow(2029)
  const seen = new Set(['', 'plain words', '*a*', '*a '.repeat(12), '*a* '.repeat(12)])
  while (seen.size < 2000) {
    let t = ''
    for (let k = 1 + rand(16); k > 0; k--) t += present(TOKENS[rand(TOKENS.length)])
    seen.add(t)
  }
  return [...seen]
}

describe('what the label and formula escapes give (#2029)', () => {
  it('gives for 2,000 texts what was held', () => {
    const file = new URL('../fixtures/escape-golden.json', import.meta.url)
    const lines = texts().map((t) => JSON.stringify([t, escapeOrgLabel(t), escapeFormulaMarkup(t)]))
    expect(lines).toHaveLength(2000)
    if (process.env['ESCAPE_GOLDEN'] === 'write') writeFileSync(file, `[\n${lines.join(',\n')}\n]\n`)
    // One case a line, between the brackets' lines.
    const held = readFileSync(file, 'utf8')
      .split('\n')
      .slice(1, -2)
      .map((line) => line.replace(/,$/u, ''))
    expect(held).toHaveLength(lines.length)
    expect(lines.filter((line, k) => line !== held[k])).toEqual([])
  })
})

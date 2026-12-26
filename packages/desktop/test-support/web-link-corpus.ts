// The texts the web-link readers' fixtures hold an answer for (#2024): invented,
// from a fixed seed, so every run gives the same ones.

import { readFileSync, writeFileSync } from 'node:fs'

const Z = '\u200b'
const ATOMS = ['[[id:a][x]]', '[[http://a.test][web *bold*]]', '[[https://a.test]]', `[[https://a.test/b\\]c][d${Z}]${Z}]]`, '{=1+2}', 'http://a.test']
const OPENERS = ['[[http', '[[http://', '[[http://a][', '[[https://b]', '[[http://a', '[[', '][', ']]']
const TOKENS = [
  ...OPENERS,
  ...OPENERS,
  ...ATOMS,
  ' ',
  ' ',
  'a',
  'b',
  '*',
  '~',
  '"',
  '{',
  '}',
  '[',
  ']',
  ']]',
  '\\',
  '<',
  '&',
  Z,
  '\t',
  '\n',
  '\uE000',
  '\uE001',
]

// A Lehmer generator: the seed gives the same texts on every run.
let state = 2024
const rand = (n: number): number => {
  state = (state * 48271) % 0x7fffffff
  return state % n
}

export function webLinkTexts(): string[] {
  const out = ['', ' ', 'a', 'plain words']
  for (const o of OPENERS) {
    for (const k of [1, 2, 3, 12]) out.push(o.repeat(k), `${o.repeat(k)}x]]`)
    for (const a of ATOMS) out.push(`${o}${a}`, `${o}${a}]]`, `${a}${o}`, `${o}a\n${a}`)
    for (const p of OPENERS) out.push(`${o}${p}a]]`, `${o}x${p}y]]]]`)
  }
  const seen = new Set(out)
  const want = seen.size + 2000
  while (seen.size < want) {
    let t = ''
    for (let k = 1 + rand(10); k > 0; k--) t += TOKENS[rand(TOKENS.length)] ?? ''
    seen.add(t)
  }
  return [...seen]
}

/**
 * The lines `file` holds and the lines `read` gives now, a text a line, its
 * answer or that asking threw. `WEB_GOLDEN=write` writes the file afresh,
 * which is for a deliberate change to what a reader gives.
 */
export function heldAndGiven(file: URL, read: (text: string) => unknown): { held: string[]; given: string[] } {
  const given = webLinkTexts().map((t) => {
    try {
      return JSON.stringify([t, read(t)])
    } catch {
      return JSON.stringify([t, 'threw'])
    }
  })
  if (process.env['WEB_GOLDEN'] === 'write') writeFileSync(file, `[\n${given.join(',\n')}\n]\n`)
  // One case a line, between the brackets' lines.
  const held = readFileSync(file, 'utf8')
    .split('\n')
    .slice(1, -2)
    .map((line) => line.replace(/,$/u, ''))
  return { held, given }
}

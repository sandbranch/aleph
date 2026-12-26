import { describe, expect, it } from 'vitest'

// The parser, the note reader and the heading tags trim a line's end with
// `String.prototype.trimEnd` where a `\s+$` pattern stood, which costs the
// square of a long run of spaces (#2024). The two must take the same
// characters, so every code point is asked of both.
describe('trimEnd takes what \\s does', () => {
  it('agrees on every code point', () => {
    const apart: number[] = []
    let spaces = 0
    for (let code = 0; code <= 0x10ffff; code++) {
      const c = String.fromCodePoint(code)
      const matched = /\s/u.test(c)
      if (matched) spaces++
      if ((`a${c}`.trimEnd() === 'a') !== matched) apart.push(code)
    }
    expect(apart).toEqual([])
    expect(spaces).toBeGreaterThanOrEqual(25)
  })
})

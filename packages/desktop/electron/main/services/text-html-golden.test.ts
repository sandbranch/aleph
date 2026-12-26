// What `textHtml` gives, held as a fixture (#2024, `text-html-golden.json` beside this
// test, a line a text). The fixture was written before the reader was made
// linear, so this holds that it gives what it gave.

import { describe, expect, it } from 'vitest'
import { heldAndGiven } from '../../../test-support/web-link-corpus.js'
import { textHtml } from './rows-clipboard.js'

describe('what textHtml gives (#2024)', () => {
  it('gives for 2,000 texts and more what was held', () => {
    const { held, given } = heldAndGiven(new URL('./text-html-golden.json', import.meta.url), textHtml)
    expect(given.length).toBeGreaterThan(2000)
    expect(held).toHaveLength(given.length)
    expect(given.filter((line, k) => line !== held[k])).toEqual([])
  })
})

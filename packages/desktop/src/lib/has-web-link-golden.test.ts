// @vitest-environment node

// What `hasWebLink` gives, held as a fixture (#2024, `has-web-link-golden.json` beside this
// test, a line a text). The fixture was written before the reader was made
// linear, so this holds that it gives what it gave.

import { describe, expect, it } from 'vitest'
import { heldAndGiven } from '../../test-support/web-link-corpus.js'
import { hasWebLink } from './render-links.js'

describe('what hasWebLink gives (#2024)', () => {
  it('gives for 2,000 texts and more what was held', () => {
    const { held, given } = heldAndGiven(new URL('./has-web-link-golden.json', import.meta.url), hasWebLink)
    expect(given.length).toBeGreaterThan(2000)
    expect(held).toHaveLength(given.length)
    expect(given.filter((line, k) => line !== held[k])).toEqual([])
  })
})

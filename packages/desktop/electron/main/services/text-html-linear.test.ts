// `textHtml` takes time in proportion to the text (#2024): each web link's label
// that opens another once sent it over the rest of the text again. Held by the
// ratio of the two times, which `timeRatio` keeps steady on a loaded machine.

import { describe, expect, it } from 'vitest'
import { timeRatio } from '../../../../shared/src/test-timing.js'
import { textHtml } from './rows-clipboard.js'

/** 32 KiB and 256 KiB: time in proportion to the length gives 8, its square 64. */
const unit = '[[http://a]['
const SHORT = unit.repeat(Math.ceil((32 * 1024) / unit.length))
const LONG = SHORT.repeat(8)

describe('textHtml takes time in proportion to the text (#2024)', () => {
  it("reads web links' labels never closed", () => {
    expect(timeRatio(textHtml, SHORT, LONG)).toBeLessThan(20)
  })
})

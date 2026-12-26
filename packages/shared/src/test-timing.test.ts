// `timeRatio`'s own arithmetic, on a clock the reader moves: what each character
// costs is set here, so no load on the machine changes what it finds.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { timeRatio } from './test-timing.js'

let elapsed = 0

beforeEach(() => {
  elapsed = 0
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  vi.spyOn(process, 'threadCpuUsage').mockImplementation(() => ({ user: elapsed * 1000, system: 0 }))
})
afterEach(() => vi.restoreAllMocks())

const SHORT = 'a'.repeat(1000)
const LONG = 'a'.repeat(8000)

/** A reader that takes `ms(length)` of the clock. */
const costing = (ms: (length: number) => number) => (text: string) => {
  elapsed += ms(text.length)
}

describe('timeRatio (#2072)', () => {
  it.each([
    ['a slow reader', 1 / 10],
    ['a reader far quicker than one reading can tell', 1 / 1_000_000],
  ])('gives 8 for time in proportion to the length: %s', (_name, perCharacter) => {
    expect(
      timeRatio(
        costing((length) => length * perCharacter),
        SHORT,
        LONG,
      ),
    ).toBeCloseTo(8)
  })

  it('gives 64 for time in the square of the length', () => {
    expect(
      timeRatio(
        costing((length) => length ** 2 / 100_000),
        SHORT,
        LONG,
      ),
    ).toBeCloseTo(64)
  })

  it('is not decided by one reading something else held up', () => {
    let held = false
    const read = costing((length) => {
      const stall = !held && length === LONG.length ? 500 : 0
      held ||= stall > 0
      return length / 100 + stall
    })
    expect(timeRatio(read, SHORT, LONG)).toBeCloseTo(8)
  })
})

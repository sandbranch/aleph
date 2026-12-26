import { describe, expect, it } from 'vitest'
import { stampOf, timeOf } from './stamp.js'

describe('the format time stamp', () => {
  it('writes a time in UTC, cut down to the whole second', () => {
    expect(stampOf(Date.parse('2026-12-23T10:15:00.999Z'))).toBe('2026-12-23T10:15:00Z')
    expect(stampOf(0)).toBe('1970-01-01T00:00:00Z')
  })

  it('reads a stamp back as the time it names', () => {
    expect(timeOf('2026-12-23T10:15:00Z')).toBe(Date.parse('2026-12-23T10:15:00Z'))
    expect(timeOf('2024-02-29T23:59:59Z')).toBe(Date.parse('2024-02-29T23:59:59Z'))
  })

  it.each([
    ['a date that does not exist', '2026-02-30T09:00:00Z'],
    ['a leap day of a year with none', '2026-02-29T09:00:00Z'],
    ['the 24th hour', '2026-12-23T24:00:00Z'],
    ['a 60th second', '2026-12-23T10:15:60Z'],
    ['milliseconds', '2026-12-23T10:15:00.000Z'],
    ['a +00:00 offset', '2026-12-23T10:15:00+00:00'],
    ['a space for the T', '2026-12-23 10:15:00Z'],
    ['a date alone', '2026-12-23'],
    ['an empty text', ''],
    ['a number', 1798020900000],
    ['null', null],
  ])('refuses %s', (_name, value) => {
    expect(timeOf(value)).toBeNull()
  })
})

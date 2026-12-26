import { describe, expect, it } from 'vitest'
import { contentKind } from '../content-kind.js'
import { approxAdd, approxEqual, approxSub, formatNumber, readNumber, roundHalfAway } from './numbers.js'

describe('readNumber', () => {
  it('reads a number by the decimal mark', () => {
    expect(readNumber('12.40', '.')).toBe(12.4)
    expect(readNumber('12,40', ',')).toBe(12.4)
    expect(readNumber('-3', '.')).toBe(-3)
    expect(readNumber('+3', ',')).toBe(3)
    expect(readNumber(',5', ',')).toBe(0.5)
    expect(readNumber(' 800 ', '.')).toBe(800)
  })

  it('reads digits grouped in threes by the other mark or a space', () => {
    expect(readNumber('1.234,50', ',')).toBe(1234.5)
    expect(readNumber('1,234.50', '.')).toBe(1234.5)
    expect(readNumber('1 234 567,8', ',')).toBe(1234567.8)
    expect(readNumber('1 234', '.')).toBe(1234)
    expect(readNumber('1.234', ',')).toBe(1234)
    expect(readNumber('1.234', '.')).toBe(1.234)
  })

  it('refuses what is no number', () => {
    for (const t of ['', '-', '1,5', '1.2.3', '1-2', '12.', '1,23,456', '1.234 567', '€12', '1e3', 'abc']) {
      expect(readNumber(t, '.'), t).toBeNull()
    }
    expect(readNumber('1.5', ',')).toBeNull()
    expect(readNumber('1.23,4', ',')).toBeNull()
  })

  it('reads or refuses, case by case, every text FD3 calls a number', () => {
    const refused = new Set(['1-2', '1.2.3', '+-1', '1,2,3', '.', '1.', '-', '++1'])
    for (const t of ['800', '12.40', '-3', '1,234', '1-2', '1.2.3', '+-1', '1,2,3', '1.', '++1', '0']) {
      if (contentKind(t, null) !== 'number') continue
      expect(readNumber(t, '.') === null, t).toBe(refused.has(t))
    }
  })
})

describe('arithmetic within the tolerance', () => {
  it('calls numbers this close equal, and their sums 0', () => {
    expect(approxEqual(0.1 + 0.2, 0.3)).toBe(true)
    expect(approxEqual(1, 1.0001)).toBe(false)
    expect(approxSub(0.1 + 0.2, 0.3)).toBe(0)
    expect(approxAdd(0.1 + 0.2, -0.3)).toBe(0)
    expect(approxAdd(1, 2)).toBe(3)
  })
})

describe('roundHalfAway', () => {
  it('rounds half away from zero, on the digits the spreadsheets show', () => {
    expect(roundHalfAway(2.5, 0)).toBe(3)
    expect(roundHalfAway(-2.5, 0)).toBe(-3)
    expect(roundHalfAway(1.005, 2)).toBe(1.01)
    expect(roundHalfAway(2.675, 2)).toBe(2.68)
    expect(roundHalfAway(1234, -2)).toBe(1200)
    expect(roundHalfAway(1250, -2)).toBe(1300)
  })
})

describe('formatNumber', () => {
  it('writes 15 significant digits in the decimal mark', () => {
    expect(formatNumber(0.1 + 0.2, '.')).toBe('0.3')
    expect(formatNumber(12.4, ',')).toBe('12,4')
    expect(formatNumber(1 / 3, '.')).toBe('0.333333333333333')
    expect(formatNumber(-0, '.')).toBe('0')
  })
})

describe('the number cuts (backlog #1292)', () => {
  it('reads the same after a thousand calls with both marks mixed', () => {
    for (let n = 0; n < 1000; n++) {
      expect(readNumber('1.234,50', ',')).toBe(1234.5)
      expect(readNumber('1,234.50', '.')).toBe(1234.5)
      expect(readNumber('1,5', '.')).toBeNull()
      expect(readNumber('12,40', ',')).toBe(12.4)
    }
  })

  it('writes a whole number as its 15 significant digits say it, in both marks', () => {
    for (const n of [0, 1, -1, 7, 42, 999999999999999, -999999999999999, 1e15 - 1, 2 ** 53 - 1, 1e15, -1e21]) {
      const shown = Number(n.toPrecision(15)).toString().replace('e', 'E')
      expect(formatNumber(n, '.')).toBe(shown)
      expect(formatNumber(n, ',')).toBe(shown.replace('.', ','))
    }
    expect(formatNumber(-0, ',')).toBe('0')
  })
})

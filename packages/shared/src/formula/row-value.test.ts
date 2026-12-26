import { describe, expect, it } from 'vitest'
import { formatOrgLink } from '../org-label.js'
import { contentToPlainText } from '../row-text.js'
import { seededBelow } from './inline-samples.js'
import { rowValue } from './row-value.js'

describe('rowValue', () => {
  it('reads a number by the workspace mark, grouped or not', () => {
    expect(rowValue('800', '.')).toEqual({ kind: 'number', value: 800 })
    expect(rowValue(' 12.40 ', '.')).toEqual({ kind: 'number', value: 12.4 })
    expect(rowValue('1.234,50', ',')).toEqual({ kind: 'number', value: 1234.5 })
    expect(rowValue('12,40', '.')).toEqual({ kind: 'text', value: '12,40' })
  })

  it('reads TRUE and FALSE in any case as booleans', () => {
    expect(rowValue('true', '.')).toEqual({ kind: 'boolean', value: true })
    expect(rowValue('False', '.')).toEqual({ kind: 'boolean', value: false })
    expect(rowValue('truthy', '.')).toEqual({ kind: 'text', value: 'truthy' })
  })

  it('reads an active stamp as its date, a range as its start', () => {
    expect(rowValue('<2026-12-02 Wed>', '.')).toEqual({ kind: 'date', day: '2026-12-02' })
    expect(rowValue('<2026-12-02 Wed 14:30>', '.')).toEqual({ kind: 'date', day: '2026-12-02', minutes: 870 })
    expect(rowValue('<2026-12-02 Wed>--<2026-12-04 Fri>', '.')).toEqual({ kind: 'date', day: '2026-12-02' })
    expect(rowValue('[2026-12-02 Wed]', '.')).toEqual({ kind: 'text', value: '[2026-12-02 Wed]' })
  })

  it('reads a calendar day as its date, whatever its text', () => {
    expect(rowValue('Wednesday, 2 December', '.', '2026-12-02')).toEqual({ kind: 'date', day: '2026-12-02' })
  })

  it('reads no text as empty', () => {
    expect(rowValue('', '.')).toEqual({ kind: 'empty' })
    expect(rowValue('  ', '.')).toEqual({ kind: 'empty' })
  })

  it('reads anything else as its text as shown, links as their labels, markup gone', () => {
    expect(rowValue(`Paid by ${formatOrgLink('p', 'Ana')}`, '.')).toEqual({ kind: 'text', value: 'Paid by Ana' })
    expect(rowValue('*Due* soon', '.')).toEqual({ kind: 'text', value: 'Due soon' })
    expect(rowValue('*12*', '.')).toEqual({ kind: 'number', value: 12 })
  })
})

describe('text that opens no markup (backlog #1292)', () => {
  // `rowValue` takes text made only of these as its own plain text: letters of
  // three scripts, digits, each punctuation mark and the three spaces.
  const CHARS = ['a', 'Z', 'é', 'ß', 'α', 'Ω', 'ж', 'Я', '0', '9', '٣', ' ', '.', ',', ':', ';', '%', "'", '"', '(', ')', '-', '\u00a0', '\u202f']
  const PAIRS = ['--', '...', "''", '""', '()']

  it('is its own plain text, each character alone and each pair', () => {
    for (const s of [...CHARS, ...PAIRS]) expect(contentToPlainText(s)).toBe(s)
  })

  it('is its own plain text, 3,000 strings of up to 30 characters', () => {
    const below = seededBelow(1292)
    for (let n = 0; n < 3000; n++) {
      let s = ''
      for (let k = below(31); k > 0; k--) s += (below(4) === 0 ? PAIRS[below(PAIRS.length)] : CHARS[below(CHARS.length)]) ?? ''
      expect(contentToPlainText(s), JSON.stringify(s)).toBe(s)
    }
  })
})

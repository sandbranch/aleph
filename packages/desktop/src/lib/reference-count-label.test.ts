import { describe, expect, it } from 'vitest'
import { referenceCountLabel } from './reference-count-label.js'

describe('referenceCountLabel', () => {
  it('reads the count as a place before its parts are known', () => {
    expect(referenceCountLabel(1, null)).toBe('Appears in 1 other place')
    expect(referenceCountLabel(3, null)).toBe('Appears in 3 other places')
  })

  it('names each part, and the places are what the others leave of the count', () => {
    // BlueHosting: a clone under another row and two fields holding it.
    expect(referenceCountLabel(3, { places: 2, links: 0, fields: 2, tagged: 0 })).toBe('Appears in 1 other place and 2 properties')
    expect(referenceCountLabel(9, { places: 1, links: 0, fields: 9, tagged: 0 })).toBe('Appears in 9 properties')
    expect(referenceCountLabel(5, { places: 3, links: 1, fields: 1, tagged: 1 })).toBe('Appears in 2 other places, 1 property, 1 link and 1 tagged')
  })
})

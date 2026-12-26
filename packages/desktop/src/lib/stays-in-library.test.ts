import { describe, expect, it } from 'vitest'
import { staysInLibraryText } from './stays-in-library.js'

describe('the toast for a node kept in the Library by what names it', () => {
  it('counts property values and mentions by kind, a zero left out', () => {
    expect(staysInLibraryText('Lena Brandt', { values: 10, mentions: 2 })).toBe('Lena Brandt stays in the Library, named by 10 property values and 2 mentions')
    expect(staysInLibraryText('Joaquim', { values: 1, mentions: 0 })).toBe('Joaquim stays in the Library, named by 1 property value')
    expect(staysInLibraryText('', { values: 0, mentions: 1 })).toBe('Untitled stays in the Library, named by 1 mention')
  })
})

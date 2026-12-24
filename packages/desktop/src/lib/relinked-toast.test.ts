// The Trash's Restore toast (docs/plans/restore-puts-links-back.md, section 5).

import { describe, expect, it } from 'vitest'
import { relinkedText } from './relinked-toast.js'

describe('the toast of a Restore that put links back', () => {
  it('says how many came back, and how many changed since', () => {
    expect(relinkedText({ back: 1, total: 1 })).toBe('1 link put back')
    expect(relinkedText({ back: 12, total: 12 })).toBe('12 links put back')
    expect(relinkedText({ back: 0, total: 1 })).toBe('1 link changed since and stays as text')
    expect(relinkedText({ back: 0, total: 3 })).toBe('3 links changed since and stay as text')
    expect(relinkedText({ back: 11, total: 12 })).toBe('11 of 12 links put back. 1 changed since and stays as text.')
    expect(relinkedText({ back: 10, total: 12 })).toBe('10 of 12 links put back. 2 changed since and stay as text.')
  })

  it('writes a thousand with its comma', () => {
    expect(relinkedText({ back: 1200, total: 1200 })).toBe('1,200 links put back')
    expect(relinkedText({ back: 1199, total: 1200 })).toBe('1,199 of 1,200 links put back. 1 changed since and stays as text.')
  })
})

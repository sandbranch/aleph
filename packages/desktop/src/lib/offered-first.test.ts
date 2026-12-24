// The cell's list with the nodes the text links first (backlog #1784).

import { describe, expect, it } from 'vitest'
import type { FieldOffer } from '@aleph/shared'
import { offeredFirst, offeredLeft } from './offered-first.js'

const ids = (items: ReadonlyArray<{ id: string }>) => items.map((i) => i.id)
const list = ['ada', 'bo', 'cy', 'dee', 'eve'].map((id) => ({ id }))
const offer: FieldOffer = {
  propertyId: 'p',
  nodes: [
    { id: 'dee', label: 'Dee' },
    { id: 'bo', label: 'Bo' },
  ],
  fills: true,
}

describe('the nodes the text links, first in a cell’s list', () => {
  it('puts the named items at the top in the order named, the rest as they were', () => {
    expect(ids(offeredFirst(list, ['dee', 'bo'], (i) => i.id))).toEqual(['dee', 'bo', 'ada', 'cy', 'eve'])
  })

  it('adds nothing for an id no item has, and leaves the list as it was with none named', () => {
    expect(ids(offeredFirst(list, ['zed', 'cy'], (i) => i.id))).toEqual(['cy', 'ada', 'bo', 'dee', 'eve'])
    expect(offeredFirst(list, [], (i) => i.id)).toBe(list)
    expect(offeredFirst(list, ['zed'], (i) => i.id)).toBe(list)
  })

  it('names the offered nodes the text still links and the property doesn’t hold, in the offer’s order', () => {
    expect(offeredLeft(offer, ['bo', 'dee', 'cy'], [])).toEqual(['dee', 'bo'])
    expect(offeredLeft(offer, ['bo', 'dee'], ['dee', null])).toEqual(['bo'])
    expect(offeredLeft(offer, ['bo'], [])).toEqual(['bo'])
    expect(offeredLeft(undefined, ['bo'], [])).toEqual([])
  })
})

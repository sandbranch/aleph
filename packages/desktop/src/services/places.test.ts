// The removal the window makes of a place you named
// (docs/plans/your-places-once.md): the places inside it move up first, then
// the place goes to the Trash. What each call does to the index is
// electron/main/services/places.test.ts's.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlaceRemoval } from '@aleph/shared'
import { removePlace } from './places.js'

const calls: string[] = []
let plan: PlaceRemoval

vi.mock('../lib/places-ipc.js', () => ({
  getPlaceRemoval: () => Promise.resolve(plan),
  namePlaceHere: vi.fn(),
}))
vi.mock('./history/record.js', () => ({
  recordRemovePropertyValue: (id: string) => Promise.resolve(calls.push(`take ${id}`)),
  recordDissolveLibraryNode: (id: string) => Promise.resolve(void calls.push(`dissolve ${id}`)),
}))
vi.mock('./local-data-service.js', () => ({
  localDataService: {
    addPropertyValue: (field: { blockId: string }, name: string, ref: string) => Promise.resolve(void calls.push(`add ${field.blockId} ${name} ${ref}`)),
    trashBlock: (id: string) => Promise.resolve(void calls.push(`trash ${id}`)),
  },
}))

const inside = (blockId: string) => ({ valueId: `v-${blockId}`, field: { id: `f-${blockId}`, blockId, propertyId: 'within' } })

beforeEach(() => {
  calls.length = 0
  plan = {
    id: 'studio',
    filed: true,
    inside: [inside('shed')],
    above: { id: 'alvalade', name: 'Alvalade' },
    shows: 'Alvalade',
    notes: 0,
    usage: { places: 0, mentions: 0, values: 0 },
  }
})

describe('removePlace', () => {
  it('moves the places inside it up, then deletes it everywhere', async () => {
    await removePlace('studio')
    expect(calls).toEqual(['take v-shed', 'add shed Alvalade alvalade', 'dissolve studio'])
  })

  it('leaves a place inside it with none when nothing is above, or when it is the place above', async () => {
    plan.above = null
    await removePlace('studio')
    plan.above = { id: 'shed', name: 'Shed' }
    await removePlace('studio')
    expect(calls).toEqual(['take v-shed', 'dissolve studio', 'take v-shed', 'dissolve studio'])
  })

  it('deletes a place the Library doesn’t hold as any node', async () => {
    plan.filed = false
    plan.inside = []
    await removePlace('studio')
    expect(calls).toEqual(['trash studio'])
  })
})

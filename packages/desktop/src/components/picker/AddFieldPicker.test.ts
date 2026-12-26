// Add property…'s list (docs/plans/ad-hoc-keys.md): the properties by name, those
// starting with what was typed first, less the node's own, then Create for a
// name no property has.

import { describe, expect, it } from 'vitest'
import type { PropertyDefinition } from '@aleph/shared'
import { fieldItems } from './AddFieldPicker.js'

const def = (id: string, name: string) => ({ id, name }) as PropertyDefinition

const DEFS = [def('a', 'Rating'), def('b', 'Status'), def('c', 'Start date'), def('d', 'Ingredients')]

describe('fieldItems', () => {
  it('lists every property by name with nothing typed, and offers no Create', () => {
    expect(fieldItems(DEFS, '', new Set()).map((i) => i.id)).toEqual(['d', 'a', 'c', 'b'])
  })

  it('puts the names that start with the query first, and leaves out the node’s own', () => {
    expect(fieldItems(DEFS, 'st', new Set(['b'])).map((i) => i.label)).toEqual(['Start Date', '+ Create property “st”'])
  })

  it('offers Create only for a name no property has, letter case aside', () => {
    expect(fieldItems(DEFS, 'status', new Set()).map((i) => i.label)).toEqual(['Status'])
    expect(fieldItems(DEFS, 'Servings', new Set()).map((i) => i.label)).toEqual(['+ Create property “Servings”'])
  })
})

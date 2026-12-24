// A row's capabilities are stated, never inherited from one boolean.
//
// `informational` fanned out into eight suppressions inside `OutlineItem`,
// so a surface that wanted seven of them had no way to say so. The one
// that mattered: `TagSchemaList` is where a tag's fields are configured
// and its own comment said the rows carry the type and multi editors —
// while the boolean stripped them.

import { describe, expect, it } from 'vitest'
import type { BlockRole } from '@aleph/shared'
import { defaultsFor, listingRow, propertyValueRow, sidebarRow, unwrittenRow, type Decoration } from './decoration.js'

const ROLES: BlockRole[] = [
  { role: 'regular' },
  { role: 'search' },
  { role: 'property-definition' },
  { role: 'date-value' },
  { role: 'anchor', anchor: 'library' },
]

const CAPABILITIES = ['editors', 'structural', 'pillable', 'draggable'] as const

describe('row capabilities', () => {
  it("are all on by default, for every role but the Calendar's", () => {
    // A row is fully capable until a surface says otherwise. The opposite
    // default would mean every new surface silently starts crippled.
    for (const role of ROLES) {
      const d = defaultsFor(role)
      for (const cap of CAPABILITIES) {
        expect(d[cap], `${role.role}.${cap}`).toBe(true)
      }
    }
  })

  it('listingRow turns off exactly the five a listing gives up', () => {
    expect(listingRow({ editors: false })).toEqual({
      motion: false,
      editors: false,
      structural: false,
      pillable: false,
      draggable: false,
    })
  })

  it('every caller must decide about editors', () => {
    // It was a silent default of false, and the surface that forgot to think
    // about it rendered a definition's children without its settings rows.
    // A required argument asks the question at the call site, which reaches
    // the surface nobody remembered to put in a test.
    expect(listingRow({ editors: true }).editors).toBe(true)
    expect(listingRow({ editors: false }).editors).toBe(false)
  })

  it('a listing can keep one capability without re-enabling the rest', () => {
    // The whole point: a configuration surface is a listing that still
    // shows the block's editors. `informational` could not express this.
    const d: Decoration = {
      ...defaultsFor({ role: 'property-definition' }),
      ...listingRow({ editors: true }),
    }
    expect(d.editors).toBe(true)
    expect(d.structural).toBe(false)
    expect(d.draggable).toBe(false)
    expect(d.pillable).toBe(false)
    expect(d.motion).toBe(false)
  })

  it('hands back a fresh object each call', () => {
    // Callers spread and override it; a shared object would let one
    // surface's override leak into every other listing in the app.
    const a = listingRow({ editors: false })
    a.editors = true
    expect(listingRow({ editors: false }).editors).toBe(false)
  })

  it('keeps the chip array and the chip capability separate', () => {
    // An empty array means "this role has no chips of its own"; false
    // means "this surface does not show them". Collapsing the two is how
    // the tag schema panel lost its editors without anyone noticing.
    const d = defaultsFor({ role: 'regular' })
    expect(d.trailingChips).toEqual([])
    expect(d.editors).toBe(true)
  })
})

describe("the Calendar's rows", () => {
  it('a year, a month and a day stay at their date: no drag, no tree gesture, a place that is fixed (#1334)', () => {
    for (const depth of ['year', 'month', 'day'] as const) {
      expect(defaultsFor({ role: 'calendar', depth }), depth).toMatchObject({
        bullet: 'calendar-readonly',
        draggable: false,
        structural: false,
        placeFixed: true,
        editors: true,
        pillable: true,
      })
    }
  })

  it("no other role has a fixed place: a Date value's block is a row like any other", () => {
    for (const role of ROLES) expect(defaultsFor(role).placeFixed, role.role).toBeUndefined()
  })

  it('a year and a month take no delete, and a day does (#1871); no other role is the frame', () => {
    expect(defaultsFor({ role: 'calendar', depth: 'year' }).frame).toBe(true)
    expect(defaultsFor({ role: 'calendar', depth: 'month' }).frame).toBe(true)
    expect(defaultsFor({ role: 'calendar', depth: 'day' }).frame).toBeUndefined()
    for (const role of ROLES) expect(defaultsFor(role).frame, role.role).toBeUndefined()
  })
})

describe('the decorations of the rows that are no ordinary row', () => {
  it('a sidebar row is a listing that shows its rows and nothing else, on one line of its own', () => {
    const d = sidebarRow()
    expect(d).toMatchObject({
      sidebar: true,
      editors: false,
      structural: false,
      draggable: false,
      pillable: false,
      motion: false,
      notes: false,
      task: false,
      mentions: false,
      referenceCount: false,
    })
    expect(d.belowSlots).toEqual(['children'])
    expect(d.hoistable).toBeUndefined()
  })

  it('a row not written yet is a listing that cannot be hoisted, noted, ticked, mentioned or counted', () => {
    expect(unwrittenRow()).toMatchObject({
      editors: false,
      structural: false,
      draggable: false,
      pillable: false,
      motion: false,
      hoistable: false,
      notes: false,
      task: false,
      mentions: false,
      referenceCount: false,
    })
    expect(unwrittenRow().sidebar).toBeUndefined()
  })

  it('a value row shows its subtree and its editors, and gives up what a placement has', () => {
    const d = propertyValueRow({ pillable: false, mentions: false })
    expect(d).toMatchObject({ editors: true, structural: false, draggable: false, motion: false, notes: false, task: false })
    expect(d.belowSlots).toEqual(['children', 'properties', 'references'])
  })

  it('a value row takes its pill and its mention list from the field that holds it', () => {
    expect(propertyValueRow({ pillable: true, mentions: true })).toMatchObject({ pillable: true, mentions: true })
    expect(propertyValueRow({ pillable: false, mentions: true })).toMatchObject({ pillable: false, mentions: true })
    expect(propertyValueRow({ pillable: true, mentions: false })).toMatchObject({ pillable: true, mentions: false })
  })

  it('a value row takes a formula where its property takes one, and only there (FX4)', () => {
    expect(propertyValueRow({ pillable: true, mentions: true, formula: true }).formulaValue).toBe(true)
    expect(propertyValueRow({ pillable: true, mentions: true, formula: false }).formulaValue).toBeUndefined()
    expect(propertyValueRow({ pillable: true, mentions: true }).formulaValue).toBeUndefined()
    // No other surface's row takes one.
    expect(listingRow({ editors: true }).formulaValue).toBeUndefined()
    expect(sidebarRow().formulaValue).toBeUndefined()
  })
})

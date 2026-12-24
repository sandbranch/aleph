import { describe, expect, it } from 'vitest'
import { LIBRARY_BLOCK_ID } from '../constants/index.js'
import {
  COVER_PICTURE,
  LIBRARY_RESTING_VIEW,
  NO_VIEW,
  cardPictureOf,
  formatCardPicture,
  formatViewLayout,
  isNoView,
  isRestingView,
  parseCardPicture,
  parseViewLayout,
  restingView,
  viewChangeTravels,
  viewLayout,
} from './view.js'

describe('a list at rest', () => {
  it('is the Library on Created, newest first, and any other list with no view', () => {
    expect(isRestingView(LIBRARY_BLOCK_ID, LIBRARY_RESTING_VIEW)).toBe(true)
    expect(isRestingView(LIBRARY_BLOCK_ID, { ...LIBRARY_RESTING_VIEW, sort: { by: 'created', propertyId: null, desc: false } })).toBe(false)
    expect(isRestingView(LIBRARY_BLOCK_ID, { ...LIBRARY_RESTING_VIEW, hideDone: true })).toBe(false)
    // The Library with its view off lists its pages oldest first: a change.
    expect(isRestingView(LIBRARY_BLOCK_ID, null)).toBe(false)
    expect(isRestingView(LIBRARY_BLOCK_ID, NO_VIEW)).toBe(false)
    expect(isRestingView('a page', NO_VIEW)).toBe(true)
    expect(isRestingView('a page', undefined)).toBe(true)
    expect(isRestingView('a page', LIBRARY_RESTING_VIEW)).toBe(false)
  })

  it('is what Clear brings back', () => {
    expect(restingView(LIBRARY_BLOCK_ID)).toEqual(LIBRARY_RESTING_VIEW)
    expect(restingView('a page')).toEqual(NO_VIEW)
  })
})

describe("a list's layout (docs/plans/document-view.md)", () => {
  it('reads :LAYOUT: in any case, and the outline or an unknown word as none', () => {
    expect(parseViewLayout('document')).toBe('document')
    expect(parseViewLayout(' Tabs ')).toBe('tabs')
    expect(parseViewLayout('cards')).toBe('cards')
    expect(parseViewLayout('outline')).toBeNull()
    expect(parseViewLayout('scroll')).toBeNull()
    expect(parseViewLayout(null)).toBeNull()
  })

  it('writes nothing for the outline', () => {
    expect(formatViewLayout('document')).toBe('document')
    expect(formatViewLayout('outline')).toBeNull()
    expect(formatViewLayout(undefined)).toBeNull()
  })

  it('makes a view of its own, and draws every layout it names', () => {
    expect(isNoView({ ...NO_VIEW, layout: 'document' })).toBe(false)
    expect(isNoView({ ...NO_VIEW, layout: 'outline' })).toBe(true)
    expect(viewLayout({ ...NO_VIEW, layout: 'document' })).toBe('document')
    expect(viewLayout({ ...NO_VIEW, layout: 'tabs' })).toBe('tabs')
    expect(viewLayout({ ...NO_VIEW, layout: 'cards' })).toBe('cards')
    expect(viewLayout(null)).toBe('outline')
  })
})

describe("a card's picture (docs/plans/page-icons-and-covers.md)", () => {
  const FIELD = 'ff000000-0000-4000-a000-000000000001'

  it('writes nothing for the cover, cropped, and names a field as :SORT: does', () => {
    expect(formatCardPicture(COVER_PICTURE, null)).toBeNull()
    expect(formatCardPicture(undefined, null)).toBeNull()
    expect(formatCardPicture({ source: 'cover', propertyId: null, fit: true }, null)).toBe('cover fit')
    expect(formatCardPicture({ source: 'none', propertyId: null, fit: false }, null)).toBe('none')
    expect(formatCardPicture({ source: 'none', propertyId: null, fit: true }, null)).toBe('none')
    expect(formatCardPicture({ source: 'field', propertyId: FIELD, fit: false }, 'photo')).toBe('field photo')
    expect(formatCardPicture({ source: 'field', propertyId: FIELD, fit: true }, `prop@${FIELD}`)).toBe(`field prop@${FIELD} fit`)
    // A field gone for good names nothing: the cards fall back to their covers.
    expect(formatCardPicture({ source: 'field', propertyId: FIELD, fit: true }, null)).toBeNull()
  })

  it('reads each value back, in any case, and refuses words it does not know', () => {
    expect(parseCardPicture('none')).toEqual({ source: 'none', fieldKey: null, fit: false })
    expect(parseCardPicture(' Cover FIT ')).toEqual({ source: 'cover', fieldKey: null, fit: true })
    expect(parseCardPicture('field photo fit')).toEqual({ source: 'field', fieldKey: 'photo', fit: true })
    // A field called Cover is a field.
    expect(parseCardPicture('field cover')).toEqual({ source: 'field', fieldKey: 'cover', fit: false })
    expect(parseCardPicture('photo')).toBeNull()
    expect(parseCardPicture('field')).toBeNull()
    expect(parseCardPicture('none of it')).toBeNull()
    expect(parseCardPicture('')).toBeNull()
    expect(parseCardPicture(null)).toBeNull()
  })

  it('makes a view of its own unless it is the default', () => {
    expect(isNoView({ ...NO_VIEW, cardPicture: { source: 'none', propertyId: null, fit: false } })).toBe(false)
    expect(isNoView({ ...NO_VIEW, cardPicture: { source: 'cover', propertyId: null, fit: true } })).toBe(false)
    expect(isNoView({ ...NO_VIEW, cardPicture: COVER_PICTURE })).toBe(true)
    expect(cardPictureOf(null)).toEqual(COVER_PICTURE)
    expect(cardPictureOf({ cardPicture: { source: 'none', propertyId: null, fit: false } }).source).toBe('none')
  })
})

describe('a change of view, and the rows it moves (motion rule 2, D125)', () => {
  const budget = { filter: { kind: 'all' as const, children: [{ kind: 'text' as const, text: 'budget' }] } }
  const byText = { by: 'text' as const, propertyId: null, desc: false }

  it('lets the rows travel when it orders or groups them anew', () => {
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, sort: byText })).toBe(true)
    expect(viewChangeTravels({ ...NO_VIEW, sort: byText }, { ...NO_VIEW, sort: { ...byText, desc: true } })).toBe(true)
    expect(viewChangeTravels(null, { ...NO_VIEW, groupPropertyId: 'a field' })).toBe(true)
    // Clear on a sorted list: back to your order.
    expect(viewChangeTravels({ ...NO_VIEW, sort: byText }, NO_VIEW)).toBe(true)
  })

  it('puts them in place when it changes which rows show, even with a new order', () => {
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, where: budget })).toBe(false)
    expect(viewChangeTravels({ ...NO_VIEW, where: budget }, NO_VIEW)).toBe(false)
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, hideDone: true })).toBe(false)
    // Clear on a sorted, filtered list brings rows back: in place.
    expect(viewChangeTravels({ ...NO_VIEW, sort: byText, where: budget }, NO_VIEW)).toBe(false)
    // A filter with no criterion yet is none: nothing changed.
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, where: { filter: { kind: 'all', children: [] } } })).toBe(false)
  })

  it('puts them in place for a setting that moves no row', () => {
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, showFields: ['a field'] })).toBe(false)
    expect(viewChangeTravels(NO_VIEW, { ...NO_VIEW, layout: 'cards' })).toBe(false)
    expect(viewChangeTravels(NO_VIEW, NO_VIEW)).toBe(false)
  })
})

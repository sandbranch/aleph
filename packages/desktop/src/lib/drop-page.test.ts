import { describe, expect, it } from 'vitest'
import { DAYS_BLOCK_ID, FAVORITES_BLOCK_ID, HOME_BLOCK_ID, LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import type { AppView, Section } from '../contexts/NavigationContext.js'
import { TODAY_PAGE, childDropPage, dropAttributes, dropPageOfView, takesDrop } from './drop-page.js'

const section = (s: Section): AppView => ({ type: 'section', section: s })
const page = (blockId: string, hoistStack: string[], rootId = hoistStack[0] ?? blockId): AppView => ({
  type: 'block',
  rootId,
  blockId,
  hoistStack,
  pathFrom: 0,
})

describe('which tabs take a drop', () => {
  it('takes a node, a day, the Notebook and Today', () => {
    expect(dropPageOfView(page('trip', [HOME_BLOCK_ID]), null)).toEqual({ page: 'trip', path: [HOME_BLOCK_ID, 'trip'] })
    expect(dropPageOfView(page('day', [DAYS_BLOCK_ID, 'year', 'month']), null)?.page).toBe('day')
    expect(dropPageOfView(page('row', [DAYS_BLOCK_ID, 'year', 'month', 'day']), null)?.page).toBe('row')
    expect(dropPageOfView(section('home'), null)?.page).toBe(HOME_BLOCK_ID)
    expect(dropPageOfView(section('calendar'), null)).toEqual({ page: TODAY_PAGE, path: [] })
  })

  it('takes none of a search node, a tag’s page, or a year or a month', () => {
    expect(dropPageOfView(page('find', [HOME_BLOCK_ID]), 'search')).toBeNull()
    expect(dropPageOfView(page('tag', [TAGS_BLOCK_ID]), null)).toBeNull()
    expect(dropPageOfView(page('year', [DAYS_BLOCK_ID]), null)).toBeNull()
    expect(dropPageOfView(page('month', [DAYS_BLOCK_ID, 'year']), null)).toBeNull()
  })

  it('takes none of the Calendar, the Library, Tags, Properties, Graph, Map, Trash or the review', () => {
    for (const s of ['library', 'tags', 'properties', 'graph', 'map', 'trash'] as const) {
      expect(dropPageOfView(section(s), null)).toBeNull()
    }
    for (const id of [DAYS_BLOCK_ID, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, PROPERTIES_BLOCK_ID, FAVORITES_BLOCK_ID]) {
      expect(dropPageOfView(page(id, []), null)).toBeNull()
    }
    expect(dropPageOfView({ type: 'review', week: null }, null)).toBeNull()
  })

  it('takes a node’s child tab, but not one that is a search node', () => {
    expect(childDropPage('trip', 'day-one', null)).toEqual({ page: 'day-one', path: ['trip', 'day-one'] })
    expect(childDropPage('trip', 'find', 'search')).toBeNull()
  })

  it('refuses a page inside what is dragged, and the dragged row’s own page', () => {
    const inside = dropPageOfView(page('b', [HOME_BLOCK_ID, 'a']), null)
    expect(inside).not.toBeNull()
    if (inside === null) return
    expect(takesDrop(inside, ['a'])).toBe(false)
    expect(takesDrop(inside, ['b'])).toBe(false)
    expect(takesDrop(inside, ['c'])).toBe(true)
  })

  it('marks a tab behind with its page, and the tab in front with its id alone', () => {
    const p = { page: 'b', path: ['a', 'b'] }
    expect(dropAttributes('t1', p, false)).toEqual({ 'data-tab-id': 't1', 'data-drop-page': 'b', 'data-drop-path': 'a b' })
    expect(dropAttributes('t1', p, true)).toEqual({ 'data-tab-id': 't1', 'data-drop-page': undefined, 'data-drop-path': undefined })
    expect(dropAttributes('t1', null, false)['data-drop-page']).toBeUndefined()
  })
})

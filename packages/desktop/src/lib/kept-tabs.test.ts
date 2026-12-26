// The tabs a window comes back with (backlog #141): what reads back, what
// doesn't, and the one in front kept through a dropped entry.

import { present } from '@aleph/shared'
import { beforeEach, describe, expect, it } from 'vitest'
import { keepSide, keepTabs, moveKeptTabs, parseKeptSide, parseKeptTabs, readKeptSide, readKeptTabs, readView } from './kept-tabs.js'

const page = (blockId: string) => ({ type: 'block', rootId: 'home', blockId, hoistStack: ['home'], pathFrom: 0 })

describe('readView', () => {
  it('reads a section and a page, and nothing else', () => {
    expect(readView({ type: 'section', section: 'map' })).toEqual({ type: 'section', section: 'map' })
    expect(readView({ type: 'section', section: 'graph', focusBlockId: 'n' })).toEqual({ type: 'section', section: 'graph', focusBlockId: 'n' })
    expect(readView(page('p'))).toEqual(page('p'))
    expect(readView({ type: 'section', section: 'nowhere' })).toBeNull()
    expect(readView({ ...page('p'), pathFrom: 2 })).toBeNull()
    expect(readView({ ...page('p'), hoistStack: ['home', 3] })).toBeNull()
    expect(readView({ ...page(''), blockId: '' })).toBeNull()
    expect(readView('calendar')).toBeNull()
    expect(readView(null)).toBeNull()
  })

  it('reads the weekly review, on a week or on this one', () => {
    expect(readView({ type: 'review', week: null })).toEqual({ type: 'review', week: null })
    expect(readView({ type: 'review', week: '2026-12-14' })).toEqual({ type: 'review', week: '2026-12-14' })
    expect(readView({ type: 'review', week: '2026-13-01' })).toBeNull()
    expect(readView({ type: 'review' })).toBeNull()
  })
})

describe('parseKeptTabs', () => {
  it('keeps the one in front through an entry that does not read', () => {
    expect(parseKeptTabs({ views: [page('a'), { type: 'odd' }, page('c')], active: 2 })).toEqual({ views: [page('a'), page('c')], active: 1 })
  })

  it('falls back to the first tab when the one in front does not read', () => {
    expect(parseKeptTabs({ views: [page('a'), { type: 'odd' }], active: 1 })).toEqual({ views: [page('a')], active: 0 })
  })

  it('reads nothing from a value no launch wrote', () => {
    expect(parseKeptTabs(null)).toBeNull()
    expect(parseKeptTabs({ views: [] })).toBeNull()
    expect(parseKeptTabs({ views: [{ type: 'odd' }] })).toBeNull()
    expect(parseKeptTabs({ views: Array.from({ length: 65 }, (_, i) => page(String(i))) })).toBeNull()
  })
})

describe('parseKeptSide', () => {
  it('reads a page, a location and a tool, one tab per id, with the one in front', () => {
    const kept = parseKeptSide({
      tabs: [
        { kind: 'view', id: 'page', view: page('p') },
        { kind: 'view', id: 'page', view: page('q') },
        { kind: 'tool', id: 'connect', tool: { kind: 'connect', from: 'x' } },
        { kind: 'view', id: 'map', view: page('m') },
      ],
      activeId: 'connect',
      recent: ['map', 'page', 'connect', 'gone'],
    })
    expect(kept?.tabs.map((t) => t.id)).toEqual(['page', 'connect', 'map'])
    expect(kept?.tabs[0]).toEqual({ kind: 'view', id: 'page', view: page('p') })
    expect(kept?.activeId).toBe('connect')
    expect(kept?.recent).toEqual(['map', 'page', 'connect'])
  })

  it('puts in front the tab last in front when the one named is not there', () => {
    const kept = parseKeptSide({
      tabs: [
        { kind: 'view', id: 'page', view: page('p') },
        { kind: 'view', id: 'map', view: page('m') },
      ],
      activeId: 'connect',
      recent: ['map', 'page'],
    })
    expect(kept?.activeId).toBe('page')
  })

  it('reads no tool asking about nothing, and nothing from an empty pane', () => {
    expect(parseKeptSide({ tabs: [{ kind: 'tool', id: 'connect', tool: { kind: 'connect', from: '' } }] })).toBeNull()
    expect(parseKeptSide({ tabs: [] })).toBeNull()
    expect(parseKeptSide('pane')).toBeNull()
  })
})

describe('moveKeptTabs (a workspace’s folder renamed, #1694)', () => {
  const from = '/notes/Notes'
  const to = '/notes/Studio'
  const tabs = (blockId: string) => ({ views: [present(readView(page(blockId)))], active: 0 })
  const side = {
    tabs: [{ kind: 'view' as const, id: 'page' as const, view: present(readView(page('s'))) }],
    activeId: 'page' as const,
    recent: ['page' as const],
  }

  beforeEach(() => {
    localStorage.clear()
  })

  it('moves the tabs and the side pane’s once, and the old path keeps none', () => {
    keepTabs(from, tabs('a'))
    keepSide(from, side)
    moveKeptTabs(from, to)
    expect(readKeptTabs(to)).toEqual(tabs('a'))
    expect(readKeptSide(to)).toEqual(side)
    expect(readKeptTabs(from)).toBeNull()
    expect(readKeptSide(from)).toBeNull()
    // Moved again, with nothing left at the old path, nothing changes.
    moveKeptTabs(from, to)
    expect(readKeptTabs(to)).toEqual(tabs('a'))
  })

  it('never moves over what the new path kept, and still drops the old', () => {
    keepTabs(from, tabs('old'))
    keepTabs(to, tabs('newer'))
    moveKeptTabs(from, to)
    expect(readKeptTabs(to)).toEqual(tabs('newer'))
    expect(readKeptTabs(from)).toBeNull()
  })

  it('moves nothing where nothing was kept', () => {
    moveKeptTabs(from, to)
    expect(readKeptTabs(to)).toBeNull()
  })
})

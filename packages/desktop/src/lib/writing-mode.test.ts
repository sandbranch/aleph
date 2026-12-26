import { describe, expect, it } from 'vitest'
import { DAYS_BLOCK_ID } from '@aleph/shared'
import type { AppView } from '../contexts/NavigationContext.js'
import { pageTakesWritingMode } from './writing-mode.js'

const section = (name: Extract<AppView, { type: 'section' }>['section']): AppView => ({ type: 'section', section: name })
const block = (blockId: string): AppView => ({ type: 'block', rootId: 'root', blockId, hoistStack: ['root'], pathFrom: 0 })
const here = { pastVersion: false, unread: false }

describe('pageTakesWritingMode', () => {
  it('takes the Notebook and Today, which the Calendar’s section shows, and no other section', () => {
    expect(pageTakesWritingMode(section('home'), null, here)).toBe(true)
    expect(pageTakesWritingMode(section('calendar'), null, here)).toBe(true)
    for (const name of ['library', 'tags', 'properties', 'graph', 'map', 'trash'] as const) {
      expect(pageTakesWritingMode(section(name), null, here)).toBe(false)
    }
  })

  it('takes a node and a day, and not a search node', () => {
    expect(pageTakesWritingMode(block('a'), { id: 'a', kind: null }, here)).toBe(true)
    expect(pageTakesWritingMode(block('a'), { id: 'a', kind: 'search' }, here)).toBe(false)
  })

  it('does not take the list of years', () => {
    expect(pageTakesWritingMode(block(DAYS_BLOCK_ID), { id: DAYS_BLOCK_ID, kind: null }, here)).toBe(false)
  })

  it('does not take the weekly review', () => {
    expect(pageTakesWritingMode({ type: 'review', week: null }, null, { pastVersion: false, unread: true })).toBe(false)
  })

  it('waits for the read to go in, and keeps the mode while the next node loads', () => {
    expect(pageTakesWritingMode(block('a'), null, here)).toBe(false)
    expect(pageTakesWritingMode(block('a'), null, { pastVersion: false, unread: true })).toBe(true)
    // The previous page's node, still held while the next one reads.
    expect(pageTakesWritingMode(block('b'), { id: 'a', kind: 'search' }, { pastVersion: false, unread: true })).toBe(true)
  })

  it('is off over a past version', () => {
    expect(pageTakesWritingMode(block('a'), { id: 'a', kind: null }, { pastVersion: true, unread: true })).toBe(false)
    expect(pageTakesWritingMode(section('home'), null, { pastVersion: true, unread: false })).toBe(false)
  })
})

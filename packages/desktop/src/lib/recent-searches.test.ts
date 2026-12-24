// Cmd+F's recent searches follow a workspace whose folder was renamed (#1694):
// moved to the new path once, never over what the new path kept.

import { beforeEach, describe, expect, it } from 'vitest'
import { moveRecentSearches, readRecentSearches, rememberSearch } from './recent-searches.js'

const from = '/notes/Notes'
const to = '/notes/Studio'

describe('moveRecentSearches', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('moves the searches once, newest first, and the old path keeps none', () => {
    rememberSearch(from, 'seeds')
    rememberSearch(from, 'tomatoes')
    moveRecentSearches(from, to)
    expect(readRecentSearches(to)).toEqual(['tomatoes', 'seeds'])
    expect(readRecentSearches(from)).toEqual([])
    moveRecentSearches(from, to)
    expect(readRecentSearches(to)).toEqual(['tomatoes', 'seeds'])
  })

  it('never moves over what the new path kept', () => {
    rememberSearch(from, 'old')
    rememberSearch(to, 'newer')
    moveRecentSearches(from, to)
    expect(readRecentSearches(to)).toEqual(['newer'])
    expect(readRecentSearches(from)).toEqual([])
  })
})

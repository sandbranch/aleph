import { describe, expect, it } from 'vitest'
import { tabDropWords } from './tab-drop.js'

describe('the toast after rows dropped on a tab', () => {
  it('names the page, with a count from the second node on', () => {
    expect(tabDropWords('Trip plans', 1, 0, false)).toBe('Moved to Trip plans')
    expect(tabDropWords('Trip plans', 3, 0, false)).toBe('Moved 3 nodes to Trip plans')
    expect(tabDropWords('Trip plans', 1, 0, true)).toBe('Placed in Trip plans')
    expect(tabDropWords('Trip plans', 2, 0, true)).toBe('Placed 2 nodes in Trip plans')
  })

  it('says which the page had already', () => {
    expect(tabDropWords('Trip plans', 0, 1, false)).toBe('Trip plans already has that node.')
    expect(tabDropWords('Trip plans', 0, 2, false)).toBe('Trip plans already has those nodes.')
    expect(tabDropWords('Trip plans', 2, 1, false)).toBe('Moved 2 nodes to Trip plans. 1 was there already.')
  })
})

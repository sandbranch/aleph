// A move of the outline's scroll made in code tells the row windows on that
// scroller where it landed, and only them (writing mode's typewriter scroll,
// docs/plans/writing-mode.md).

import { describe, expect, it } from 'vitest'
import { followOutlineScroll, scrollOutlineTo, settleOutline } from './outline-scroll.js'

describe('scrollOutlineTo', () => {
  it('moves the scroller and tells the windows on it where it landed, until they stop', () => {
    const page = document.createElement('main')
    const pane = document.createElement('main')
    const onPage: number[] = []
    const onPane: number[] = []
    const stop = followOutlineScroll(page, (top) => {
      onPage.push(top)
    })
    followOutlineScroll(pane, (top) => {
      onPane.push(top)
    })
    expect(scrollOutlineTo(page, 120)).toBe(120)
    expect(page.scrollTop).toBe(120)
    stop()
    scrollOutlineTo(page, 40)
    expect(onPage).toEqual([120])
    expect(onPane).toEqual([])
  })

  it('has the windows on a scroller settle their rows, and only them, until they stop', () => {
    const page = document.createElement('main')
    const pane = document.createElement('main')
    const settled: string[] = []
    const stop = followOutlineScroll(
      page,
      () => {},
      () => settled.push('page'),
    )
    followOutlineScroll(
      pane,
      () => {},
      () => settled.push('pane'),
    )
    settleOutline(page)
    stop()
    settleOutline(page)
    expect(settled).toEqual(['page'])
  })
})

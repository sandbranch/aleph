// A numbered list's numbers (docs/plans/numbered-rows.md): each row's place in
// what the list shows, again from 1 under a group's head, from its index in a
// long list held in part, and carried on from the row the list is under.

import { describe, expect, it } from 'vitest'
import type { Block, BlockView, BlockWithPlacement } from '@aleph/shared'
import { NO_VIEW, numberRule } from '@aleph/shared'
import type { HeldList } from './held-list.js'
import { listNumbers, numbersOffered, numberText, placesDigits, placesOf, placesOfPart } from './row-number.js'
import type { ViewEntry } from './view-rows.js'

function row(id: string, extra: Partial<BlockWithPlacement> = {}): BlockWithPlacement {
  return { block: { id } as Block, placement: { id } as BlockWithPlacement['placement'], placementCount: 1, referenceCount: 0, tags: [], ...extra }
}

const entry = (id: string, index: number): ViewEntry => ({ kind: 'row', item: row(id), index })
const heading = (id: string, index: number): ViewEntry => ({
  kind: 'row',
  item: row(id, { facts: { children: 1 } as NonNullable<BlockWithPlacement['facts']> }),
  index,
})
const head = (key: string): ViewEntry => ({ kind: 'group', group: { key, label: key, nodeId: null } })

const listed = (kind: string | null, view: Partial<BlockView>) => ({ kind: kind as Block['kind'], view: { ...NO_VIEW, ...view } })

describe("a list's numbers", () => {
  it('counts the rows in the order shown, again from 1 under each head', () => {
    expect([...placesOf([entry('b', 1), entry('a', 0)])]).toEqual([
      ['b', 1],
      ['a', 2],
    ])
    expect([...placesOf([head('x'), entry('a', 0), entry('b', 1), head('y'), entry('c', 2)])]).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 1],
    ])
  })

  it('takes a long list’s numbers from its index, a window far down included', () => {
    const rows = [row('a'), row('b'), row('y'), row('z')]
    const held: HeldList = {
      rows,
      runs: [
        [0, 2],
        [5000, 2],
      ],
      length: 6000,
    }
    const places = placesOfPart(held, [], 0)
    expect(['a', 'b', 'y', 'z'].map((id) => places.get(id))).toEqual([1, 2, 5001, 5002])
    expect(placesDigits([], held, 0)).toBe(4)
  })

  it('counts the drawn rows first, and the held rows past them', () => {
    const held: HeldList = { rows: [row('a')], runs: [[0, 1]], length: 900 }
    const places = placesOfPart(held, [entry('drawn', 0), entry('a', 0)], 1)
    expect([places.get('drawn'), places.get('a')]).toEqual([1, 2])
  })

  it('counts a long grouped list from the group a window starts in, a row made there included', () => {
    const inGroup = (id: string, groupAt: number) => row(id, { view: { rank: 700 + groupAt, group: null, sorted: false, groupAt } })
    const headed = row('h', { view: { rank: 703, group: null, sorted: false, headed: true, groupAt: 0 } })
    const rows = [inGroup('a', 40), row('made'), inGroup('b', 41), headed]
    const places = placesOfPart({ rows, runs: [[700, 4]], length: 2000 }, [], 0)
    expect(['a', 'made', 'b', 'h'].map((id) => places.get(id))).toEqual([41, 42, 42, 1])
  })

  it('carries on from the row above, and starts at 1 where nothing is carried', () => {
    expect(numberText('2', 1)).toBe('2.1')
    expect(numberText('2.1', 10)).toBe('2.1.10')
    expect(numberText(null, 3)).toBe('3')
  })

  it('numbers by the list’s own view, or carries on; a search’s results only by its own; none as tabs, cards or a search read as a document', () => {
    expect(numberRule(listed(null, {}), null)).toEqual({ inherit: true, own: false, headings: false })
    expect(numberRule(listed(null, { numbered: true }), null)).toEqual({ inherit: true, own: true, headings: false })
    expect(numberRule(listed('search', { numbered: true }), null)).toEqual({ inherit: false, own: true, headings: false })
    expect(numberRule(listed('search', {}), null)).toEqual({ inherit: false, own: false, headings: false })
    expect(numberRule(listed(null, { numbered: true, layout: 'tabs' }), null)).toBeNull()
    expect(numberRule(listed(null, { numbered: true, layout: 'cards' }), null)).toBeNull()
    expect(numberRule(listed(null, { numbered: true }), { search: false })).toEqual({ inherit: true, own: true, headings: true })
    expect(numberRule(listed('search', { numbered: true }), { search: true })).toBeNull()
  })

  it('counts a document’s headings alone, among headings, again from 1 under a group’s head', () => {
    expect([...placesOf([entry('para', 0), heading('a', 1), entry('p', 2), heading('b', 3)], true)]).toEqual([
      ['a', 1],
      ['b', 2],
    ])
    expect([...placesOf([head('x'), heading('a', 0), head('y'), entry('p', 1), heading('b', 2)], true)]).toEqual([
      ['a', 1],
      ['b', 1],
    ])
  })

  it('counts a long document’s headings from those before each window’s first row, a row gaining one counted at once', () => {
    const at = (id: string, headingAt: number | undefined, children = 0) =>
      row(id, { facts: { children } as NonNullable<BlockWithPlacement['facts']>, ...(headingAt === undefined ? {} : { headingAt }) })
    const rows = [at('a', 0, 1), at('b', 1), at('far', 40), at('made', undefined, 2), at('after', 41, 1)]
    const held: HeldList = {
      rows,
      runs: [
        [0, 2],
        [5000, 3],
      ],
      length: 6000,
    }
    const list = listNumbers({ inherit: true, own: true, headings: true }, null, [], held, 0)
    expect([...(list?.places() ?? [])]).toEqual([
      ['a', 1],
      ['made', 41],
      ['after', 42],
    ])
  })

  it('works its places out only when a number is drawn', () => {
    const entries = [entry('a', 0)]
    const list = listNumbers({ inherit: true, own: false, headings: false }, 'p', entries, null, 0)
    expect(list?.digits).toBe(1)
    expect(list?.places().get('a')).toBe(1)
    expect(listNumbers(null, 'p', entries, null, 0)).toBeNull()
  })
})

describe('where numbers are offered', () => {
  it('is the outline and a document: View… and the chip say nothing where no row can show one', () => {
    const laid = (layout: BlockView['layout']): BlockView => ({ ...NO_VIEW, numbered: true, ...(layout === undefined ? {} : { layout }) })
    expect(numbersOffered(laid(undefined), false)).toBe(true)
    expect(numbersOffered(laid('document'), false)).toBe(true)
    expect(numbersOffered(laid('tabs'), false)).toBe(false)
    expect(numbersOffered(laid('cards'), false)).toBe(false)
    // A search's results read as a document are paragraphs, none numbered.
    expect(numbersOffered(laid('document'), true)).toBe(false)
  })
})

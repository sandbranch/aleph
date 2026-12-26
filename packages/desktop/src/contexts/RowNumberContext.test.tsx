// A list's numbers as its rows read them (docs/plans/numbered-rows.md): the
// list works them out once and puts each row in a provider of its number,
// with no component of its own a row (#2028). A list without numbers hands
// out none, and its rows never show the number of the row they are drawn
// under; a list under a numbered row carries its number on; and a number
// keeps its object while its text stays, so a row's number draws again only
// when it changes.

import { describe, expect, it } from 'vitest'
import { render, renderHook } from '@testing-library/react'
import type { Block, BlockWithPlacement } from '@aleph/shared'
import { listNumbers } from '../lib/row-number.js'
import type { ViewEntry } from '../lib/view-rows.js'
import { NumberedRows, numbered, useListNumbers, useRowNumber } from './RowNumberContext.js'

function row(id: string): BlockWithPlacement {
  return { block: { id } as Block, placement: { id } as BlockWithPlacement['placement'], placementCount: 1, referenceCount: 0, tags: [] }
}
const entries = (...ids: string[]): ViewEntry[] => ids.map((id, index) => ({ kind: 'row', item: row(id), index }))
const OWN = { inherit: true, own: true, headings: false }
const CARRIED = { inherit: true, own: false, headings: false }

/** What a row's `RowNumber` reads: its own number, or nothing. */
function Shown({ id }: { id: string }) {
  return <span data-row={id}>{useRowNumber(id)?.text ?? '-'}</span>
}

const shown = (container: HTMLElement, id: string) => container.querySelector(`[data-row="${id}"]`)?.textContent

describe('a list’s numbers', () => {
  it('hands out none in a list without numbers, and never the number of the row it is drawn under', () => {
    const { container } = render(
      numbered(
        { placementId: 'above', text: '3', width: 1 },
        <>
          <Shown id="above" />
          <NumberedRows list={null} rows={[{ key: 'a', placementId: 'a', row: () => <Shown id="above" /> }]} />
        </>,
      ),
    )
    // The row's own provider holds nothing, so even a reader naming the row above finds no number.
    expect(container.querySelectorAll('[data-row="above"]')[0]?.textContent).toBe('3')
    expect(container.querySelectorAll('[data-row="above"]')[1]?.textContent).toBe('-')
  })

  it('numbers each row of a numbered list, and a list under a numbered row carries its number on', () => {
    const outer = listNumbers(OWN, null, entries('a', 'b'), null, 0)
    const inner = listNumbers(CARRIED, 'b', entries('c', 'd'), null, 0)
    const { container } = render(
      <NumberedRows
        list={outer}
        rows={[
          { key: 'a', placementId: 'a', row: () => <Shown id="a" /> },
          {
            key: 'b',
            placementId: 'b',
            row: () => (
              <>
                <Shown id="b" />
                <NumberedRows
                  list={inner}
                  rows={[
                    { key: 'c', placementId: 'c', row: () => <Shown id="c" /> },
                    { key: 'd', placementId: 'd', row: () => <Shown id="d" /> },
                  ]}
                />
              </>
            ),
          },
        ]}
      />,
    )
    expect(['a', 'b', 'c', 'd'].map((id) => shown(container, id))).toEqual(['1', '2', '2.1', '2.2'])
  })

  it('carries nothing on under a row without a number, where the list numbers only what it carries on', () => {
    const inner = listNumbers(CARRIED, 'b', entries('c'), null, 0)
    const drawn: boolean[] = []
    const { container } = render(
      numbered(
        null,
        <NumberedRows
          list={inner}
          rows={[
            {
              key: 'c',
              placementId: 'c',
              row: (counts) => {
                drawn.push(counts)
                return <Shown id="c" />
              },
            },
          ]}
        />,
      ),
    )
    expect(shown(container, 'c')).toBe('-')
    // So its row mounts no number of its own: the list says it numbers nothing.
    expect(drawn).toEqual([false])
  })

  it('says a list numbers its rows by its own rule, or under a numbered row it carries on from', () => {
    const counts = (list: ReturnType<typeof listNumbers>, above: { placementId: string; text: string; width: number } | null) =>
      renderHook(() => useListNumbers(list).counts, { wrapper: ({ children }) => numbered(above, children) }).result.current
    expect(counts(null, null)).toBe(false)
    expect(counts(listNumbers(OWN, null, entries('a'), null, 0), null)).toBe(true)
    expect(counts(listNumbers(CARRIED, 'b', entries('c'), null, 0), null)).toBe(false)
    expect(counts(listNumbers(CARRIED, 'b', entries('c'), null, 0), { placementId: 'b', text: '2', width: 1 })).toBe(true)
  })

  it('keeps a number’s object while its text and width stay, and makes a new one when it changes', () => {
    const { result, rerender } = renderHook(({ ids }) => useListNumbers(listNumbers(OWN, null, entries(...ids), null, 0)).of, {
      initialProps: { ids: ['a', 'b'] },
    })
    const first = result.current('b')
    // Drawn again with the same rows, as a list is at each change elsewhere.
    rerender({ ids: ['a', 'b'] })
    expect(result.current('b')).toBe(first)
    // A row added above it: its number moves on.
    rerender({ ids: ['new', 'a', 'b'] })
    expect(result.current('b')).toEqual({ placementId: 'b', text: '3', width: 1 })
    expect(result.current('b')).not.toBe(first)
  })
})

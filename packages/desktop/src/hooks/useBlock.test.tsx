// A block a page opened with stays on screen (backlog #1943). A page reads its
// block ahead and several hooks ask for it at once, each with a read of its
// own still to come: the first answer must not take the block from the others.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { present, type Block } from '@aleph/shared'
import { DataVersionProvider } from '../contexts/DataVersion.js'
import { primeBlock, useBlock } from './useBlock.js'
import { setHistoryScope } from '../lib/history-scope.js'

/** The reads asked for, each answered when the test says. */
const reads = vi.hoisted(() => [] as Array<{ id: string; answer: () => void }>)

vi.mock('../services/local-data-service.js', () => {
  const read = {
    getBlock: (id: string) =>
      new Promise((resolve) =>
        reads.push({
          id,
          answer: () => {
            resolve({ id, content: id })
          },
        }),
      ),
  }
  return { localDataService: read, rawLocalDataService: read }
})

afterEach(() => {
  reads.length = 0
})

const answer = async (index: number) => {
  await act(async () => {
    present(reads[index]).answer()
    await Promise.resolve()
  })
}

describe('a block read ahead of its page', () => {
  it('stays with every reader when another reader’s read answers first', async () => {
    const shown: Record<string, Array<string | undefined>> = { first: [], second: [] }
    function Reader({ name, id }: { name: 'first' | 'second'; id: string; tick: number }) {
      const { block } = useBlock(id)
      present(shown[name]).push(block?.id)
      return null
    }
    const page = (id: string, tick: number) => (
      <DataVersionProvider>
        <Reader name="first" id={id} tick={tick} />
        <Reader name="second" id={id} tick={tick} />
      </DataVersionProvider>
    )
    const view = render(page('home', 0))
    await answer(0)
    await answer(1)

    primeBlock({ id: 'search', content: 'search' } as Block, 0)
    view.rerender(page('search', 0))
    expect([shown['first']?.at(-1), shown['second']?.at(-1)]).toEqual(['search', 'search'])

    // The first reader's read answers; the second's is still out when the page draws again.
    const before = present(shown['second']).length
    await answer(2)
    view.rerender(page('search', 1))
    expect(present(shown['second']).slice(before)).not.toContain('home')
    expect(shown['second']?.at(-1)).toBe('search')
  })

  it('is refused in another version of history', () => {
    setHistoryScope('v1')
    primeBlock({ id: 'past', content: 'past' } as Block, 0)
    setHistoryScope(null)
    let shown: Block | null = null
    function Reader() {
      shown = useBlock('past').block
      return null
    }
    render(
      <DataVersionProvider>
        <Reader />
      </DataVersionProvider>,
    )
    expect(shown).toBeNull()
  })
})

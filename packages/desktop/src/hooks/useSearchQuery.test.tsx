// A search node's query, when its read fails (backlog #1369): the failure is
// logged with the node it was reading, the hook stops counting as loading,
// and it keeps the query it showed for that node, never another node's.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { SearchQuery } from '@aleph/shared'
import { DataVersionProvider, useDataVersion } from '../contexts/DataVersion.js'
import { primeSearchQuery, useSearchQuery } from './useSearchQuery.js'
import { setHistoryScope } from '../lib/history-scope.js'

const { getQuery } = vi.hoisted(() => ({ getQuery: vi.fn<(blockId: string) => Promise<SearchQuery | null>>() }))

vi.mock('../services/local-data-service.js', () => ({
  localDataService: { getSearchQuery: getQuery },
}))

const wrapper = ({ children }: { children: ReactNode }) => <DataVersionProvider>{children}</DataVersionProvider>
const ONE: SearchQuery = { filter: null, limit: 50 }

function renderQuery(blockId: string) {
  return renderHook((props: { blockId: string }) => ({ q: useSearchQuery(props.blockId), bump: useDataVersion().bump }), { wrapper, initialProps: { blockId } })
}

let logged: MockInstance
beforeEach(() => {
  getQuery.mockReset()
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  logged.mockRestore()
})

describe('useSearchQuery, when its read fails', () => {
  it('logs the node it was reading and stops loading', async () => {
    getQuery.mockRejectedValue(new Error('no answer'))
    const { result } = renderQuery('search-1')
    await waitFor(() => {
      expect(result.current.q.loading).toBe(false)
    })
    expect(result.current.q.query).toBeNull()
    expect(logged).toHaveBeenCalledWith('[search] reading the query of search-1 failed', expect.any(Error))
  })

  it('keeps the query it showed for the same node', async () => {
    getQuery.mockResolvedValueOnce(ONE)
    const { result } = renderQuery('search-1')
    await waitFor(() => {
      expect(result.current.q.query).toEqual(ONE)
    })
    getQuery.mockRejectedValueOnce(new Error('no answer'))
    act(() => {
      result.current.bump(['search:search-1'])
    })
    await waitFor(() => {
      expect(logged).toHaveBeenCalled()
    })
    await waitFor(() => {
      expect(result.current.q.loading).toBe(false)
    })
    expect(result.current.q.query).toEqual(ONE)
  })

  it('is unread, never the node before’s query, from the render that asks for another node', async () => {
    getQuery.mockResolvedValueOnce(ONE)
    const seen: Array<{ query: SearchQuery | null; loading: boolean }> = []
    const { rerender } = renderHook(
      (props: { blockId: string }) => {
        const q = useSearchQuery(props.blockId)
        seen.push(q)
        return q
      },
      { wrapper, initialProps: { blockId: 'search-1' } },
    )
    await waitFor(() => {
      expect(seen.at(-1)?.query).toEqual(ONE)
    })
    // A node of its own: its read never answers, and a read in flight is shared.
    getQuery.mockReturnValueOnce(new Promise(() => {}))
    const before = seen.length
    rerender({ blockId: 'search-unanswered' })
    expect(seen.slice(before)).not.toHaveLength(0)
    for (const q of seen.slice(before)) expect(q).toEqual({ query: null, loading: true })
  })

  it('shows no query rather than the node before', async () => {
    getQuery.mockResolvedValueOnce(ONE)
    const { result, rerender } = renderQuery('search-1')
    await waitFor(() => {
      expect(result.current.q.query).toEqual(ONE)
    })
    getQuery.mockRejectedValueOnce(new Error('no answer'))
    rerender({ blockId: 'search-2' })
    await waitFor(() => {
      expect(logged).toHaveBeenCalledWith('[search] reading the query of search-2 failed', expect.any(Error))
    })
    await waitFor(() => {
      expect(result.current.q.loading).toBe(false)
    })
    expect(result.current.q.query).toBeNull()
  })
})

// A node on screen twice at once, a pin in the sidebar that is also a row of
// the page a launch reopens, reads its query once (backlog #1637).
describe('useSearchQuery, for a node on screen twice', () => {
  function twoRows() {
    return renderHook(() => ({ pin: useSearchQuery('search-1'), row: useSearchQuery('search-1'), bump: useDataVersion().bump }), { wrapper })
  }

  it('reads the query once while the first read waits for its answer', async () => {
    let answer: (q: SearchQuery) => void = () => {}
    getQuery.mockResolvedValue(ONE).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const { result } = twoRows()
    await act(async () => {
      answer(ONE)
    })
    await waitFor(() => {
      expect(result.current.row.query).toEqual(ONE)
    })
    expect(result.current.pin.query).toEqual(ONE)
    expect(getQuery).toHaveBeenCalledTimes(1)
  })

  it('reads it again once the query changed, for both rows', async () => {
    const TWO: SearchQuery = { filter: null, limit: 10 }
    // The first read answers last, with the query from before the change.
    let late: (q: SearchQuery) => void = () => {}
    getQuery.mockResolvedValue(TWO).mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve
      }),
    )
    const { result } = twoRows()
    act(() => {
      result.current.bump(['search:search-1'])
    })
    await waitFor(() => {
      expect(result.current.row.query).toEqual(TWO)
    })
    expect(result.current.pin.query).toEqual(TWO)
    expect(getQuery).toHaveBeenCalledTimes(2)
    await act(async () => {
      late(ONE)
    })
    expect(result.current.row.query).toEqual(TWO)
    expect(result.current.pin.query).toEqual(TWO)
  })
})

describe('a query read ahead of its page', () => {
  it('is refused in another version of history', () => {
    getQuery.mockReturnValue(new Promise(() => {}))
    setHistoryScope('v1')
    primeSearchQuery('search-past', ONE, 0)
    setHistoryScope(null)
    const { result } = renderQuery('search-past')
    expect(result.current.q.query).toBeNull()
  })
})

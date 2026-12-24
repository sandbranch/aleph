// When a search node reads its results again (docs/plans/live-search-results.md,
// docs/plans/ea8-search-kept-current.md).
//
// The main process keeps them as the writes come, and names the node in the
// change set that changed them: the node reads again then (`search:<id>`),
// open or collapsed, and for no other write. A node on screen twice shares
// one read (TASKS.md, Search, your answer of 2026-10-13). Reads are shared
// across the module, so each test names a node of its own.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { BlockWithPlacement, SearchQuery } from '@aleph/shared'
import { DataVersionProvider, OWN_PAUSE_MS, useDataVersion } from '../contexts/DataVersion.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { GRAPH_CHANGED_TOPIC, GRAPH_SETTLED_TOPIC } from '../services/data-version-bridge.js'
import { localDataService } from '../services/local-data-service.js'
import { mockedMethod } from '../../test-support/mocked-method.js'
import { readSearchAhead, searchRunAt, useSearchResults } from './useSearchResults.js'

vi.mock('../services/local-data-service.js', () => ({
  localDataService: {
    executeSearchQuery: vi.fn(async () => []),
    getBlockRow: vi.fn(async () => null),
  },
}))

const execute = mockedMethod(localDataService, 'executeSearchQuery')
const QUERY: SearchQuery = { filter: { kind: 'all', children: [{ kind: 'task', state: 'todo' }] } }

const resultRow = (id: string, content = id): BlockWithPlacement => ({
  block: { id, content, type: null, kind: null, createdAt: 0, updatedAt: 0 },
  placement: { id: `p-${id}`, blockId: id, parentId: null, position: id, createdAt: 0 },
  placementCount: 1,
  referenceCount: 0,
})
const idsOf = (rows: BlockWithPlacement[]) => rows.map((r) => r.block.id)

const wrapper = ({ children }: { children: ReactNode }) => <DataVersionProvider>{children}</DataVersionProvider>

function renderSearch(id: string, query: SearchQuery | null = QUERY) {
  return renderHook(
    () => ({
      results: useSearchResults(id, query),
      bump: useDataVersion().bump,
    }),
    { wrapper },
  )
}

beforeEach(() => {
  execute.mockClear()
  vi.useRealTimers()
})

describe('useSearchResults', () => {
  it('reads again where a change set names the node', async () => {
    const { result } = renderSearch('named')
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1)
    })
    act(() => {
      result.current.bump(['search:named'])
    })
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2)
    })
  })

  it('reads nothing for a write that names another node, or none', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { result } = renderSearch('unnamed')
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1)
    })
    act(() => {
      result.current.bump([GRAPH_CHANGED_TOPIC, 'search:another'])
    })
    act(() => {
      result.current.bump([GRAPH_SETTLED_TOPIC])
    })
    // Past the pause a landing waits for, which would read the node again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OWN_PAUSE_MS + 1)
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('reads a node on screen twice once per naming', async () => {
    const { result } = renderHook(
      () => ({
        pin: useSearchResults('twice', QUERY),
        row: useSearchResults('twice', QUERY),
        bump: useDataVersion().bump,
      }),
      { wrapper },
    )
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(1)
    })
    act(() => {
      result.current.bump(['search:twice'])
    })
    await waitFor(() => {
      expect(execute).toHaveBeenCalledTimes(2)
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(execute).toHaveBeenCalledTimes(2)
  })

  // Every row on screen draws again on the travel topic (`BlockRowShell`):
  // typing in a row a search node lists drew them all at its save, about 65
  // rows in the catalogue's "type a formula" (FX3 step 9).
  it('lets the rows travel when a row came, went or moved, and not for a row changed in place', async () => {
    execute.mockResolvedValueOnce([resultRow('a'), resultRow('b')])
    const { result } = renderHook(() => ({ results: useSearchResults('travels', QUERY), bump: useDataVersion().bump, travel: useRowTravel() }), { wrapper })
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['a', 'b'])
    })
    const before = result.current.travel
    execute.mockResolvedValueOnce([resultRow('a', 'a, typed'), resultRow('b')])
    act(() => {
      result.current.bump(['search:travels'])
    })
    await waitFor(() => {
      expect(result.current.results.items.map((r) => r.block.content)).toEqual(['a, typed', 'b'])
    })
    expect(result.current.travel).toBe(before)
    execute.mockResolvedValueOnce([resultRow('b'), resultRow('a', 'a, typed')])
    act(() => {
      result.current.bump(['search:travels'])
    })
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['b', 'a'])
    })
    expect(result.current.travel).toBe(before + 1)
  })

  it('never reads for a row that is not a search node', async () => {
    const { result } = renderSearch('plain', null)
    act(() => {
      result.current.bump(['search:plain', GRAPH_CHANGED_TOPIC])
    })
    await new Promise((r) => setTimeout(r, 20))
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('a search node read ahead of its page', () => {
  it('shows the rows in the first render of the page, and the page takes that run as its own', async () => {
    execute.mockResolvedValueOnce([resultRow('a'), resultRow('b')])
    const ahead = await readSearchAhead('ahead', QUERY, searchRunAt(0, null))
    expect(idsOf(ahead)).toEqual(['a', 'b'])
    const { result } = renderSearch('ahead')
    expect(idsOf(result.current.results.items)).toEqual(['a', 'b'])
    expect(result.current.results.loading).toBe(false)
    await waitFor(() => {
      expect(result.current.results.items).toHaveLength(2)
    })
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('shows nothing from a run read at another naming', async () => {
    execute.mockResolvedValueOnce([resultRow('stale')])
    await readSearchAhead('ahead-other', QUERY, searchRunAt(7, null))
    execute.mockResolvedValueOnce([resultRow('fresh')])
    const { result } = renderSearch('ahead-other')
    expect(result.current.results.items).toEqual([])
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['fresh'])
    })
    expect(execute).toHaveBeenCalledTimes(2)
  })
})

describe('a row that stops matching under the hand working on it', () => {
  const getRow = vi.spyOn(localDataService, 'getBlockRow')

  function renderHeld(id: string) {
    const inside = document.createElement('div')
    const field = document.createElement('input')
    inside.append(field)
    document.body.append(inside)
    field.focus()
    const holdWithin = { current: inside }
    const hook = renderHook(
      () => ({
        results: useSearchResults(id, QUERY, { holdWithin }),
        bump: useDataVersion().bump,
      }),
      { wrapper },
    )
    return { ...hook, inside }
  }

  it('stays where it was, shown as it is now, and leaves at the next press outside', async () => {
    execute.mockResolvedValueOnce([resultRow('a'), resultRow('b'), resultRow('c')])
    const { result, inside } = renderHeld('held')
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['a', 'b', 'c'])
    })
    execute.mockResolvedValueOnce([resultRow('a'), resultRow('c')])
    getRow.mockResolvedValueOnce(resultRow('b', 'b, ticked'))
    act(() => {
      result.current.bump(['search:held'])
    })
    await waitFor(() => {
      expect(result.current.results.items.map((r) => r.block.content)).toEqual(['a', 'b, ticked', 'c'])
    })
    expect(getRow).toHaveBeenCalledWith('b')
    // The release reads the run the change set started, shared for a moment.
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['a', 'c'])
    })
    inside.remove()
  })

  it('drops a row whose node is gone from the index', async () => {
    execute.mockResolvedValueOnce([resultRow('a'), resultRow('b')])
    const { result, inside } = renderHeld('held-gone')
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['a', 'b'])
    })
    execute.mockResolvedValueOnce([resultRow('a')])
    getRow.mockResolvedValueOnce(null)
    act(() => {
      result.current.bump(['search:held-gone'])
    })
    await waitFor(() => {
      expect(getRow).toHaveBeenCalledWith('b')
    })
    await waitFor(() => {
      expect(idsOf(result.current.results.items)).toEqual(['a'])
    })
    inside.remove()
  })
})

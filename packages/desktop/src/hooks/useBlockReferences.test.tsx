// A References panel refreshes in place.
//
// Every change set that names the block (a link to it, a place of it, an
// entry's block changed; EA6) refetches the panel. It used to blank itself
// first, and the section, which renders nothing while it loads, unmounted
// with its collapse state: a row opened in the panel folded again at the
// first edit made inside it.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { present, type BlockReferences, type UnlinkedMentions } from '@aleph/shared'
import { DataVersionProvider, useDataVersion } from '../contexts/DataVersion.js'
import { useRowTravel } from '../contexts/RowTravel.js'
import { localDataService } from '../services/local-data-service.js'
import { mockedMethod } from '../../test-support/mocked-method.js'
import { preloadBlockReferences, useBlockReferences } from './useBlockReferences.js'

/** What the change sets named since the last read, as a test sets it. */
const named = vi.hoisted(() => ({ since: { ids: [] as string[], all: true } }))

vi.mock('../services/local-data-service.js', () => ({
  localDataService: {
    getBlockReferences: vi.fn(),
    getUnlinkedMentions: vi.fn(),
    mentionsUnlinked: vi.fn(),
  },
}))

vi.mock('../services/graph-changes.js', () => ({
  trackNamed: () => ({ take: () => named.since, stop: () => {} }),
}))

const getRefs = mockedMethod(localDataService, 'getBlockReferences')
const getUnlinked = mockedMethod(localDataService, 'getUnlinkedMentions')
const mentions = mockedMethod(localDataService, 'mentionsUnlinked')

function refs(mentionedInTotal: number): BlockReferences {
  return {
    mentionedIn: [],
    mentionedInTotal,
    clonedIn: [],
    clonedInTotal: 0,
    appearsAsProperty: [],
    usedByTags: [],
    heldBy: [],
    extendedBy: [],
    clippings: [],
    clipDocument: null,
    clippedFrom: [],
    otherClippings: [],
  }
}
const NO_UNLINKED: UnlinkedMentions = { entries: [], total: 0 }

const wrapper = ({ children }: { children: ReactNode }) => <DataVersionProvider>{children}</DataVersionProvider>

function renderRefs(blockId = 'node-1') {
  // Every state the hook renders with, so a blank frame between two can't hide.
  const seen: Array<{ loading: boolean; hasRefs: boolean; hasUnlinked: boolean }> = []
  const hook = renderHook(
    (props: { blockId: string }) => {
      const r = useBlockReferences(props.blockId, 'parent-1')
      seen.push({ loading: r.loading, hasRefs: r.references !== null, hasUnlinked: r.unlinkedMentions !== null })
      return { r, bump: useDataVersion().bump, travel: useRowTravel() }
    },
    { wrapper, initialProps: { blockId } },
  )
  return { ...hook, seen }
}

beforeEach(() => {
  named.since = { ids: [], all: true }
  mentions.mockReset()
  getRefs.mockReset()
  getUnlinked.mockReset()
  getRefs.mockResolvedValue(refs(1))
  getUnlinked.mockResolvedValue(NO_UNLINKED)
})

describe('useBlockReferences', () => {
  it('reads unlinked mentions again at a pause only when a block the writes named could be one (EA9)', async () => {
    const { result } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(1) })
    getUnlinked.mockClear()
    const pause = async (since: { ids: string[]; all: boolean }) => {
      named.since = since
      act(() => { result.current.bump(['graph-settled']) })
      await act(async () => {})
    }
    // Nothing named.
    await pause({ ids: [], all: false })
    expect(getUnlinked).not.toHaveBeenCalled()
    // A block that is no mention: asked about, not read.
    mentions.mockResolvedValue(false)
    await pause({ ids: ['other'], all: false })
    expect(mentions).toHaveBeenCalledWith('node-1', ['other'])
    expect(getUnlinked).not.toHaveBeenCalled()
    // One that is.
    mentions.mockResolvedValue(true)
    await pause({ ids: ['mention'], all: false })
    await waitFor(() => { expect(getUnlinked).toHaveBeenCalledTimes(1) })
    // A reload names everything.
    mentions.mockClear()
    await pause({ ids: [], all: true })
    await waitFor(() => { expect(getUnlinked).toHaveBeenCalledTimes(2) })
    expect(mentions).not.toHaveBeenCalled()
  })

  it('shows the other lists when Unlinked mentions are late, and lands them when they come (EA15b part 10)', async () => {
    const entry = {
      block: { id: 'u', content: 'went to Porto', type: null, kind: null, createdAt: 1, updatedAt: 1 },
      placement: { id: 'p-u', blockId: 'u', parentId: 'day', position: 'a0', createdAt: 1, isReference: false },
      placementCount: 1,
      referenceCount: 1,
      ancestors: [],
    }
    let answer: (unlinked: UnlinkedMentions) => void = () => {}
    getUnlinked.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { result, seen } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(1) }, { timeout: 2_000 })
    expect(result.current.r.loading).toBe(false)
    expect(result.current.r.unlinkedMentions).toBeNull()
    act(() => { answer({ entries: [entry] as UnlinkedMentions['entries'], total: 1 }) })
    await waitFor(() => { expect(result.current.r.unlinkedMentions?.total).toBe(1) })
    // The lists shown stay as they were while they came.
    expect(seen.filter((s) => s.hasRefs).every((s) => !s.loading)).toBe(true)
  })

  it('lands Unlinked mentions with the other lists when they come within the wait', async () => {
    getUnlinked.mockReturnValue(new Promise((resolve) => setTimeout(() => { resolve({ entries: [], total: 7 }) }, 20)))
    const { result, seen } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(1) })
    expect(result.current.r.unlinkedMentions?.total).toBe(7)
    // No frame shows the other lists without them.
    expect(seen.filter((s) => s.hasRefs).every((s) => s.hasUnlinked)).toBe(true)
  })

  it('keeps the panel on screen while a landing refetches it', async () => {
    const { result, seen } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(1) })
    const settled = seen.length

    getRefs.mockResolvedValue(refs(2))
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(2) })

    expect(seen.slice(settled).every((s) => s.hasRefs && !s.loading)).toBe(true)
  })

  it('keeps the lists it shows when a refetch finds them as they were, and no row travels', async () => {
    const { result } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(1) })
    const before = result.current.r
    const travel = result.current.travel

    getRefs.mockClear()
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(getRefs).toHaveBeenCalledTimes(1) })
    await act(async () => {})

    expect(result.current.r.references).toBe(before.references)
    expect(result.current.r.unlinkedMentions).toBe(before.unlinkedMentions)
    expect(result.current.r.propertyPages).toBe(before.propertyPages)
    expect(result.current.travel).toBe(travel)
  })

  it('keeps the object of every entry as it was when a refetch changes another', async () => {
    const entry = (id: string, content: string) => ({
      block: { id, content, type: null, kind: null, createdAt: 1, updatedAt: 1 },
      placement: { id: `p-${id}`, blockId: id, parentId: 'day', position: 'a0', createdAt: 1, isReference: false },
      placementCount: 1,
      referenceCount: 1,
      ancestors: [],
    })
    getRefs.mockResolvedValue({ ...refs(2), mentionedIn: [entry('a', 'one'), entry('b', 'two')] })
    const { result } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedIn).toHaveLength(2) })
    const before = present(result.current.r.references).mentionedIn

    getRefs.mockResolvedValue({ ...refs(2), mentionedIn: [entry('a', 'one'), entry('b', 'two, edited')] })
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(result.current.r.references?.mentionedIn[1]?.block.content).toBe('two, edited') })
    expect(present(result.current.r.references).mentionedIn[0]).toBe(before[0])
  })

  it('lands an entry changed in place with no row travel, and one that comes with it', async () => {
    const entry = (id: string, content: string) => ({
      block: { id, content, type: null, kind: null, createdAt: 1, updatedAt: 1 },
      placement: { id: `p-${id}`, blockId: id, parentId: 'day', position: 'a0', createdAt: 1, isReference: false },
      placementCount: 1,
      referenceCount: 1,
      ancestors: [],
    })
    getRefs.mockResolvedValue({ ...refs(2), mentionedIn: [entry('a', 'one'), entry('b', 'two')] })
    const { result } = renderRefs()
    await waitFor(() => { expect(result.current.r.references?.mentionedIn).toHaveLength(2) })
    const travel = result.current.travel

    // b's facts or text changed where it stands: no row moves.
    getRefs.mockResolvedValue({ ...refs(2), mentionedIn: [entry('a', 'one'), entry('b', 'two, edited')] })
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(result.current.r.references?.mentionedIn[1]?.block.content).toBe('two, edited') })
    expect(result.current.travel).toBe(travel)

    // c comes: the rows travel.
    getRefs.mockResolvedValue({ ...refs(3), mentionedIn: [entry('c', 'three'), entry('a', 'one'), entry('b', 'two, edited')] })
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(result.current.r.references?.mentionedIn).toHaveLength(3) })
    expect(result.current.travel).toBeGreaterThan(travel)
  })

  it('refetches the pages already loaded', async () => {
    const { result } = renderRefs()
    await waitFor(() => { expect(result.current.r.references).not.toBeNull() })
    await act(() => result.current.r.loadMoreMentions())

    getRefs.mockClear()
    act(() => { result.current.bump(['references:node-1']) })
    await waitFor(() => { expect(getRefs).toHaveBeenCalledTimes(1) })
    // (blockId, mentionsLimit, mentionsOffset, …)
    expect(getRefs.mock.calls[0]?.[1]).toBe(40)
    expect(getRefs.mock.calls[0]?.[2]).toBe(0)
  })

  it('starts over for another block', async () => {
    const { result, rerender } = renderRefs()
    await waitFor(() => { expect(result.current.r.references).not.toBeNull() })
    await act(() => result.current.r.loadMoreMentions())

    getRefs.mockClear()
    rerender({ blockId: 'node-2' })
    expect(result.current.r.references).toBeNull()
    await waitFor(() => { expect(result.current.r.references).not.toBeNull() })
    expect(getRefs.mock.calls[0]?.[0]).toBe('node-2')
    expect(getRefs.mock.calls[0]?.[1]).toBe(20)
  })

  it('drops a response for the block it has left', async () => {
    let resolveFirst: (r: BlockReferences) => void = () => {}
    getRefs.mockImplementationOnce(() => new Promise((res) => { resolveFirst = res }))
    const { result, rerender } = renderRefs()

    getRefs.mockResolvedValue(refs(7))
    rerender({ blockId: 'node-2' })
    await waitFor(() => { expect(result.current.r.references?.mentionedInTotal).toBe(7) })

    await act(async () => { resolveFirst(refs(1)) })
    expect(result.current.r.references?.mentionedInTotal).toBe(7)
  })
})

describe('References read ahead of their sections', () => {
  it('stay with every reader when another reader’s read answers first', async () => {
    await preloadBlockReferences('ahead', 'parent-1', () => 0)
    const asked: Array<() => void> = []
    getRefs.mockImplementation(
      () =>
        new Promise((resolve) =>
          asked.push(() => {
            resolve(refs(1))
          }),
        ),
    )
    const shown: Record<string, Array<number | undefined>> = { first: [], second: [] }
    function Reader({ name }: { name: 'first' | 'second'; tick: number }) {
      const { references } = useBlockReferences('ahead', 'parent-1')
      present(shown[name]).push(references?.mentionedInTotal)
      return null
    }
    const page = (tick: number) => (
      <DataVersionProvider>
        <Reader name="first" tick={tick} />
        <Reader name="second" tick={tick} />
      </DataVersionProvider>
    )
    const view = render(page(0))
    // The first reader's read answers; the second's is still out when the page draws again.
    await act(async () => {
      present(asked[0])()
      await Promise.resolve()
    })
    view.rerender(page(1))
    expect(asked.length).toBe(2)
    expect(shown['second']).not.toContain(undefined)
    expect([shown['first']?.at(-1), shown['second']?.at(-1)]).toEqual([1, 1])
  })
})

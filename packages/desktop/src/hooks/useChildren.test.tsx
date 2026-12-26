// A structural edit lands in one commit (docs/plans/u3a-one-commit-edits.md):
// a bump fetches the children lists it touches first, in one call, and hands
// them to their `useChildren` hooks together.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, renderHook, waitFor } from '@testing-library/react'
import { useEffect, useReducer, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { present, type BlockWithPlacement, type ChildrenWindowRead, type ListWindow } from '@aleph/shared'
import { DataVersionProvider, OWN_PAUSE_MS, childrenTopic, useDataVersion, useVersionReader, type PrimeOptions } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { mockedMethod } from '../../test-support/mocked-method.js'
import { blockRow } from '../../test-support/block-rows.js'
import { listIn } from '../../test-support/children-service-mock.js'
import { bridgeHear, resetHeard } from '../services/data-version-bridge.js'
import { useChildren } from './useChildren.js'

vi.mock('../services/local-data-service.js', async () => (await import('../../test-support/children-service-mock.js')).childrenServiceMock())

const getChildren = mockedMethod(localDataService, 'getChildren')

const row = (id: string): BlockWithPlacement => blockRow(id)
const ids = (items: BlockWithPlacement[]) => items.map((i) => i.block.id).join(',')

/** A list fetch the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

// What the store holds, per parent; the fetches read it when they run.
let store: Record<string, string[]>
const listOf = (key: string | null) => listIn(store, key, row)

beforeEach(() => {
  resetHeard()
  store = { a: ['x', 'y'], b: [] }
  getChildren.mockReset()
  getChildren.mockImplementation(async (id) => listOf(id))
  vi.useRealTimers()
})

describe('useChildren and the one-commit bump', () => {
  it('hands two lists over in one render', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const seen: string[] = []
    let bump: (t?: string[]) => void = () => {}
    function Probe() {
      const a = useChildren('a')
      const b = useChildren('b')
      bump = useDataVersion().bump
      seen.push(`${ids(a.items)}|${ids(b.items)}`)
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })

    // y moves from a to b.
    store = { a: ['x'], b: ['y'] }
    seen.length = 0
    await act(async () => { bump(['children:a', 'children:b']) })
    await waitFor(() => { expect(seen.at(-1)).toBe('x|y') })

    // Both lists in one call, then the lists of the rows new to the screen,
    // which mount in the same commit.
    expect(fetchLists.mock.calls.map((c) => c[0])).toEqual([['a', 'b'], ['x', 'y']])
    // Never y in both lists, or in neither.
    expect(seen.filter((s) => s === 'x,y|y' || s === 'x|')).toEqual([])
  })

  // A landing's stash lasts one task, and a key pressed right after it renders
  // ahead of any update an effect asked for: drawn from before the landing,
  // the list lost the row an Enter had just made (backlog #2021).
  it('keeps the rows a landing brought in a more urgent render right after it', async () => {
    const seen: string[] = []
    let bump: (t?: string[]) => void = () => {}
    let landing = false
    function Probe() {
      const a = useChildren('a')
      const [, again] = useReducer((n: number) => n + 1, 0)
      bump = useDataVersion().bump
      const shows = ids(a.items)
      seen.push(shows)
      useEffect(() => {
        if (shows !== 'x,new,y' || !landing) return
        landing = false
        queueMicrotask(() => {
          vi.advanceTimersByTime(1) // the task that lets the stash go
          flushSync(again)
          seen.push('drawn again')
        })
      }, [shows])
      return null
    }
    render(<DataVersionProvider fetchLists={async (parentIds) => parentIds.map(listOf)}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y') })

    store = { a: ['x', 'new', 'y'] }
    seen.length = 0
    landing = true
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Outside `act`, which would run the effects' updates with the landing.
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    try {
      bump(['children:a'])
      for (let i = 0; i < 50 && !seen.includes('drawn again'); i++) await Promise.resolve()
      expect(seen).toContain('drawn again')
      expect(seen.slice(seen.indexOf('x,new,y'))).not.toContain('x,y')
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('refreshes every mounted list on a refresh of everything, in one call', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const { result } = renderHook(
      () => ({ a: useChildren('a'), b: useChildren('b'), bump: useDataVersion().refreshEverything }),
      { wrapper: ({ children }: { children: ReactNode }) => <DataVersionProvider fetchLists={fetchLists}>{children}</DataVersionProvider> },
    )
    await waitFor(() => { expect(ids(result.current.a.items)).toBe('x,y') })
    getChildren.mockClear()

    store = { a: ['y'], b: ['x'] }
    await act(async () => { result.current.bump() })
    await waitFor(() => { expect(ids(result.current.b.items)).toBe('x') })

    expect([...present(fetchLists.mock.calls[0])[0]].sort()).toEqual(['a', 'b'])
    expect(fetchLists).toHaveBeenCalledTimes(2)
    expect(ids(result.current.a.items)).toBe('y')
    // The hooks read the bump's lists; none fetched its own.
    expect(getChildren).not.toHaveBeenCalled()
  })

  it("reads a change set's list only where it is on screen; one that mounts later reads for itself", async () => {
    // The Library's filing after a move: off screen, its 700 rows and their
    // rows four levels down were read once a move (2026-10-10).
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const wrapper = ({ children }: { children: ReactNode }) => <DataVersionProvider fetchLists={fetchLists} answered={() => 1}>{children}</DataVersionProvider>
    const { result } = renderHook(
      () => ({ a: useChildren('a'), bump: useDataVersion().bump }),
      { wrapper },
    )
    await waitFor(() => { expect(ids(result.current.a.items)).toBe('x,y') })
    getChildren.mockClear()

    store = { a: ['y'], b: ['x'], lib: ['l1', 'l2'] }
    act(() => { bridgeHear({ seq: 1, from: [], blocks: [], lists: ['a', 'lib'], places: [], tags: [], tagNames: [], fields: [], refs: [], queries: [], results: [], related: [], globals: [] }, true) })
    await act(async () => { result.current.bump() })
    await waitFor(() => { expect(ids(result.current.a.items)).toBe('y') })
    // Only the list on screen was fetched (and its new rows followed, as ever).
    expect(present(fetchLists.mock.calls[0])[0]).toEqual(['a'])
    expect(fetchLists.mock.calls.flatMap((c) => c[0])).not.toContain('lib')
    expect(getChildren).not.toHaveBeenCalled()

    // The Library mounts later and reads for itself.
    const lib = renderHook(() => useChildren('lib'), { wrapper })
    await waitFor(() => { expect(ids(lib.result.current.items)).toBe('l1,l2') })
    expect(getChildren).toHaveBeenCalledWith('lib')

    // A list an edit names, it opens: read on screen or not.
    await act(async () => { result.current.bump(['children:b']) })
    await waitFor(() => { expect(fetchLists.mock.calls.some((c) => c[0].includes('b'))).toBe(true) })
  })

  it('shows a row that appears with its children in the same render', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const seen: string[] = []
    let bump: (t?: string[]) => void = () => {}
    function Row({ id }: { id: string }) {
      const kids = useChildren(id)
      return <>{id}({ids(kids.items)})</>
    }
    function Probe() {
      const b = useChildren('b')
      bump = useDataVersion().bump
      return <>{b.items.map((r) => <Row key={r.block.id} id={r.block.id} />)}</>
    }
    const view = render(<DataVersionProvider fetchLists={fetchLists}><Probe /></DataVersionProvider>)
    const record = () => seen.push(view.container.textContent)
    const observer = new MutationObserver(record)
    observer.observe(view.container, { childList: true, subtree: true, characterData: true })

    // An undo brings back y, with its child z.
    store = { a: ['x'], b: ['y'], y: ['z'] }
    await act(async () => { bump(['children:b']) })
    await waitFor(() => { expect(view.container.textContent).toBe('y(z)') })
    observer.disconnect()
    expect(seen).not.toContain('y()')
  })

  it('makes a list that mounts during a bump wait for its rows', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const pending = deferred<BlockWithPlacement[][]>()
    const fetchLists = vi.fn(() => pending.promise)
    let bump: (t?: string[]) => void = () => {}
    const seen: string[] = []
    function List() {
      const b = useChildren('b')
      seen.push(ids(b.items))
      return null
    }
    function Probe({ open }: { open: boolean }) {
      bump = useDataVersion().bump
      return open ? <List /> : null
    }
    const view = render(<DataVersionProvider fetchLists={fetchLists}><Probe open={false} /></DataVersionProvider>)

    store = { a: ['x'], b: ['y'] }
    act(() => { bump(['children:a', 'children:b']) })
    // A host opens while the lists are on their way (Tab into a collapsed row).
    view.rerender(<DataVersionProvider fetchLists={fetchLists}><Probe open /></DataVersionProvider>)
    // Past the pause a landing waits for, which would read the list alone.
    await act(async () => { await vi.advanceTimersByTimeAsync(OWN_PAUSE_MS + 1) })
    expect(getChildren).not.toHaveBeenCalledWith('b')

    await act(async () => { pending.resolve([listOf('a'), listOf('b')]) })
    await waitFor(() => { expect(seen.at(-1)).toBe('y') })
    expect(getChildren).not.toHaveBeenCalledWith('b')
  })

  it("doesn't read a list left by a bump at a later mount", async () => {
    const pending = deferred<BlockWithPlacement[][]>()
    const fetchLists = vi.fn(() => pending.promise)
    let bump: (t?: string[]) => void = () => {}
    let seen = ''
    function List() {
      seen = ids(useChildren('a').items)
      return null
    }
    function Probe({ open }: { open: boolean }) {
      bump = useDataVersion().bump
      return open ? <List /> : null
    }
    const view = render(<DataVersionProvider fetchLists={fetchLists}><Probe open /></DataVersionProvider>)
    await waitFor(() => { expect(seen).toBe('x,y') })

    act(() => { bump(['children:a']) })
    // The list goes before its rows arrive, and the bump's list is left unread.
    view.rerender(<DataVersionProvider fetchLists={fetchLists}><Probe open={false} /></DataVersionProvider>)
    await act(async () => { pending.resolve([[row('stale')]]) })
    await new Promise((r) => setTimeout(r, 10))

    // Changed since without a bump of the list (typing into a row does that).
    store = { a: ['fresh'] }
    view.rerender(<DataVersionProvider fetchLists={fetchLists}><Probe open /></DataVersionProvider>)
    await waitFor(() => { expect(seen).toBe('fresh') })
  })

  it('drops a fetch that a bump overtook', async () => {
    const first = deferred<BlockWithPlacement[]>()
    getChildren.mockImplementationOnce(() => first.promise)
    const fetchLists = vi.fn(async () => [[row('after')]])
    const { result } = renderHook(
      () => ({ a: useChildren('a'), bump: useDataVersion().bump }),
      { wrapper: ({ children }: { children: ReactNode }) => <DataVersionProvider fetchLists={fetchLists}>{children}</DataVersionProvider> },
    )
    await act(async () => { result.current.bump(['children:a']) })
    await waitFor(() => { expect(ids(result.current.a.items)).toBe('after') })

    // The mount's fetch, read before the write, answers last.
    await act(async () => { first.resolve([row('before')]) })
    expect(ids(result.current.a.items)).toBe('after')
  })

  it('opens a primed list full on its first render', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    let prime: (key: string, items: BlockWithPlacement[]) => void = () => {}
    const seen: string[] = []
    function List() {
      const a = useChildren('a')
      seen.push(a.loading ? 'loading' : ids(a.items))
      return null
    }
    function Probe({ open }: { open: boolean }) {
      prime = useDataVersion().primeChildren
      return open ? <List /> : null
    }
    const view = render(<DataVersionProvider fetchLists={fetchLists}><Probe open={false} /></DataVersionProvider>)
    prime('a', [row('primed')])
    view.rerender(<DataVersionProvider fetchLists={fetchLists}><Probe open /></DataVersionProvider>)
    await waitFor(() => { expect(seen.length).toBeGreaterThan(0) })
    await new Promise((r) => setTimeout(r, 10))
    // Full from its first render, and never empty or fetched after.
    expect(new Set(seen)).toEqual(new Set(['primed']))
    expect(getChildren).not.toHaveBeenCalled()
  })

  // The continuous calendar's read ahead (`useDayPreload`): a month's list
  // primed once serves each of its days as it mounts.
  it('serves a shared prime to every list that mounts while it lasts', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    let prime: (key: string, items: BlockWithPlacement[], options?: PrimeOptions) => void = () => {}
    const seen: string[] = []
    function List({ name }: { name: string }) {
      const a = useChildren('a')
      seen.push(`${name}:${a.loading ? 'loading' : ids(a.items)}`)
      return null
    }
    function Probe({ count }: { count: number }) {
      prime = useDataVersion().primeChildren
      return <>{Array.from({ length: count }, (_, i) => <List key={i} name={String(i)} />)}</>
    }
    const wrap = (count: number) => <DataVersionProvider fetchLists={fetchLists}><Probe count={count} /></DataVersionProvider>
    const view = render(wrap(0))
    prime('a', [row('primed')], { shared: true })
    view.rerender(wrap(1))
    await new Promise((r) => setTimeout(r, 10))
    // A second list, a commit later: the first one kept it, and it's still there.
    view.rerender(wrap(2))
    await new Promise((r) => setTimeout(r, 10))
    expect(new Set(seen)).toEqual(new Set(['0:primed', '1:primed']))
    expect(getChildren).not.toHaveBeenCalled()
  })

  // A pin in the sidebar that is also a row of the page a launch reopens:
  // its second row mounts while the first row's read is unanswered, and
  // joins it (backlog #1637).
  it('reads a list once for two rows of its parent, the second mounted while the first read waits', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const first = deferred<BlockWithPlacement[]>()
    getChildren.mockImplementationOnce(() => first.promise)
    const seen: string[] = []
    function List({ name }: { name: string }) {
      const a = useChildren('a')
      seen.push(`${name}:${a.loading ? 'loading' : ids(a.items)}`)
      return null
    }
    const wrap = (count: number) => (
      <DataVersionProvider fetchLists={fetchLists}>{Array.from({ length: count }, (_, i) => <List key={i} name={String(i)} />)}</DataVersionProvider>
    )
    const view = render(wrap(1))
    view.rerender(wrap(2))
    await act(async () => { first.resolve(listOf('a')) })
    await waitFor(() => { expect(seen).toContain('1:x,y') })
    expect(seen).toContain('0:x,y')
    expect(getChildren).toHaveBeenCalledTimes(1)
  })

  it('reads a list again for a row that mounts after the list changed, while the first read waits', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    getChildren.mockImplementationOnce(() => new Promise(() => {}))
    let bump: (t?: string[]) => void = () => {}
    const seen: string[] = []
    function List({ name }: { name: string }) {
      const a = useChildren('a')
      seen.push(`${name}:${a.loading ? 'loading' : ids(a.items)}`)
      return null
    }
    function Probe({ count }: { count: number }) {
      bump = useDataVersion().bump
      return <>{Array.from({ length: count }, (_, i) => <List key={i} name={String(i)} />)}</>
    }
    const wrap = (count: number) => <DataVersionProvider fetchLists={fetchLists}><Probe count={count} /></DataVersionProvider>
    const view = render(wrap(1))
    store = { a: ['z'] }
    await act(async () => { bump(['children:a']) })
    await waitFor(() => { expect(seen.at(-1)).toBe('0:z') })
    view.rerender(wrap(2))
    await waitFor(() => { expect(seen).toContain('1:z') })
    expect(getChildren).toHaveBeenCalledTimes(2)
  })

  it('refuses a prime read before the list changed', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    let prime: (key: string, items: BlockWithPlacement[], options?: PrimeOptions) => void = () => {}
    let bump: (t?: string[]) => void = () => {}
    let versionOf: (topic: string) => number = () => 0
    const seen: string[] = []
    function List() {
      const a = useChildren('a')
      seen.push(a.loading ? 'loading' : ids(a.items))
      return null
    }
    function Probe({ open }: { open: boolean }) {
      const data = useDataVersion()
      prime = data.primeChildren
      bump = data.bump
      versionOf = useVersionReader()
      return open ? <List /> : null
    }
    const wrap = (open: boolean) => <DataVersionProvider fetchLists={fetchLists}><Probe open={open} /></DataVersionProvider>
    const view = render(wrap(false))
    // Read, then an edit lands before the read is primed.
    const readAt = versionOf(childrenTopic('a'))
    await act(async () => { bump(['children:a']) })
    prime('a', [row('before the edit')], { shared: true, readAt })
    view.rerender(wrap(true))
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y') })
    expect(seen).not.toContain('before the edit')
  })

  // U4, drift 5: every list on screen names itself in its read. One shown
  // twice, once under a filtered list, is read under that list at a landing,
  // as it was while its other copy named no list.
  it('lands a list shown twice under the filtered list above one of its copies, whichever mounted last', async () => {
    const named: Array<string | undefined> = []
    const fetchWindows = async (reads: ChildrenWindowRead[]): Promise<ListWindow[]> =>
      reads.map((read) => {
        if (read.parentId === 'a') named.push(read.within)
        const rows = listOf(read.parentId)
        return { length: rows.length, start: 0, rows }
      })
    const seen: string[] = []
    let bump: (t?: string[]) => void = () => {}
    function Probe() {
      const under = useChildren('a', true, { within: 'page' })
      const own = useChildren('a', true, { within: 'a' })
      bump = useDataVersion().bump
      seen.push(`${ids(under.items)}|${ids(own.items)}`)
      return null
    }
    render(<DataVersionProvider fetchWindows={fetchWindows}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|x,y') })
    named.length = 0
    await act(async () => { bump(['children:a']) })
    await waitFor(() => { expect(named.length).toBeGreaterThan(0) })
    // However many windows the landing reads, each names the filtered list.
    expect([...new Set(named)]).toEqual(['page'])
  })
})

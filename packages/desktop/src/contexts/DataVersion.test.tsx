// EA6's landing (docs/plans/ea6-every-write-says-what-it-changed.md, The
// window lands change sets): a change set lands what it names on what the
// window shows, in one commit with the edit that made it; one no edit takes
// lands once the writes pause; another window's lands at its own pause.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { present, type BlockWithPlacement, type ChangeSet } from '@aleph/shared'
import { useContext, useState } from 'react'
import { DataVersionContext, DataVersionProvider, OTHER_PAUSE_MS, OWN_PAUSE_MS, useDataVersion, useTopicVersion, type RowAround } from './DataVersion.js'
import { bridgeHear, resetHeard } from '../services/data-version-bridge.js'
import { blockRow } from '../../test-support/block-rows.js'
import { listIn } from '../../test-support/children-service-mock.js'
import { localDataService } from '../services/local-data-service.js'
import { mockedMethod } from '../../test-support/mocked-method.js'
import { historyScope, setHistoryScope } from '../lib/history-scope.js'
import { useChildren } from '../hooks/useChildren.js'

vi.mock('../services/local-data-service.js', async () => (await import('../../test-support/children-service-mock.js')).childrenServiceMock())

const getChildren = mockedMethod(localDataService, 'getChildren')

const row = (id: string): BlockWithPlacement => blockRow(id, { content: content[id] ?? id })
const shown = (items: BlockWithPlacement[]) => items.map((i) => (i.block as { content: string }).content).join(',')

let store: Record<string, string[]>
let content: Record<string, string>
const listOf = (key: string | null) => listIn(store, key, row)

function changeSet(seq: number, names: Partial<Omit<ChangeSet, 'seq'>> = {}): ChangeSet {
  return { seq, from: [], blocks: [], lists: [], places: [], tags: [], tagNames: [], fields: [], refs: [], queries: [], results: [], related: [], globals: [], ...names }
}

beforeEach(() => {
  store = { a: ['x', 'y'], b: [] }
  content = {}
  getChildren.mockReset()
  getChildren.mockImplementation(async (id) => listOf(id))
  resetHeard()
  vi.useRealTimers()
})

afterEach(() => {
  setHistoryScope(null)
})

/** Two lists and a row's topic, each render recorded; the bump, and what an answer said. */
const rowsOf = async (pairs: Array<[string, string]>) => pairs.map(([parent, id]) => listOf(parent).find((r) => r.block.id === id) ?? null)

function mount() {
  const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
  const fetchRows = vi.fn(rowsOf)
  const seen: string[] = []
  const api: { bump: ReturnType<typeof useDataVersion>['bump']; upTo: number; blockX: number } = { bump: () => {}, upTo: 0, blockX: 0 }
  function Probe() {
    const a = useChildren('a')
    const b = useChildren('b')
    api.bump = useDataVersion().bump
    api.blockX = useTopicVersion('block:x')
    seen.push(`${shown(a.items)}|${shown(b.items)}`)
    return null
  }
  render(<DataVersionProvider fetchLists={fetchLists} fetchRows={fetchRows} answered={() => api.upTo}><Probe /></DataVersionProvider>)
  return { fetchLists, fetchRows, seen, api }
}

describe('a change set lands on what the window shows', () => {
  it("lands with the edit that made it, in one commit, after its caret", async () => {
    const { fetchLists, seen, api } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    // y moves from a to b, and the write's change set is heard before the answer.
    store = { a: ['x'], b: ['y'] }
    seen.length = 0
    act(() => { bridgeHear(changeSet(1, { lists: ['a', 'b'], places: ['y'] }), true) })
    api.upTo = 1
    const order: string[] = []
    await act(async () => { api.bump(undefined, () => order.push(`caret after ${seen.at(-1) ?? 'nothing'}`)) })
    await waitFor(() => { expect(seen.at(-1)).toBe('x|y') })

    // Both lists in one call (then the lists of rows not open on screen, as ever).
    expect(present(fetchLists.mock.calls[0])[0]).toEqual(['a', 'b'])
    expect(seen.filter((s) => s === 'x,y|y' || s === 'x|')).toEqual([])
    expect(order).toHaveLength(1)
  })

  it('waits for a change set its answer named that the window has not heard yet', async () => {
    const { fetchLists, seen, api } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    store = { a: ['x', 'y', 'z'], b: [] }
    api.upTo = 1
    let landed = false
    act(() => { api.bump(undefined, () => { landed = true }) })
    await new Promise((r) => setTimeout(r, 10))
    expect(landed).toBe(false)
    expect(fetchLists).not.toHaveBeenCalled()

    await act(async () => { bridgeHear(changeSet(1, { lists: ['a'] }), true) })
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y,z|') })
    expect(landed).toBe(true)
  })

  it('lands one no edit takes once the writes pause', async () => {
    const { fetchLists, seen } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    store = { a: ['x'], b: [] }
    act(() => { bridgeHear(changeSet(1, { lists: ['a'] }), true) })
    // Not at once: an edit's own bump would take it first.
    expect(fetchLists).not.toHaveBeenCalled()
    await waitFor(() => { expect(seen.at(-1)).toBe('x|') }, { timeout: 500 })
    expect(present(fetchLists.mock.calls[0])[0]).toEqual(['a'])
  })

  it("lands another window's once its writes pause, sooner", async () => {
    // On a clock the test moves: held through the other window's pause, landed once it has passed, and that pause shorter than a write of this window's.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { fetchLists, seen } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    store = { a: ['y'], b: [] }
    act(() => { bridgeHear(changeSet(1, { lists: ['a'], from: [2] }), false) })
    await act(async () => { await vi.advanceTimersByTimeAsync(OTHER_PAUSE_MS - 10) })
    expect(fetchLists).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(11) })
    await waitFor(() => { expect(seen.at(-1)).toBe('y|') })
    expect(OTHER_PAUSE_MS).toBeLessThan(OWN_PAUSE_MS)
  })

  it("reads alone a row on screen whose block a change set names, puts it in its list, and notifies its topic", async () => {
    const { fetchLists, fetchRows, seen, api } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()
    const before = api.blockX

    // x's text: no list named, but a shows x, and no view orders a.
    content = { x: 'x2' }
    act(() => { bridgeHear(changeSet(1, { blocks: ['x'] }), true) })
    api.upTo = 1
    await act(async () => { api.bump() })
    await waitFor(() => { expect(seen.at(-1)).toBe('x2,y|') })
    expect(fetchLists).not.toHaveBeenCalled()
    expect(present(fetchRows.mock.calls[0])[0]).toEqual([['a', 'x']])
    expect(api.blockX).toBeGreaterThan(before)
  })

  it('reads whole a list a view orders when one of its rows changes', async () => {
    const viewed = (id: string) => ({ ...row(id), view: { rank: 0, group: null, sorted: true } }) as BlockWithPlacement
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map((key) => (store[key ?? 'null'] ?? []).map(viewed)))
    getChildren.mockImplementation(async (id) => (store[id ?? 'null'] ?? []).map(viewed))
    const fetchRows = vi.fn(rowsOf)
    const seen: string[] = []
    const api = { bump: (() => {}) as ReturnType<typeof useDataVersion>['bump'] }
    function Probe() {
      const a = useChildren('a')
      api.bump = useDataVersion().bump
      seen.push(shown(a.items))
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists} fetchRows={fetchRows} answered={() => 1}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y') })
    fetchLists.mockClear()
    content = { x: 'x2' }
    act(() => { bridgeHear(changeSet(1, { blocks: ['x'] }), true) })
    await act(async () => { api.bump() })
    await waitFor(() => { expect(seen.at(-1)).toBe('x2,y') })
    expect(fetchRows).not.toHaveBeenCalled()
    expect(present(fetchLists.mock.calls[0])[0]).toEqual(['a'])
  })

  it('reads every list on screen for a change set that names everything', async () => {
    const { fetchLists, seen } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    store = { a: ['y'], b: ['x'] }
    act(() => { bridgeHear({ ...changeSet(1), all: true }, false) })
    await waitFor(() => { expect(seen.at(-1)).toBe('y|x') })
    expect([...present(fetchLists.mock.calls[0])[0]].sort()).toEqual(['a', 'b'])
  })

  it('holds the bumps made inside an open step, and lands them as one when it closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    const seen: string[] = []
    let bump: ReturnType<typeof useDataVersion>['bump'] = () => {}
    let open = false
    const closers = new Set<() => void>()
    const steps = { open: () => open, onClose: (fn: () => void) => { closers.add(fn); return () => { closers.delete(fn) } } }
    function Probe() {
      const a = useChildren('a')
      const b = useChildren('b')
      bump = useDataVersion().bump
      seen.push(`${shown(a.items)}|${shown(b.items)}`)
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists} answered={() => 1} steps={steps}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()
    seen.length = 0

    // A selection's delete: the first row's write, a helper's bump inside
    // the step, then the second row's write and its caret.
    open = true
    store = { a: ['y'], b: [] }
    act(() => { bridgeHear(changeSet(1, { lists: ['a'] }), true) })
    await act(async () => { bump(['block:x'], undefined, { swapped: [['p-x', 'p-x2']] }) })
    store = { a: [], b: ['y'] }
    act(() => { bridgeHear(changeSet(2, { lists: ['b'] }), true) })
    let caret = false
    await act(async () => { bump(undefined, () => { caret = true }) })
    await act(async () => { await vi.advanceTimersByTimeAsync(OWN_PAUSE_MS + 1) })
    expect(fetchLists).not.toHaveBeenCalled()
    expect(seen.every((x) => x === 'x,y|')).toBe(true)

    // The step closes: both bumps, both change sets, one landing.
    open = false
    await act(async () => { for (const fn of closers) fn() })
    await waitFor(() => { expect(seen.at(-1)).toBe('|y') })
    expect([...present(fetchLists.mock.calls[0])[0]].sort()).toEqual(['a', 'b'])
    expect(seen.filter((x) => x === 'y|' || x === '|')).toEqual([])
    expect(caret).toBe(true)
  })

  it('holds a list that begins reading inside an open step for the landing, and reads it alone if none comes', async () => {
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map(listOf))
    let open = false
    const closers = new Set<() => void>()
    const steps = { open: () => open, onClose: (fn: () => void) => { closers.add(fn); return () => { closers.delete(fn) } } }
    const seen: string[] = []
    let bump: ReturnType<typeof useDataVersion>['bump'] = () => {}
    function List({ id }: { id: string }) {
      const { items } = useChildren(id)
      seen.push(`${id}:${shown(items)}`)
      return null
    }
    function Probe({ show }: { show: string }) {
      bump = useDataVersion().bump
      return show === '' ? null : <List id={show} />
    }
    const view = render(<DataVersionProvider fetchLists={fetchLists} answered={() => 0} steps={steps}><Probe show="" /></DataVersionProvider>)
    store = { c: ['z'], d: ['w'] }

    // A selection's Tab opens a closed row inside its step: its list waits.
    open = true
    const opened = 'c'
    view.rerender(<DataVersionProvider fetchLists={fetchLists} answered={() => 0} steps={steps}><Probe show={opened} /></DataVersionProvider>)
    await new Promise((r) => setTimeout(r, 20))
    expect(getChildren).not.toHaveBeenCalled()
    // The step closes, and the bump after it names the list it opened.
    open = false
    await act(async () => {
      for (const fn of closers) fn()
      bump(['children:c'])
    })
    await waitFor(() => { expect(seen.at(-1)).toBe('c:z') })
    expect(getChildren).not.toHaveBeenCalled()
    expect(fetchLists.mock.calls.some((call) => call[0].includes('c'))).toBe(true)

    // Opened inside a step no landing names: it reads for itself once the step closes.
    open = true
    view.rerender(<DataVersionProvider fetchLists={fetchLists} answered={() => 0} steps={steps}><Probe show="d" /></DataVersionProvider>)
    await new Promise((r) => setTimeout(r, 20))
    expect(getChildren).not.toHaveBeenCalled()
    open = false
    await act(async () => { for (const fn of closers) fn() })
    await waitFor(() => { expect(seen.at(-1)).toBe('d:w') })
    expect(getChildren).toHaveBeenCalledWith('d')
  })

  it('keeps no change set while a version of History is in view', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { fetchLists, seen, api } = mount()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()

    setHistoryScope('v1')
    act(() => { bridgeHear(changeSet(1, { lists: ['a'] }), true) })
    api.upTo = 1
    await act(async () => { api.bump() })
    await act(async () => { await vi.advanceTimersByTimeAsync(OWN_PAUSE_MS + 1) })
    expect(fetchLists).not.toHaveBeenCalled()
  })
})

// P4's edits (docs/plans/p4-instant-row-move.md): a gesture the window makes
// at the key lands its lists from what the window shows, in one render, with
// no read; a read sent before it is brought up to it; a refusal reads the
// lists again; and the confirming landing, reading the lists back as they
// show, lands nothing.
describe('an edit made at the key', () => {
  // Rows with their places, so an edit can move them.
  const placed = (parentId: string, ids: string[]) =>
    ids.map((id, i) => blockRow(id, { parentId, position: `a${i}` }))
  let lists: Record<string, BlockWithPlacement[]>

  function mountEdits(fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map((p) => lists[p ?? 'null'] ?? []))) {
    getChildren.mockImplementation(async (id) => lists[id ?? 'null'] ?? [])
    const seen: string[] = []
    const api: { ctx: ReturnType<typeof useEditApi> | null } = { ctx: null }
    function Probe() {
      const a = useChildren('a')
      const b = useChildren('b')
      api.ctx = useEditApi()
      seen.push(`${shown(a.items)}|${shown(b.items)}`)
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists} answered={() => 0}><Probe /></DataVersionProvider>)
    return { fetchLists, seen, api }
  }

  /** y moves from a to b, at the key. */
  const moveY = { kind: 'move' as const, placementId: 'p-y', blockId: 'y', from: { parentId: 'a', position: 'a1' }, to: { parentId: 'b', position: 'a0' } }

  beforeEach(() => {
    lists = { a: placed('a', ['x', 'y']), b: [] }
  })

  it('lands in one render, before anything is read', async () => {
    const { fetchLists, seen, api } = mountEdits()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    fetchLists.mockClear()
    getChildren.mockClear()
    seen.length = 0
    let seq: number | null = null
    act(() => { seq = present(api.ctx).landEdit([moveY]) })
    expect(seq).not.toBeNull()
    // The render the key causes shows the move; the hooks keeping their rows
    // after it render the same.
    expect(seen[0]).toBe('x|y')
    expect(seen.filter((s) => s !== 'x|y')).toEqual([])
    expect(fetchLists).not.toHaveBeenCalled()
    expect(getChildren).not.toHaveBeenCalled()
  })

  it('brings a read sent before it up to it, so the row stays where the edit put it', async () => {
    const gate: { open: () => void } = { open: () => {} }
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => {
      // Read now, from before the edit; answered once the gate opens.
      const read = parentIds.map((p) => lists[p ?? 'null'] ?? [])
      await new Promise<void>((resolve) => { gate.open = resolve })
      return read
    })
    const { seen, api } = mountEdits(fetchLists)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    // A landing starts reading both lists...
    act(() => { present(api.ctx).bump(['children:a', 'children:b']) })
    await waitFor(() => { expect(fetchLists).toHaveBeenCalled() })
    // ...the edit lands meanwhile...
    act(() => { present(api.ctx).landEdit([moveY]) })
    expect(seen.at(-1)).toBe('x|y')
    // ...and the read, answered with the lists from before, keeps it.
    seen.length = 0
    await act(async () => { gate.open() })
    await new Promise((r) => setTimeout(r, 10))
    expect(seen.filter((s) => s !== 'x|y')).toEqual([])
  })

  it('keeps an edit made while a list already read waits for the lists under its new rows (backlog #1966)', async () => {
    const gate: { open: (() => void) | null } = { open: null }
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => {
      const read = parentIds.map((p) => lists[p ?? 'null'] ?? [])
      if (parentIds.includes('z')) await new Promise<void>((resolve) => { gate.open = resolve })
      return read
    })
    const { seen, api } = mountEdits(fetchLists)
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    // A row the window has not shown yet: its list is read after the one it is in...
    lists = { a: placed('a', ['x', 'y', 'z']), b: [], z: [] }
    act(() => { present(api.ctx).bump(['children:a', 'children:b']) })
    await waitFor(() => { expect(gate.open).not.toBeNull() })
    // ...and an edit lands, and is confirmed, before that second answer.
    act(() => { present(api.ctx).settleEdit(present(present(api.ctx).landEdit([moveY])), true) })
    expect(seen.at(-1)).toBe('x|y')
    seen.length = 0
    await act(async () => { gate.open?.() })
    await waitFor(() => { expect(seen.at(-1)).toBe('x,z|y') })
    expect(seen.filter((s) => s !== 'x,z|y' && s !== 'x|y')).toEqual([])
  })

  it('puts the row back when the main process refuses it', async () => {
    const { seen, api } = mountEdits()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    let seq = 0
    act(() => { seq = present(present(api.ctx).landEdit([moveY])) })
    expect(seen.at(-1)).toBe('x|y')
    // The main process still holds y under a.
    await act(async () => { present(api.ctx).settleEdit(seq, false) })
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
  })

  it('lands nothing when its lists read back as they show', async () => {
    const { fetchLists, seen, api } = mountEdits()
    await waitFor(() => { expect(seen.at(-1)).toBe('x,y|') })
    let seq = 0
    act(() => { seq = present(present(api.ctx).landEdit([moveY])) })
    // The main process applied it: the lists read back as the window shows them.
    lists = { a: [present(present(lists.a)[0])], b: [{ ...present(present(lists.a)[1]), placement: { ...present(present(lists.a)[1]).placement, parentId: 'b', position: 'a0' } }] }
    act(() => { present(api.ctx).settleEdit(seq, true) })
    seen.length = 0
    fetchLists.mockClear()
    await act(async () => { present(api.ctx).bump(['children:a', 'children:b']) })
    await waitFor(() => { expect(fetchLists).toHaveBeenCalled() })
    await new Promise((r) => setTimeout(r, 10))
    expect(seen).toEqual([])
  })
})

/** The edit side of the provider, for the tests above. */
function useEditApi() {
  const ctx = useContext(DataVersionContext)
  return { landEdit: ctx.landEdit, settleEdit: ctx.settleEdit, bump: ctx.bump, readAheadAround: ctx.readAheadAround, heldList: ctx.heldList }
}

describe('a long list held by window (EA10, docs/plans/ea10-long-lists-by-window.md, §3)', () => {
  const N = 1_200
  const pos = (i: number) => `a${String(i).padStart(5, '0')}`
  const placedRow = (id: string, i: number) =>
    blockRow(id, { parentId: 'a', position: pos(i) })
  let whole: BlockWithPlacement[]

  function mountLong() {
    whole = Array.from({ length: N }, (_, i) => placedRow(`r${i}`, i))
    getChildren.mockImplementation(async (id) => (id === 'a' ? whole : []))
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map((p) => (p === 'a' ? whole : [])))
    const api: { a: ReturnType<typeof useChildren> | null; ctx: ReturnType<typeof useEditApi> | null } = { a: null, ctx: null }
    function Probe() {
      api.a = useChildren('a')
      api.ctx = useEditApi()
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists} answered={() => 0}><Probe /></DataVersionProvider>)
    return { api, fetchLists }
  }

  it('comes as its first window and its length', async () => {
    const { api } = mountLong()
    await waitFor(() => { expect(present(api.a).held.length).toBe(N) })
    expect(present(api.a).items).toHaveLength(500)
    expect(present(api.a).held.runs).toEqual([[0, 500]])
  })

  it('reads the rows asked for, and lets go of those outside what it keeps', async () => {
    const { api } = mountLong()
    await waitFor(() => { expect(present(api.a).held.length).toBe(N) })
    await act(async () => { await present(api.a).want(1_000, 1_099, [[900, 1_199]]) })
    await waitFor(() => { expect(present(api.a).held.runs).toEqual([[1_000, 100]]) })
    expect(present(present(api.a).items[0]).block.id).toBe('r1000')
  })

  it('takes an edit at the key between two rows it holds, and leaves one past its run to the main process', async () => {
    const { api } = mountLong()
    await waitFor(() => { expect(present(api.a).held.length).toBe(N) })
    const made = (id: string, position: string) => ({
      op: { kind: 'create' as const, blockId: id, placementId: `p-${id}`, parentId: 'a', position, content: '', at: 1, task: null },
      row: blockRow(id, { content: '', parentId: 'a', position }),
    })
    const inside = made('in', `${pos(10)}V`)
    let seq: number | null = null
    act(() => { seq = present(api.ctx).landEdit([inside.op], undefined, { made: new Map([[inside.op.placementId, inside.row]]) }) })
    expect(seq).not.toBeNull()
    await waitFor(() => { expect(present(api.a).held.length).toBe(N + 1) })
    expect(present(present(api.a).items[11]).block.id).toBe('in')
    // Past the run's last row, where rows no window holds follow it.
    const past = made('past', `${pos(499)}V`)
    let refused: number | null = 0
    act(() => { refused = present(api.ctx).landEdit([past.op], undefined, { made: new Map([[past.op.placementId, past.row]]) }) })
    expect(refused).toBeNull()
  })

  it('answers a row an edit made at the key at its end as held before the list shows it, and reads nothing (backlog #86)', async () => {
    const { api, fetchLists } = mountLong()
    await waitFor(() => { expect(present(api.a).held.length).toBe(N) })
    await act(async () => { await present(api.a).want(1_100, 1_199, [[1_000, 1_199]]) })
    await waitFor(() => { expect(present(api.a).held.runs).toEqual([[1_100, 100]]) })
    fetchLists.mockClear()
    const position = `${pos(N - 1)}V`
    const op = { kind: 'create' as const, blockId: 'end', placementId: 'p-end', parentId: 'a', position, content: '', at: 1, task: null }
    const row = blockRow('end', { content: '', parentId: 'a', position })
    const asked: { found: Promise<RowAround> | null; seq: number | null } = { found: null, seq: null }
    act(() => {
      asked.seq = present(api.ctx).landEdit([op], undefined, { made: new Map([[op.placementId, row]]) })
      // In the key's own task, before the list renders, as the caret's move asks.
      asked.found = present(api.a).readAround('end')
    })
    expect(asked.seq).not.toBeNull()
    expect(await present(asked.found)).toBe('held')
    expect(fetchLists).not.toHaveBeenCalled()
  })

  it('reads a closed row’s long list ahead as its first rows and its last, and a Tab into it lands at the key, the row last (§4)', async () => {
    const rows = Array.from({ length: N }, (_, i) => blockRow(`c${i}`, { parentId: 'x', position: pos(i) }))
    const x = blockRow('x', { parentId: 'top', position: 'a0', facts: { children: N } })
    const y = blockRow('y', { parentId: 'top', position: 'a1' })
    getChildren.mockImplementation(async (id) => (id === 'top' ? [x, y] : id === 'x' ? rows : []))
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => parentIds.map((p) => (p === 'top' ? [x, y] : p === 'x' ? rows : [])))
    const api: { top: ReturnType<typeof useChildren> | null; x: ReturnType<typeof useChildren> | null; ctx: ReturnType<typeof useEditApi> | null } = { top: null, x: null, ctx: null }
    let openX: (open: boolean) => void = () => {}
    function Probe() {
      api.top = useChildren('top')
      const [open, setOpen] = useState(false)
      openX = setOpen
      api.x = useChildren('x', open)
      api.ctx = useEditApi()
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists} answered={() => 0}><Probe /></DataVersionProvider>)
    await waitFor(() => { expect(present(api.top).items).toHaveLength(2) })
    act(() => { present(api.ctx).readAheadAround('top', 'p-y') })
    await waitFor(() => { expect(present(api.ctx).heldList('x', 'y')).toHaveLength(501) })
    // Not for a move of another block, which the read didn't look for.
    expect(present(api.ctx).heldList('x', 'z')).toBeUndefined()
    const move = { kind: 'move' as const, placementId: 'p-y', blockId: 'y', from: { parentId: 'top', position: 'a1' }, to: { parentId: 'x', position: `${pos(N - 1)}V` } }
    let seq: number | null = null
    act(() => { seq = present(api.ctx).landEdit([move] as never) })
    expect(seq).not.toBeNull()
    act(() => { openX(true) })
    await waitFor(() => { expect(present(api.x).held.length).toBe(N + 1) })
    expect(present(api.x).held.runs).toEqual([[0, 500], [N - 1, 2]])
    expect(present(present(api.x).items.at(-1)).block.id).toBe('y')
    expect(present(api.top).items.map((r) => r.block.id)).toEqual(['x'])
  })
})

describe('a refresh that switches the version in view (backlog #1831)', () => {
  /** A list on screen, whose reads wait for `answer` and record the version each was made in. */
  function mountSwitch() {
    const asked: string[] = []
    const gate: { held: boolean; answer: Array<() => void> } = { held: false, answer: [] }
    const fetchLists = vi.fn(async (parentIds: Array<string | null>) => {
      asked.push(historyScope() ?? 'today')
      // Read now; answered once the test says.
      const read = parentIds.map(listOf)
      if (gate.held) await new Promise<void>((resolve) => { gate.answer.push(resolve) })
      return read
    })
    const seen: string[] = []
    const api: { refresh: ReturnType<typeof useDataVersion>['refreshEverything'] } = { refresh: () => {} }
    function Probe() {
      const a = useChildren('a')
      api.refresh = useDataVersion().refreshEverything
      seen.push(`${historyScope() ?? 'today'} ${shown(a.items)}`)
      return null
    }
    render(<DataVersionProvider fetchLists={fetchLists}><Probe /></DataVersionProvider>)
    return { asked, gate, seen, api }
  }

  it('reads in the other version while the page keeps its own, and lands with it', async () => {
    const { asked, gate, seen, api } = mountSwitch()
    await waitFor(() => { expect(seen.at(-1)).toBe('today x,y') })
    asked.length = 0
    gate.held = true
    const to: { lists: (() => void) | null } = { lists: null }
    act(() => { api.refresh(undefined, { scope: 'v1', land: (lists) => { to.lists = lists } }) })
    expect(asked).toEqual(['v1'])
    // A read the page on screen makes meanwhile is made in its own version.
    expect(historyScope()).toBeNull()
    // The lists under its rows answer at once.
    gate.held = false
    await act(async () => { gate.answer.forEach((answer) => { answer() }) })
    await waitFor(() => { expect(to.lists).not.toBeNull() })
    expect(asked.every((at) => at === 'v1')).toBe(true)
    expect(seen.at(-1)).toBe('today x,y')
    seen.length = 0
    act(() => { to.lists?.() })
    expect(historyScope()).toBe('v1')
    expect([...new Set(seen)]).toEqual(['v1 x,y'])
  })

  it('shows a change to today that arrives while the way back is being read', async () => {
    const { gate, seen, api } = mountSwitch()
    await waitFor(() => { expect(seen.at(-1)).toBe('today x,y') })
    setHistoryScope('v1')
    gate.held = true
    act(() => { api.refresh(undefined, { scope: null, land: (lists) => { lists() } }) })
    // Another window writes after today's list was read.
    store = { a: ['x', 'y', 'z'], b: [] }
    act(() => { bridgeHear(changeSet(1, { lists: ['a'] }), false) })
    gate.held = false
    await act(async () => { gate.answer.forEach((answer) => { answer() }) })
    await waitFor(() => { expect(seen.at(-1)).toBe('today x,y,z') })
  })
})

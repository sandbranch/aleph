// What the search panel writes, and when.
//
// Two defects lived here, and both were silent — the panel looked right on
// screen while the stored query drifted underneath it.
//
// 1. Hydration set the draft, which scheduled a save. Merely OPENING a search
//    node rewrote its `:QUERY:` line 250ms later, with whatever the property
//    definitions hook happened to have loaded by then.
// 2. That save resolved property ids to keys through `usePropertyDefinitions`,
//    whose list starts empty and fills asynchronously. Losing the race meant
//    every clause was written back with the definition's id in place of its
//    key.
//
// The mock below reproduces the race deliberately: the hook's fetch never
// resolves, the hydrate fetch does. The fix is that hydration and saving
// read the same map.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { present, type PropertyDefinition, type SearchQuery } from '@aleph/shared'
import { CollapseProvider } from '../contexts/CollapseContext.js'
import { DataVersionProvider } from '../contexts/DataVersion.js'
import { localDataService } from '../services/local-data-service.js'
import { preloadSearchPanel } from '../hooks/search-panel-read.js'
import { SearchSetupPanel } from './SearchSetupPanel.js'

const BLOCK_ID = '00000000-0000-4000-a000-0000000000ff'
const RATING_ID = 'a1000000-0000-4000-a000-000000000005'

const RATING: PropertyDefinition = {
  id: RATING_ID,
  name: 'Rating',
  type: 'number',
  multi: false,
  valuesMode: 'freeform',
  suggestSaved: true,
      defaultValue: null,
      setBy: null,
      inverseName: null,
      partOf: false,
      fromParent: false,
      dateShow: 'both',
      onTags: [],
      tagSettings: [],
  sourceTag: null,
  hasSource: false,
  createdAt: 0,
  updatedAt: 0,
}

/** A stored query in the shape the org file actually holds today. */
const storedQuery: SearchQuery = {
  filter: {
    kind: 'all',
    children: [
      { kind: 'tag', op: 'has-any', tags: ['album'] },
      {
        kind: 'property',
        key: 'Rating',
        op: 'gte',
        values: [{ type: 'number', raw: '4' }],
      },
    ],
  },
}

let query: SearchQuery | null = null
let saved: SearchQuery[] = []
let defsCall = 0
/** Resolves the hook's copy of the definitions, if the test wants it. */
let releaseHookDefs: (() => void) | null = null

vi.mock('../services/local-data-service.js', () => ({
  localDataService: {
    getSearchQuery: vi.fn(async () => query),
    // Call 1 is `usePropertyDefinitions`' own effect, which registers before
    // the panel's hydrate effect. Leaving it pending is the race: the hook
    // stays empty for the whole test unless a case releases it.
    getPropertyDefinitions: vi.fn(() => {
      defsCall += 1
      if (defsCall === 1) {
        return new Promise<PropertyDefinition[]>((resolve) => {
          releaseHookDefs = () => { resolve([RATING]) }
        })
      }
      return Promise.resolve([RATING])
    }),
    setSearchQuery: vi.fn(async (_id: string, q: SearchQuery) => {
      saved.push(q)
    }),
    getTagsWithProperties: vi.fn(async () => ['album']),
    getTagFieldIds: vi.fn(async (tag: string) => (tag === 'album' ? [RATING_ID] : [])),
    searchTags: vi.fn(async () => []),
    // The hook behind a Property clause's key picker reads the bare keys on mount.
    getBareKeys: vi.fn(async () => []),
    // A property clause loads its value picker's entries on mount
    // (`loadPropertyValueEntries`): no options container, nothing in use.
    getOptionsContainer: vi.fn(async () => null),
    getPropertyValueCounts: vi.fn(async () => []),
  },
}))

// A Node clause's row reads where to jump and joins the window's rows; the
// panel alone has neither, and a clause naming "this node" draws no row.
vi.mock('../contexts/NavigationContext.js', async (original) => ({
  ...(await original<typeof import('../contexts/NavigationContext.js')>()),
  useNavigationContext: () => ({ jumpToBlock: vi.fn() }),
}))
vi.mock('../contexts/RowsModelContext.js', async (original) => ({
  ...(await original<typeof import('../contexts/RowsModelContext.js')>()),
  useRowList: () => {},
}))

function wrapper({ children }: { children: ReactNode }) {
  return (
    <DataVersionProvider>
      <CollapseProvider storageKey={null}>{children}</CollapseProvider>
    </DataVersionProvider>
  )
}

/** Renders the panel and waits for the hydrate fetch to land. */
async function openPanel() {
  render(<SearchSetupPanel blockId={BLOCK_ID} />, { wrapper })
  await waitFor(() => { expect(screen.getByText('any')).toBeTruthy() })
  // The stored clauses are on screen, so hydration has committed.
  await waitFor(() => { expect(defsCall).toBeGreaterThanOrEqual(2) })
}

/** Clicking `any` is the smallest real edit: all → any skips every async gate. */
async function switchCombinator() {
  await act(async () => {
    screen.getByText('any').click()
  })
}

/** The save is debounced; let the timer fire. */
async function flushSave() {
  await act(async () => {
    vi.advanceTimersByTime(300)
    await Promise.resolve()
  })
}

beforeEach(() => {
  query = structuredClone(storedQuery)
  saved = []
  defsCall = 0
  releaseHookDefs = null
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SearchSetupPanel — the save path', () => {
  it('writes nothing when a search node is merely opened', async () => {
    await openPanel()
    await flushSave()
    expect(saved).toEqual([])
  })

  it('names properties by key on save, even before the definitions hook loads', async () => {
    await openPanel()
    await switchCombinator()
    await flushSave()

    expect(saved).toHaveLength(1)
    const children = (present(saved[0]).filter as { children: Array<Record<string, unknown>> }).children
    expect(children).toHaveLength(2)
    const prop = present(children[1])
    expect(prop.key).toBe('Rating')
    expect(prop.propertyId).toBeUndefined()
  })

  it('keeps the edit itself', async () => {
    await openPanel()
    await switchCombinator()
    await flushSave()
    expect((present(saved[0]).filter as { kind: string }).kind).toBe('any')
  })

  it('still names properties by key once the hook has loaded', async () => {
    // The map must not regress when the slow fetch finally lands and the
    // syncing effect merges it in.
    await openPanel()
    await act(async () => {
      releaseHookDefs?.()
      await Promise.resolve()
    })
    await switchCombinator()
    await flushSave()

    const children = (present(saved[0]).filter as { children: Array<Record<string, unknown>> }).children
    expect(present(children[1]).key).toBe('Rating')
  })

  it('does not drop a clause whose property has been renamed away', async () => {
    // A key-shaped clause naming a property no definition answers to. The
    // draft has no id to hold, so before the fix the next save deleted the
    // clause outright — a filter vanishing because something was renamed.
    query = {
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-any', tags: ['album'] },
          { kind: 'property', key: 'Score', op: 'gte', values: [{ type: 'number', raw: '4' }] },
        ],
      },
    }
    await openPanel()
    await switchCombinator()
    await flushSave()

    const children = (present(saved[0]).filter as { children: Array<Record<string, unknown>> }).children
    expect(children).toHaveLength(2)
    expect(present(children[1]).key).toBe('Score')
  })
})

describe('SearchSetupPanel — read ahead of its page', () => {
  /** What the page does before it opens a search node: the panel's read, at the versions it was made. */
  async function readAhead(versionOf: (topic: string) => number = () => 0) {
    // The read's definitions answer; the panel's own hook is left pending, as in the save cases.
    defsCall = 1
    await preloadSearchPanel(BLOCK_ID, present(query), versionOf)
    defsCall = 0
  }

  it('draws its clauses in its first render, and writes nothing on open', async () => {
    await readAhead()
    render(<SearchSetupPanel blockId={BLOCK_ID} />, { wrapper })
    expect(document.querySelectorAll('.search-clause-row')).toHaveLength(2)
    expect(screen.getByDisplayValue('Rating')).toBeTruthy()
    expect(screen.queryByText(/No filters yet/)).toBeNull()
    await flushSave()
    expect(saved).toEqual([])
  })

  it('names properties by key when a panel read ahead is edited', async () => {
    await readAhead()
    render(<SearchSetupPanel blockId={BLOCK_ID} />, { wrapper })
    await switchCombinator()
    await flushSave()
    const children = (present(saved[0]).filter as { kind: string; children: Array<Record<string, unknown>> }).children
    expect(present(children[1]).key).toBe('Rating')
    expect(present(children[1]).propertyId).toBeUndefined()
  })

  it('reads again when a write moved the query since it was read ahead', async () => {
    await readAhead((topic) => (topic === `search:${BLOCK_ID}` ? 1 : 0))
    query = { filter: { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['album'] }] } }
    await openPanel()
    expect(document.querySelectorAll('.search-clause-row')).toHaveLength(1)
  })

  it('holds nothing for a later mount, so an edit is never read over', async () => {
    await readAhead()
    const first = render(<SearchSetupPanel blockId={BLOCK_ID} />, { wrapper })
    first.unmount()
    query = { filter: { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['album'] }] } }
    await openPanel()
    expect(document.querySelectorAll('.search-clause-row')).toHaveLength(1)
  })
})

describe('SearchSetupPanel — a negated node or text clause', () => {
  // Every relation and the text clause offer their negation (2026-11-13):
  // a stored Not reads as one of the row's choices, and picking a choice
  // sets or clears it.
  it('reads a stored Not as "not part of" and "does not contain", and clears it when picked', async () => {
    query = {
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-any', tags: ['album'] },
          { kind: 'not', child: { kind: 'relation', relation: 'part-of', target: 'this' } },
          { kind: 'not', child: { kind: 'text', text: 'dune' } },
        ],
      },
    }
    await openPanel()
    const relation = screen.getByDisplayValue('not part of')
    expect(screen.getByDisplayValue('does not contain')).toBeTruthy()
    await act(async () => {
      fireEvent.change(relation, { target: { value: 'part-of' } })
    })
    await flushSave()
    const children = (present(saved[0]).filter as { children: unknown[] }).children
    expect(children[1]).toEqual({ kind: 'relation', relation: 'part-of', target: 'this' })
    expect(children[2]).toEqual({ kind: 'not', child: { kind: 'text', text: 'dune' } })
  })

  it('negates a text clause from its menu', async () => {
    query = { filter: { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['album'] }, { kind: 'text', text: 'dune', exact: true }] } }
    await openPanel()
    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('contains exactly'), { target: { value: 'not-exact' } })
    })
    await flushSave()
    const children = (present(saved[0]).filter as { children: unknown[] }).children
    expect(children[1]).toEqual({ kind: 'not', child: { kind: 'text', text: 'dune', exact: true } })
  })
})

describe('SearchSetupPanel — the order of the clauses', () => {
  const textClause = (text: string) => ({ kind: 'text' as const, text })
  const dataTransfer = { setData: () => {}, setDragImage: () => {}, effectAllowed: '', dropEffect: '' }
  /** jsdom has no DragEvent, so the cursor's height is set on the event by hand. */
  const dragOver = (row: HTMLElement | undefined, clientY: number) => {
    const target = row ?? document.body
    const event = createEvent.dragOver(target, { dataTransfer })
    Object.defineProperty(event, 'clientY', { value: clientY })
    fireEvent(target, event)
  }
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.search-clause-row'))
  const handleOf = (row: HTMLElement | undefined) => row?.querySelector<HTMLElement>('.search-clause-drag-handle') ?? row
  const textsSaved = () => (saved.at(-1)?.filter as { children: Array<{ kind: string; text?: string }> }).children.map((c) => c.text ?? c.kind)

  beforeEach(() => {
    query = {
      filter: { kind: 'all', children: [{ kind: 'tag', op: 'has-any', tags: ['album'] }, textClause('dune'), textClause('zed')] },
    }
  })

  it('moves a clause above the one it is dragged over, and saves the new order', async () => {
    await openPanel()
    expect(rows()).toHaveLength(3)
    act(() => {
      fireEvent.dragStart(handleOf(rows()[2]) ?? document.body, { dataTransfer })
    })
    expect(rows()[2]?.classList.contains('is-dragging')).toBe(true)
    expect(document.body.dataset.clauseDragging).toBe('true')
    act(() => {
      dragOver(rows()[1], -1)
    })
    act(() => {
      fireEvent.dragEnd(handleOf(rows()[1]) ?? document.body, { dataTransfer })
    })
    expect(document.body.dataset.clauseDragging).toBeUndefined()
    await flushSave()
    expect(textsSaved()).toEqual(['tag', 'zed', 'dune'])
  })

  it('moves a clause below the one it is dragged over', async () => {
    await openPanel()
    act(() => {
      fireEvent.dragStart(handleOf(rows()[0]) ?? document.body, { dataTransfer })
    })
    act(() => {
      dragOver(rows()[2], 1)
    })
    act(() => {
      fireEvent.dragEnd(handleOf(rows()[0]) ?? document.body, { dataTransfer })
    })
    await flushSave()
    expect(textsSaved()).toEqual(['dune', 'zed', 'tag'])
  })

  it('moves a clause down to below a clause in the middle', async () => {
    await openPanel()
    act(() => {
      fireEvent.dragStart(handleOf(rows()[0]) ?? document.body, { dataTransfer })
    })
    act(() => {
      dragOver(rows()[1], 1)
    })
    act(() => {
      fireEvent.dragEnd(handleOf(rows()[0]) ?? document.body, { dataTransfer })
    })
    await flushSave()
    expect(textsSaved()).toEqual(['dune', 'tag', 'zed'])
  })

  it('leaves the order alone when a clause is dragged over itself or to where it already is', async () => {
    await openPanel()
    act(() => {
      fireEvent.dragStart(handleOf(rows()[1]) ?? document.body, { dataTransfer })
    })
    act(() => {
      dragOver(rows()[1], 1)
      dragOver(rows()[0], 1)
      dragOver(rows()[2], -1)
    })
    act(() => {
      fireEvent.dragEnd(handleOf(rows()[1]) ?? document.body, { dataTransfer })
    })
    await flushSave()
    expect(saved).toEqual([])
  })
})

describe('SearchSetupPanel — a tag change checked against the fields it would orphan', () => {
  const tagFieldIds = vi.spyOn(localDataService, 'getTagFieldIds')

  /** The message names the property from the hook's list, which the mock leaves pending until now. */
  async function openWithDefinitions() {
    await openPanel()
    await act(async () => {
      releaseHookDefs?.()
      await Promise.resolve()
    })
  }

  beforeEach(() => {
    tagFieldIds.mockImplementation((tag: string) => Promise.resolve(tag === 'album' ? [RATING_ID] : []))
  })
  afterEach(() => {
    vi.spyOn(localDataService, 'getTagsWithProperties').mockResolvedValue(['album'])
    vi.spyOn(localDataService, 'searchTags').mockResolvedValue([])
    tagFieldIds.mockImplementation((tag: string) => Promise.resolve(tag === 'album' ? [RATING_ID] : []))
  })

  it('refuses a tag that leaves a property clause with no match, says which, and writes nothing', async () => {
    query = {
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-all', tags: ['album'] },
          { kind: 'property', key: 'Rating', op: 'gte', values: [{ type: 'number', raw: '4' }] },
        ],
      },
    }
    vi.spyOn(localDataService, 'searchTags').mockResolvedValue(['film'])
    vi.spyOn(localDataService, 'getTagsWithProperties').mockResolvedValue(['album', 'film'])
    await openWithDefinitions()
    act(() => {
      screen.getByText('+ tag').click()
    })
    const film = await screen.findByText('film')
    act(() => {
      fireEvent.mouseDown(film)
    })
    await waitFor(() => { expect(screen.getByText(/Adding tag "film" would invalidate filter on "Rating"/)).toBeTruthy() })
    expect(screen.getByText(/Remove that filter first/)).toBeTruthy()
    await flushSave()
    expect(saved).toEqual([])
  })

  it('refuses an op change that leaves the property clause orphaned by another tag clause, without naming a tag', async () => {
    query = {
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-any', tags: ['album'] },
          { kind: 'tag', op: 'has-any', tags: ['film'] },
          { kind: 'property', key: 'Rating', op: 'gte', values: [{ type: 'number', raw: '4' }] },
        ],
      },
    }

    await openWithDefinitions()
    act(() => {
      fireEvent.change(screen.getAllByDisplayValue('is one of')[0] ?? document.body, { target: { value: 'all-of' } })
    })
    await waitFor(() => { expect(screen.getByText(/This would invalidate filter on "Rating"/)).toBeTruthy() })
    await flushSave()
    expect(saved).toEqual([])
  })

  it('takes a tag that every property clause still fits, and saves it', async () => {
    tagFieldIds.mockImplementation(() => Promise.resolve([RATING_ID]))
    query = {
      filter: {
        kind: 'all',
        children: [
          { kind: 'tag', op: 'has-all', tags: ['album'] },
          { kind: 'property', key: 'Rating', op: 'gte', values: [{ type: 'number', raw: '4' }] },
        ],
      },
    }
    vi.spyOn(localDataService, 'searchTags').mockResolvedValue(['film'])
    vi.spyOn(localDataService, 'getTagsWithProperties').mockResolvedValue(['album', 'film'])
    await openPanel()
    act(() => {
      screen.getByText('+ tag').click()
    })
    const film = await screen.findByText('film')
    act(() => {
      fireEvent.mouseDown(film)
    })
    await waitFor(() => { expect(document.querySelectorAll('.search-clause-chip')).toHaveLength(2) })
    await flushSave()
    expect(saved).toHaveLength(1)
    const first = (saved[0]?.filter as { children: Array<{ tags?: string[] }> }).children[0]
    expect(first?.tags).toEqual(['album', 'film'])
  })

  it('takes any tag change in an any-of search, which carries no constraint between tags and fields', async () => {
    query = {
      filter: {
        kind: 'any',
        children: [
          { kind: 'tag', op: 'has-all', tags: ['album'] },
          { kind: 'property', key: 'Rating', op: 'gte', values: [{ type: 'number', raw: '4' }] },
        ],
      },
    }
    vi.spyOn(localDataService, 'searchTags').mockResolvedValue(['film'])
    vi.spyOn(localDataService, 'getTagsWithProperties').mockResolvedValue(['album', 'film'])
    await openPanel()
    act(() => {
      screen.getByText('+ tag').click()
    })
    const film = await screen.findByText('film')
    act(() => {
      fireEvent.mouseDown(film)
    })
    await waitFor(() => { expect(document.querySelectorAll('.search-clause-chip')).toHaveLength(2) })
    await flushSave()
    const first = (saved[0]?.filter as { children: Array<{ tags?: string[] }> }).children[0]
    expect(first?.tags).toEqual(['album', 'film'])
  })
})


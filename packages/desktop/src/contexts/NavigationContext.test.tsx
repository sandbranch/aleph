// The path is the way you came (docs/plans/library-out-of-paths.md, §1): a
// jump opens a page with no path, marks no section when it lands in the
// Library or Pinned, and no section remembers it, so the sidebar's
// Library still opens the Library after a link opened a tagged node.

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { act, render } from '@testing-library/react'
import {
  DAYS_BLOCK_ID,
  dayBlockId,
  FAVORITES_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  monthBlockId,
  present, PROPERTIES_BLOCK_ID,
  TAGS_BLOCK_ID,
  type ActivityReport,
  type WorkspaceReload,
  yearBlockId,
} from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
// A tab opens once its page is read; the reads are the DataVersion's, so they are answered here at once.
vi.mock('../hooks/usePrefetchPage.js', () => ({ usePrefetchPage: () => () => Promise.resolve(null) }))

// The activity log's reports, caught here.
const reports = vi.hoisted(() => [] as ActivityReport[])
vi.mock('../services/activity.js', () => ({ reportActivity: (r: ActivityReport) => { reports.push(r) } }))
// The view gate's `arm`, counted: a step's fade never arms it (docs/plans/day-page-steps.md).
const gate = vi.hoisted(() => ({ arm: vi.fn() }))
vi.mock('./RevealGate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./RevealGate.js')>()
  return {
    ...actual,
    createViewGate: () => {
      const real = actual.createViewGate()
      return { ...real, arm: () => { gate.arm(); return real.arm() } }
    },
  }
})
import { FADE_HOLD_MS, NavigationProvider, jumpPathFrom, jumpPlace, seenPathFrom, settledView, useNavigationContext } from './NavigationContext.js'
import { useKeptTabs } from '../hooks/useKeptTabs.js'

type Nav = ReturnType<typeof useNavigationContext>

function mount(): { nav: () => Nav } {
  let current: Nav | null = null
  function Probe() {
    current = useNavigationContext()
    return null
  }
  render(
    <NavigationProvider>
      <Probe />
    </NavigationProvider>,
  )
  return { nav: () => present(current) }
}

describe('jumpPathFrom', () => {
  it('shows no path for a node anywhere in the outline', () => {
    expect(jumpPathFrom([LIBRARY_BLOCK_ID])).toBe(1)
    expect(jumpPathFrom([HOME_BLOCK_ID, 'people'])).toBe(2)
    expect(jumpPathFrom([DAYS_BLOCK_ID, 'y', 'm', 'd'])).toBe(4)
    expect(jumpPathFrom([FAVORITES_BLOCK_ID])).toBe(1)
  })

  it("keeps the frame of a year, a month or a day, and of a tag's or a property's page", () => {
    expect(jumpPathFrom([DAYS_BLOCK_ID, 'y', 'm'])).toBe(0)
    expect(jumpPathFrom([DAYS_BLOCK_ID])).toBe(0)
    expect(jumpPathFrom([TAGS_BLOCK_ID])).toBe(0)
    expect(jumpPathFrom([PROPERTIES_BLOCK_ID])).toBe(0)
    expect(jumpPathFrom([TAGS_BLOCK_ID, 'tag', 'fields'])).toBe(3)
  })
})

describe('settledView', () => {
  const page = (blockId: string, hoistStack: string[], pathFrom = hoistStack.length) =>
    ({ type: 'block', rootId: present(hoistStack[0]), blockId, hoistStack, pathFrom }) as const

  it('leaves a view whose node is held as it is', () => {
    const view = page('note', [HOME_BLOCK_ID, 'people'])
    expect(settledView(view, new Set(['note', 'people', HOME_BLOCK_ID]))).toBe(view)
    expect(settledView({ type: 'section', section: 'tags' }, new Set())).toEqual({ type: 'section', section: 'tags' })
  })

  it('moves a view whose node is gone to the nearest place on its path still there', () => {
    expect(settledView(page('note', [HOME_BLOCK_ID, 'people', 'ana']), new Set([HOME_BLOCK_ID, 'people']))).toEqual(
      page('people', [HOME_BLOCK_ID], 1),
    )
    // A day gone from under its month: the month's page, Calendar › year.
    expect(settledView(page('day', [DAYS_BLOCK_ID, 'y', 'm'], 0), new Set([DAYS_BLOCK_ID, 'y', 'm']))).toEqual(
      page('m', [DAYS_BLOCK_ID, 'y'], 0),
    )
  })

  it("goes to the section's start when nothing on its path is there", () => {
    expect(settledView(page('note', [HOME_BLOCK_ID, 'people']), new Set([HOME_BLOCK_ID]))).toEqual({ type: 'section', section: 'home' })
    expect(settledView(page('tag', [TAGS_BLOCK_ID]), new Set())).toEqual({ type: 'section', section: 'tags' })
  })
})

describe('seenPathFrom', () => {
  it("starts a path you saw past a Library or Pinned at its head: you didn't come through them", () => {
    expect(seenPathFrom([LIBRARY_BLOCK_ID, 'zeferino'])).toBe(1)
    expect(seenPathFrom([FAVORITES_BLOCK_ID, 'x'])).toBe(1)
    expect(seenPathFrom([HOME_BLOCK_ID, 'people'])).toBe(0)
  })
})

describe('a jump', () => {
  it('into the Library marks no section, and the Library still opens the Library', () => {
    const { nav } = mount()
    act(() => { nav().navigateToSection('library') })
    expect(nav().activeSection).toBe('library')
    act(() => { nav().navigateToSection('home') })
    // A link opens José, filed in the Library.
    act(() => { nav().navigateToBlock('jose', [LIBRARY_BLOCK_ID], 1, 'link') })
    expect(nav().activeSection).toBeNull()
    act(() => { nav().navigateToSection('library') })
    expect(nav().view).toEqual({ type: 'section', section: 'library' })
  })

  it('the Library returns to the page walked to from it', () => {
    // A page walked to from the Library has a "Library" crumb back to the
    // list, so the Library returns there, as Home does (2026-10-06).
    const { nav } = mount()
    act(() => { nav().navigateToBlock('solaris', [LIBRARY_BLOCK_ID], 0, 'link') })
    act(() => { nav().navigateToSection('home') })
    act(() => { nav().navigateToSection('library') })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'solaris', pathFrom: 0 })
  })

  it('into Pinned marks no section', () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('tarefas', [FAVORITES_BLOCK_ID], 1, 'link') })
    expect(nav().activeSection).toBeNull()
  })

  it('into Home marks Home, and Home keeps returning to where you walked', () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('projects', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToSection('calendar') })
    act(() => { nav().navigateToBlock('aleph', [HOME_BLOCK_ID, 'projects'], 2, 'link') })
    expect(nav().activeSection).toBe('home')
    act(() => { nav().navigateToSection('calendar') })
    act(() => { nav().navigateToSection('home') })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'projects', pathFrom: 0 })
  })

  it('to the page on screen, walked to, is a view of its own', () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('jose', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('jose', [HOME_BLOCK_ID], 1, 'link') })
    expect(nav().view).toMatchObject({ blockId: 'jose', pathFrom: 1 })
    act(() => { nav().navigateBack() })
    expect(nav().view).toMatchObject({ blockId: 'jose', pathFrom: 0 })
  })
})

describe('a walk', () => {
  it('from the Library page is in the Library, and the Library returns to it', () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('x', [LIBRARY_BLOCK_ID], 0, 'hoist') })
    expect(nav().activeSection).toBe('library')
    act(() => { nav().navigateToSection('home') })
    act(() => { nav().navigateToSection('library') })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'x', pathFrom: 0 })
  })
})

describe('the activity log', () => {
  it('hears each view once, with the gesture that opened it', () => {
    reports.length = 0
    const { nav } = mount()
    act(() => { nav().navigateToSection('home') })
    act(() => { nav().navigateToBlock('projects', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('projects', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateBack() })
    act(() => { nav().navigateForward() })
    expect(reports.map(r => r.kind === 'view' && [r.via, r.block])).toEqual([
      ['launch', DAYS_BLOCK_ID],
      ['section', HOME_BLOCK_ID],
      ['hoist', 'projects'],
      ['back', HOME_BLOCK_ID],
      ['forward', 'projects'],
    ])
    expect(reports[2]).toMatchObject({ stack: [HOME_BLOCK_ID], pathFrom: 0 })
  })
})

describe('jumpPlace', () => {
  it("opens a node through its one place outside the Library, with that place's path start", () => {
    expect(jumpPlace({ ancestors: [LIBRARY_BLOCK_ID, 'a'], solePlace: [HOME_BLOCK_ID, 'projects'], solePathFrom: 1 })).toEqual({
      stack: [HOME_BLOCK_ID, 'projects'],
      pathFrom: 1,
    })
    expect(jumpPlace({ ancestors: [LIBRARY_BLOCK_ID], solePlace: [HOME_BLOCK_ID] })).toEqual({ stack: [HOME_BLOCK_ID], pathFrom: 0 })
  })

  it('opens a node with no such place, or an empty one, where it lives, with no path', () => {
    expect(jumpPlace({ ancestors: [LIBRARY_BLOCK_ID, 'a'] })).toEqual({ stack: [LIBRARY_BLOCK_ID, 'a'], pathFrom: 2 })
    expect(jumpPlace({ ancestors: [LIBRARY_BLOCK_ID, 'a'], solePlace: [] })).toEqual({ stack: [LIBRARY_BLOCK_ID, 'a'], pathFrom: 2 })
    expect(jumpPlace({ ancestors: [DAYS_BLOCK_ID, 'y', 'm'] })).toEqual({ stack: [DAYS_BLOCK_ID, 'y', 'm'], pathFrom: 0 })
  })
})

describe('the tabs', () => {
  const idsOf = (n: Nav) => n.tabs.map(t => t.id)

  /** Opens two more tabs, each on a page of its own, and returns the three ids in order. */
  async function withThreeTabs() {
    const harness = mount()
    act(() => { harness.nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    await act(async () => { await harness.nav().openInNewTab('second', [HOME_BLOCK_ID]) })
    await act(async () => { await harness.nav().openInNewTab('third', [HOME_BLOCK_ID]) })
    return harness
  }

  it('opens a tab after the active one, shows it, and keeps the others as they were left', async () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    expect(nav().tabs).toHaveLength(1)
    const firstTab = nav().activeTabId
    await act(async () => { await nav().openInNewTab('second', [HOME_BLOCK_ID]) })
    expect(nav().tabs).toHaveLength(2)
    expect(nav().activeTabId).not.toBe(firstTab)
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'second' })
    expect(nav().tabs[0]?.id).toBe(firstTab)
    expect(nav().tabs[0]?.view).toMatchObject({ blockId: 'first' })
  })

  it('switches to a tab, with its page as it was left and its own way back', async () => {
    const { nav } = mount()
    act(() => { nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('deeper', [HOME_BLOCK_ID, 'first'], 1, 'hoist') })
    const firstTab = nav().activeTabId
    await act(async () => { await nav().openInNewTab('other', [HOME_BLOCK_ID]) })
    expect(nav().canGoBack).toBe(false)
    act(() => { nav().switchTab(firstTab) })
    expect(nav().activeTabId).toBe(firstTab)
    expect(nav().view).toMatchObject({ blockId: 'deeper' })
    expect(nav().canGoBack).toBe(true)
  })

  it('does nothing when the tab asked for is the one showing', async () => {
    reports.length = 0
    const { nav } = await withThreeTabs()
    const before = reports.length
    expect(nav().lastMove).toBe('push')
    act(() => { nav().switchTab(nav().activeTabId) })
    expect(reports).toHaveLength(before)
    expect(nav().lastMove).toBe('push')
    expect(nav().view).toMatchObject({ blockId: 'third' })
  })

  it('cycles forward and back through the tabs, wrapping at the ends', async () => {
    const { nav } = await withThreeTabs()
    const [a, b, c] = idsOf(nav())
    expect(nav().activeTabId).toBe(c)
    act(() => { nav().cycleTab(1) })
    expect(nav().activeTabId).toBe(a)
    act(() => { nav().cycleTab(-1) })
    expect(nav().activeTabId).toBe(c)
    act(() => { nav().cycleTab(-1) })
    expect(nav().activeTabId).toBe(b)
  })

  it('cycles nowhere with one tab', () => {
    const { nav } = mount()
    const only = nav().activeTabId
    act(() => { nav().cycleTab(1) })
    expect(nav().activeTabId).toBe(only)
    expect(nav().tabs).toHaveLength(1)
  })

  it('closes the active tab and shows the one that took its place, the last one when it was last', async () => {
    const { nav } = await withThreeTabs()
    const [a, b] = idsOf(nav())
    act(() => { nav().closeTab() })
    expect(idsOf(nav())).toEqual([a, b])
    expect(nav().activeTabId).toBe(b)
    act(() => { nav().switchTab(a ?? '') })
    act(() => { nav().closeTab() })
    expect(idsOf(nav())).toEqual([b])
    expect(nav().activeTabId).toBe(b)
  })

  it('closes a tab that is not showing and leaves the shown one as it is', async () => {
    const { nav } = await withThreeTabs()
    const [a, b, c] = idsOf(nav())
    act(() => { nav().closeTab(a) })
    expect(idsOf(nav())).toEqual([b, c])
    expect(nav().activeTabId).toBe(c)
    expect(nav().view).toMatchObject({ blockId: 'third' })
  })

  it('takes the tabs in the order a drag gives them, and refuses an order that drops or invents one', async () => {
    const { nav } = await withThreeTabs()
    const [a, b, c] = idsOf(nav())
    act(() => { nav().reorderTabs([c ?? '', a ?? '', b ?? '']) })
    expect(idsOf(nav())).toEqual([c, a, b])
    act(() => { nav().reorderTabs([a ?? '', b ?? '']) })
    expect(idsOf(nav())).toEqual([c, a, b])
    act(() => { nav().reorderTabs([a ?? '', b ?? '', 'tab-unknown']) })
    expect(idsOf(nav())).toEqual([c, a, b])
  })
})

describe('a reload that deleted a node', () => {
  const reload: WorkspaceReload = { changed: [], headings: 1, conflicts: 0, places: [], at: 1, versioned: true }
  const flush = () => act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mountWithReload(held: string[]) {
    let fire: () => void = () => {}
    vi.spyOn(localDataService, 'onWorkspaceReloaded').mockImplementation(callback => {
      fire = () => { callback(reload) }
      return () => {}
    })
    const existing = vi.spyOn(localDataService, 'existingBlocks').mockImplementation(ids => Promise.resolve(ids.filter(id => held.includes(id))))
    return { ...mount(), fire: () => { fire() }, existing }
  }

  it('moves the page on screen, the way back and the other tabs up their paths to the nearest node still there', async () => {
    const { nav, fire } = mountWithReload([HOME_BLOCK_ID, 'people'])
    act(() => { nav().navigateToBlock('people', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 1, 'hoist') })
    const firstTab = nav().activeTabId
    await act(async () => { await nav().openInNewTab('ana', [HOME_BLOCK_ID, 'people']) })
    act(() => { nav().switchTab(firstTab) })
    expect(nav().view).toMatchObject({ blockId: 'ana' })
    act(() => { fire() })
    await flush()
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people', hoistStack: [HOME_BLOCK_ID] })
    expect(nav().tabs[1]?.view).toMatchObject({ type: 'block', blockId: 'people' })
    expect(nav().tabs[0]?.view).toMatchObject({ blockId: 'people' })
  })

  it('moves the views behind the page too, so Back lands where the node still is', async () => {
    const { nav, fire } = mountWithReload([HOME_BLOCK_ID, 'people'])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 1, 'hoist') })
    act(() => { nav().navigateToBlock('people', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { fire() })
    await flush()
    act(() => { nav().navigateBack() })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people', hoistStack: [HOME_BLOCK_ID] })
  })

  it('moves the views ahead of the page, so Forward lands where the node still is', async () => {
    const { nav, fire } = mountWithReload([HOME_BLOCK_ID, 'people'])
    act(() => { nav().navigateToBlock('people', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 1, 'hoist') })
    act(() => { nav().navigateBack() })
    act(() => { fire() })
    await flush()
    act(() => { nav().navigateForward() })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people' })
  })

  it('moves the view a section keeps, so the sidebar returns to where the node still is', async () => {
    const { nav, fire } = mountWithReload([HOME_BLOCK_ID, 'people'])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 0, 'hoist') })
    act(() => { nav().navigateToSection('calendar') })
    act(() => { fire() })
    await flush()
    act(() => { nav().navigateToSection('home') })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people' })
  })

  it('moves a view whose whole path is gone to its section', async () => {
    const { nav, fire } = mountWithReload([])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 2, 'hoist') })
    act(() => { fire() })
    await flush()
    expect(nav().view).toEqual({ type: 'section', section: 'home' })
  })

  it('leaves the views alone when every node they name is still there', async () => {
    const { nav, fire } = mountWithReload([HOME_BLOCK_ID, 'people', 'ana'])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 2, 'hoist') })
    const shown = nav().view
    const tabs = nav().tabs
    act(() => { fire() })
    await flush()
    expect(nav().view).toBe(shown)
    expect(nav().tabs).toBe(tabs)
  })
})

describe('a delete for good from outside the page (backlog #2049)', () => {
  const flush = () => act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  function mountWithTrash(held: string[]) {
    let fire: (named: ReadonlySet<string> | null) => void = () => {}
    vi.spyOn(localDataService, 'onTrashChange').mockImplementation(callback => {
      fire = callback
      return () => {}
    })
    const existing = vi.spyOn(localDataService, 'existingBlocks').mockImplementation(ids => Promise.resolve(ids.filter(id => held.includes(id))))
    return { ...mount(), fire: (named: string[] | null) => { fire(named === null ? null : new Set(named)) }, existing }
  }

  it('moves the page on screen and the way back up their paths', async () => {
    const { nav, fire } = mountWithTrash([HOME_BLOCK_ID, 'people'])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 0, 'hoist') })
    act(() => { nav().navigateToBlock('people', [HOME_BLOCK_ID], 0, 'hoist') })
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 0, 'hoist') })
    act(() => { fire(['ana']) })
    await flush()
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people', hoistStack: [HOME_BLOCK_ID] })
    act(() => { nav().navigateBack() })
    act(() => { nav().navigateBack() })
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people' })
  })

  it('asks the index nothing when the change set names no node on a path', async () => {
    const { nav, fire, existing } = mountWithTrash([])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 0, 'hoist') })
    act(() => { fire(['a row elsewhere']) })
    await flush()
    expect(existing).not.toHaveBeenCalled()
    expect(nav().view).toMatchObject({ blockId: 'ana' })
  })

  it('stays on a page that is only in the trash, whose block the index still holds', async () => {
    const { nav, fire, existing } = mountWithTrash([HOME_BLOCK_ID, 'people', 'ana'])
    act(() => { nav().navigateToBlock('ana', [HOME_BLOCK_ID, 'people'], 0, 'hoist') })
    const shown = nav().view
    act(() => { fire(['ana']) })
    await flush()
    expect(existing).toHaveBeenCalledTimes(1)
    expect(nav().view).toBe(shown)
  })
})

describe('the tabs kept across launches (backlog #141)', () => {
  const WS = '/workspaces/kept'
  const flush = () => act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  function mountKept(held: string[]): { nav: () => Nav } {
    vi.spyOn(localDataService, 'existingBlocks').mockImplementation(ids => Promise.resolve(ids.filter(id => held.includes(id))))
    let current: Nav | null = null
    function Probe() {
      current = useNavigationContext()
      return null
    }
    function Window() {
      const kept = useKeptTabs(WS)
      return (
        <NavigationProvider initialTabs={kept.initialTabs} onTabsChange={kept.onTabsChange}>
          <Probe />
        </NavigationProvider>
      )
    }
    render(<Window />)
    return { nav: () => present(current) }
  }

  it('opens on the tabs the last launch left, the one in front in front', () => {
    localStorage.setItem(`aleph:tabs:${WS}`, JSON.stringify({
      views: [
        { type: 'section', section: 'calendar' },
        { type: 'block', rootId: HOME_BLOCK_ID, blockId: 'project', hoistStack: [HOME_BLOCK_ID], pathFrom: 0 },
      ],
      active: 1,
    }))
    const { nav } = mountKept([HOME_BLOCK_ID, 'project'])
    expect(nav().tabs.map(t => t.view)).toMatchObject([{ section: 'calendar' }, { blockId: 'project' }])
    expect(nav().activeTabId).toBe(nav().tabs[1]?.id)
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'project' })
  })

  it('keeps the tabs as they change, the page in front as it is now', async () => {
    const { nav } = mountKept([HOME_BLOCK_ID])
    act(() => { nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    await act(async () => { await nav().openInNewTab('second', [HOME_BLOCK_ID]) })
    act(() => { nav().navigateToBlock('deeper', [HOME_BLOCK_ID, 'second'], 0, 'hoist') })
    const kept = JSON.parse(localStorage.getItem(`aleph:tabs:${WS}`) ?? 'null') as { views: Array<{ blockId: string }>; active: number }
    expect(kept.views.map(v => v.blockId)).toEqual(['first', 'deeper'])
    expect(kept.active).toBe(1)
  })

  it('settles a kept page whose node is gone up its path, as a reload does', async () => {
    localStorage.setItem(`aleph:tabs:${WS}`, JSON.stringify({
      views: [{ type: 'block', rootId: HOME_BLOCK_ID, blockId: 'gone', hoistStack: [HOME_BLOCK_ID, 'people'], pathFrom: 0 }],
      active: 0,
    }))
    const { nav } = mountKept([HOME_BLOCK_ID, 'people'])
    await flush()
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people', hoistStack: [HOME_BLOCK_ID] })
  })

  it('keeps a kept page on a day the open dropped, the day made again by its date (#1350)', async () => {
    const [year, month, day] = [yearBlockId(2026), monthBlockId(2026, 9), dayBlockId(2026, 9, 26)]
    localStorage.setItem(`aleph:tabs:${WS}`, JSON.stringify({
      views: [{ type: 'block', rootId: DAYS_BLOCK_ID, blockId: day, hoistStack: [DAYS_BLOCK_ID, year, month], pathFrom: 0 }],
      active: 0,
    }))
    // The open dropped the day, its month and its year: the files hold no row on them.
    const made = vi.spyOn(localDataService, 'getOrCreateDate').mockResolvedValue({ yearId: year, monthId: month, dayId: day })
    const { nav } = mountKept([DAYS_BLOCK_ID])
    await flush()
    await flush()
    expect(made).toHaveBeenCalledWith(2026, 9, 26)
    expect(nav().view).toMatchObject({ type: 'block', blockId: day, hoistStack: [DAYS_BLOCK_ID, year, month] })
  })

  it('moves a kept page on a day up its path where no day is made (a past version)', async () => {
    const [year, month, day] = [yearBlockId(2026), monthBlockId(2026, 9), dayBlockId(2026, 9, 26)]
    localStorage.setItem(`aleph:tabs:${WS}`, JSON.stringify({
      views: [{ type: 'block', rootId: DAYS_BLOCK_ID, blockId: day, hoistStack: [DAYS_BLOCK_ID, year, month], pathFrom: 0 }],
      active: 0,
    }))
    vi.spyOn(localDataService, 'getOrCreateDate').mockRejectedValue(new Error('2026-9-26, not in this version'))
    const { nav } = mountKept([DAYS_BLOCK_ID, year, month])
    await flush()
    await flush()
    expect(nav().view).toMatchObject({ type: 'block', blockId: month, hoistStack: [DAYS_BLOCK_ID, year] })
  })

  it('opens on Today with nothing kept, and keeps nothing for a window that keeps no tabs', () => {
    const { nav } = mount()
    expect(nav().view).toEqual({ type: 'section', section: 'calendar' })
    act(() => { nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    expect(localStorage.length).toBe(0)
  })
})

describe('a closed tab reopened (backlog #141)', () => {
  const flush = () => act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('comes back where it stood, with its page and its way back, the last closed first', async () => {
    vi.spyOn(localDataService, 'existingBlocks').mockImplementation(ids => Promise.resolve([...ids]))
    const { nav } = mount()
    act(() => { nav().navigateToBlock('first', [HOME_BLOCK_ID], 0, 'hoist') })
    await act(async () => { await nav().openInNewTab('second', [HOME_BLOCK_ID]) })
    act(() => { nav().navigateToBlock('deeper', [HOME_BLOCK_ID, 'second'], 1, 'hoist') })
    await act(async () => { await nav().openInNewTab('third', [HOME_BLOCK_ID]) })
    const [a, b] = nav().tabs.map(t => t.id)
    expect(nav().hasClosedTab()).toBe(false)
    act(() => { nav().closeTab(b) })
    act(() => { nav().closeTab(a) })
    expect(nav().tabs.map(t => t.view)).toMatchObject([{ blockId: 'third' }])
    expect(nav().hasClosedTab()).toBe(true)

    act(() => { nav().reopenTab() })
    await flush()
    expect(nav().tabs.map(t => t.view)).toMatchObject([{ blockId: 'first' }, { blockId: 'third' }])
    expect(nav().view).toMatchObject({ blockId: 'first' })

    act(() => { nav().reopenTab() })
    await flush()
    expect(nav().tabs.map(t => t.view)).toMatchObject([{ blockId: 'first' }, { blockId: 'deeper' }, { blockId: 'third' }])
    expect(nav().view).toMatchObject({ blockId: 'deeper' })
    expect(nav().canGoBack).toBe(true)
    expect(nav().hasClosedTab()).toBe(false)
  })

  it('does nothing with no tab closed, and moves a page whose node went meanwhile up its path', async () => {
    vi.spyOn(localDataService, 'existingBlocks').mockImplementation(ids => Promise.resolve(ids.filter(id => id !== 'gone')))
    const { nav } = mount()
    act(() => { nav().reopenTab() })
    await flush()
    expect(nav().tabs).toHaveLength(1)
    // The tab opens once its page is read, so the open is awaited before the close.
    await act(async () => { await nav().openInNewTab('gone', [HOME_BLOCK_ID, 'people']) })
    act(() => { nav().closeTab() })
    act(() => { nav().reopenTab() })
    await flush()
    expect(nav().view).toMatchObject({ type: 'block', blockId: 'people' })
  })
})

// A day's step fades with no wait and is cut by the next one; a plain switch
// keeps its gate (docs/plans/day-page-steps.md, decisions 3 to 5; #1502).
describe('crossFade', () => {
  interface Started {
    callback: () => void | Promise<void>
    skipTransition: Mock
    finish: () => void
  }
  let started: Started[]

  beforeEach(() => {
    started = []
    gate.arm.mockClear()
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: vi.fn((callback: () => void | Promise<void>) => {
        let finish = () => {}
        const finished = new Promise<void>((resolve) => { finish = resolve })
        const transition = { callback, skipTransition: vi.fn(), finished, finish }
        started.push(transition)
        return transition
      }),
    })
  })

  afterEach(() => {
    Reflect.deleteProperty(document, 'startViewTransition')
    document.documentElement.classList.remove('view-fading')
    vi.restoreAllMocks()
  })

  const fading = () => document.documentElement.classList.contains('view-fading')
  /** The fake frame: the browser has taken the old picture and runs the callback. */
  const frame = (at: number) => act(async () => { await present(started[at]).callback() })
  const finish = (at: number) => act(async () => { present(started[at]).finish() })

  it('fades a step with no wait: the update runs in the callback, and the view gate is never armed', async () => {
    const { nav } = mount()
    const ran: number[] = []
    act(() => { nav().crossFade(() => { ran.push(1) }, { step: true }) })
    expect(started).toHaveLength(1)
    expect(fading()).toBe(true)
    expect(ran).toEqual([])
    await frame(0)
    expect(ran).toEqual([1])
    expect(gate.arm).not.toHaveBeenCalled()
  })

  it('still arms the view gate for a plain switch', async () => {
    const { nav } = mount()
    act(() => { nav().crossFade(() => {}) })
    await frame(0)
    expect(gate.arm).toHaveBeenCalledTimes(1)
  })

  it('cuts the running fade for a step: the update runs at once, with no new transition and no fade left on the page', async () => {
    const { nav } = mount()
    const ran: number[] = []
    act(() => { nav().crossFade(() => { ran.push(1) }, { step: true }) })
    await frame(0)
    act(() => { nav().crossFade(() => { ran.push(2) }, { step: true }) })
    expect(present(started[0]).skipTransition).toHaveBeenCalledTimes(1)
    expect(started).toHaveLength(1)
    expect(ran).toEqual([1, 2])
    expect(fading()).toBe(false)
  })

  it('applies a step whose callback has not run before the next one, in order, and the late callback runs nothing', async () => {
    const { nav } = mount()
    const ran: number[] = []
    act(() => { nav().crossFade(() => { ran.push(1) }, { step: true }) })
    act(() => { nav().crossFade(() => { ran.push(2) }, { step: true }) })
    expect(ran).toEqual([1, 2])
    expect(started).toHaveLength(1)
    await frame(0)
    expect(ran).toEqual([1, 2])
  })

  it('lands a step at once within the fade’s length of the last step’s landing, and fades one after it', async () => {
    const now = vi.spyOn(performance, 'now')
    const { nav } = mount()
    const ran: number[] = []
    now.mockReturnValue(1000)
    act(() => { nav().crossFade(() => { ran.push(1) }, { step: true }) })
    await frame(0)
    await finish(0)
    expect(fading()).toBe(false)
    now.mockReturnValue(1100)
    act(() => { nav().crossFade(() => { ran.push(2) }, { step: true }) })
    expect(started).toHaveLength(1)
    expect(ran).toEqual([1, 2])
    now.mockReturnValue(1100 + 300)
    act(() => { nav().crossFade(() => { ran.push(3) }, { step: true }) })
    expect(started).toHaveLength(2)
    expect(fading()).toBe(true)
  })

  // A view transition draws no frame until its update settles, and Chromium
  // gives it up only after 4 s: a layout's switch that waited on a frame held
  // the window that long (backlog #1646). However long the update takes, the
  // fade lets the window go at its bound.
  it('lets the window go at FADE_HOLD_MS when the update never settles', async () => {
    const { nav } = mount()
    act(() => { nav().crossFade(() => new Promise<void>(() => {})) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let released = false
      void Promise.resolve(present(started[0]).callback()).then(() => { released = true })
      await vi.advanceTimersByTimeAsync(FADE_HOLD_MS - 10)
      expect(released).toBe(false)
      await vi.advanceTimersByTimeAsync(20)
      expect(released).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets the window go as soon as a quick update and its view have landed, well before the bound', async () => {
    const { nav } = mount()
    act(() => { nav().crossFade(async () => { await Promise.resolve() }) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let released = false
      void Promise.resolve(present(started[0]).callback()).then(() => { released = true })
      await vi.advanceTimersByTimeAsync(10)
      expect(released).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps both of two plain switches in a row, in order, the second skipping the first', async () => {
    const { nav } = mount()
    const ran: number[] = []
    act(() => { nav().crossFade(() => { ran.push(1) }) })
    act(() => { nav().crossFade(() => { ran.push(2) }) })
    expect(present(started[0]).skipTransition).toHaveBeenCalledTimes(1)
    expect(started).toHaveLength(2)
    await frame(0)
    await frame(1)
    expect(ran).toEqual([1, 2])
  })
})

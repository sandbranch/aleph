import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { localDataService } from '../services/local-data-service.js'
import { NO_TABS, dropTab, orderTabs, putTab, showTab, type SideTab, type SideTabId, type SideTabs, type SideViewId } from '../lib/side-tabs.js'
import type { HelperTool } from './HelperPaneContext.js'
import { blockView, heldBlocks, jumpPlace, settledView, useNavigationContext, type AppView } from './NavigationContext.js'
import { useEndWritingMode } from './WritingModeContext.js'
import { keepSide, readKeptSide, type KeptSide } from '../lib/kept-tabs.js'

// The split's side pane (W3, docs/plans/tabs-and-windows.md; a tab per
// feature since side-pane-tabs, docs/plans/side-pane-tabs.md): a second view
// on the right of the window. It holds a tab per feature, at most one of
// each: the Page tab (Open to the side, Shift+click), the Map tab (a pin's
// location) and a tab per tool, Connect… the first. A page and a location
// have their own Back and Forward, as a tab has. The keys that walk a view,
// and Cmd+W, act on the tab in front while the caret is in the pane. The
// tab list's rules are `lib/side-tabs.ts`; this is the shell around them.

/** What a view tab hands the window: its walks, for the keys and the bar. */
export interface SidePaneHandle {
  jumpToBlock: (blockId: string, opts?: { fresh?: boolean }) => Promise<void>
  back: () => void
  forward: () => void
}

/** What the bar reads of a view tab: its name and its walks. */
export interface SideTabInfo {
  title: string
  /** The page it shows, none for a section. */
  page: string | null
  /** The view itself, for what a drag of rows onto the tab finds (lib/drop-page.ts). */
  view: AppView
  canGoBack: boolean
  canGoForward: boolean
}

interface SidePaneValue {
  /** False where there is no pane to open: quick capture's window. */
  available: boolean
  /** The tabs, in the strip's order; none, no pane. */
  tabs: readonly SideTab[]
  /** The tab in front. */
  activeId: SideTabId | null
  /** A page to the side: the Page tab walks to it, or is made. */
  openToSide: (blockId: string) => Promise<void>
  /** A pin's location: the Map tab's page is replaced, or the tab made. */
  openFromMap: (blockId: string) => Promise<void>
  /** A tool in its tab: a second one replaces the first. */
  showTool: (tool: HelperTool) => void
  switchTab: (id: SideTabId) => void
  /** Closes a tab; the one in front without an id. The pane goes with its last. */
  closeTab: (id?: SideTabId) => void
  reorderTabs: (ids: readonly SideTabId[]) => void
  /** A view tab says how to walk it; null as it goes. */
  register: (id: SideViewId, handle: SidePaneHandle | null) => void
  /** A view tab says what the bar shows of it; null as it goes. */
  report: (id: SideViewId, info: SideTabInfo | null) => void
  /** A view tab says which page it shows now, for the pane kept across launches (backlog #141). */
  noteView: (id: SideViewId, view: AppView) => void
  /** The tab in front walks, when it is a page or a location. */
  back: () => void
  forward: () => void
  /** Whether the tab in front closed with the focus in the pane, once: the next tab takes the focus. */
  takeRefocus: () => boolean
  /** The tab in front's walks, when the caret is in the pane and it is a page or a location. */
  focusedPane: () => SidePaneHandle | null
  /**
   * A new tab in the main view, the window's tabs: what Open in new tab
   * does from inside the pane, whose own view has no tabs (2026-11-17).
   */
  openInMainTab: (blockId: string, ancestorIds?: readonly string[]) => Promise<void>
  /**
   * The node opened in the main view, where it lives, as a jump: what Shift
   * does from inside the pane, Shift meaning the other pane from either side
   * (your answer, 2026-11-18), and the pane's menu's Open in main view.
   */
  openInMainView: (blockId: string) => Promise<void>
}

const NONE: SidePaneValue = {
  available: false,
  tabs: NO_TABS.tabs,
  activeId: null,
  openToSide: async () => {},
  openFromMap: async () => {},
  showTool: () => {},
  switchTab: () => {},
  closeTab: () => {},
  reorderTabs: () => {},
  register: () => {},
  report: () => {},
  noteView: () => {},
  back: () => {},
  forward: () => {},
  takeRefocus: () => false,
  focusedPane: () => null,
  openInMainTab: async () => {},
  openInMainView: async () => {},
}

const SidePaneContext = createContext<SidePaneValue>(NONE)

type SideInfos = Partial<Record<SideViewId, SideTabInfo>>

const NO_INFOS: SideInfos = {}

/**
 * What the view tabs report, read by the pane's bar alone: a second context,
 * so the rows that call `useSidePane()` (through `useOpenElsewhere` and
 * `BlockMenu`) don't render again on each walk in the pane.
 */
const SidePaneInfoContext = createContext<SideInfos>(NO_INFOS)

/** True inside the side pane: its menus offer no Open to the side, and a new tab opens in the main view. */
const InsideSidePane = createContext(false)

export function InsideSidePaneProvider({ children }: { children: React.ReactNode }) {
  return <InsideSidePane.Provider value={true}>{children}</InsideSidePane.Provider>
}

/** Whether this surface is inside the side pane. */
export function useInSidePane(): boolean {
  return useContext(InsideSidePane)
}

/** Whether the focus is inside the side pane. */
export function focusInSidePane(): boolean {
  return document.activeElement?.closest('.side-pane') != null
}

function sameInfo(a: SideTabInfo | undefined, b: SideTabInfo): boolean {
  return a?.title === b.title && a.page === b.page && a.view === b.view && a.canGoBack === b.canGoBack && a.canGoForward === b.canGoForward
}

/**
 * `keepAs`: the workspace whose side pane this window keeps on this
 * computer, its tabs and the page each shows (backlog #141); null keeps
 * nothing.
 */
export function SidePaneProvider({ children, keepAs = null }: { children: React.ReactNode; keepAs?: string | null }) {
  // Under the main view's navigation: its tabs are the window's.
  const { openInNewTab: openInMainTab, jumpToBlock } = useNavigationContext()
  const [state, setState] = useState<SideTabs>(NO_TABS)
  // Every change goes through `commit`, so a call in the same tick as another reads the first's result.
  const stateRef = useRef<SideTabs>(NO_TABS)
  // The page each view tab shows now: its `view` is the one it opened on.
  const shown = useRef(new Map<SideViewId, AppView>())
  const keep = useCallback(() => {
    if (keepAs === null) return
    const s = stateRef.current
    keepSide(keepAs, s.tabs.length === 0 ? null : {
      tabs: s.tabs.map((t) => (t.kind === 'view' ? { kind: 'view', id: t.id, view: shown.current.get(t.id) ?? t.view } : { kind: 'tool', id: t.id, tool: t.tool })),
      activeId: s.activeId,
      recent: [...s.recent],
    })
  }, [keepAs])
  const commit = useCallback((next: SideTabs) => {
    stateRef.current = next
    for (const id of shown.current.keys()) if (!next.tabs.some((t) => t.id === id)) shown.current.delete(id)
    setState(next)
    keep()
  }, [keep])
  const noteView = useCallback((id: SideViewId, view: AppView) => {
    shown.current.set(id, view)
    keep()
  }, [keep])
  // What is opened in the pane has to show, so opening it ends writing mode,
  // which fades the pane out (backlog #1979).
  const endWriting = useEndWritingMode()
  const handles = useRef(new Map<SideViewId, SidePaneHandle>())
  const opens = useRef(0)
  // The pane as the last launch left it, once its nodes are checked: a page
  // whose node is gone moves up its path, as a reload moves it, and a tool
  // asking about a node gone closes. A pane opened before the check lands
  // stays as it was opened.
  useEffect(() => {
    if (keepAs === null) return
    const kept: KeptSide | null = readKeptSide(keepAs)
    if (kept === null) return
    let gone = false
    const ids = [...new Set(kept.tabs.flatMap((t) => (t.kind === 'tool' ? [t.tool.from] : t.view.type === 'block' ? [t.view.blockId, ...t.view.hoistStack] : [])))]
    void heldBlocks(ids).then((held) => {
      if (gone || stateRef.current.tabs.length > 0) return
      const tabs: SideTab[] = kept.tabs.flatMap((t): SideTab[] =>
        t.kind === 'view'
          ? [{ kind: 'view', id: t.id, key: ++opens.current, view: settledView(t.view, held) }]
          : held.has(t.tool.from) ? [{ kind: 'tool', id: t.id, key: ++opens.current, tool: t.tool }] : [],
      )
      if (tabs.length === 0) return
      const ids = new Set<SideTabId>(tabs.map((t) => t.id))
      const recent = kept.recent.filter((r) => ids.has(r))
      const activeId = kept.activeId !== null && ids.has(kept.activeId) ? kept.activeId : (recent[recent.length - 1] ?? tabs[0]?.id ?? null)
      commit({ tabs, activeId, recent })
    }, () => {})
    return () => { gone = true }
  }, [keepAs, commit])
  const refocus = useRef(false)
  const [infos, setInfos] = useState<SideInfos>(NO_INFOS)

  /** The view a page opens on, where it lives; null when it has none (gone, or trashed). */
  const viewOf = useCallback(async (blockId: string): Promise<AppView | null> => {
    let place: { stack: string[]; pathFrom: number }
    try {
      place = jumpPlace(await localDataService.getBlockBreadcrumbs(blockId))
    } catch {
      return null // why: in the trash, or gone.
    }
    return blockView(blockId, place.stack, place.stack.length === 0 ? 0 : place.pathFrom)
  }, [])

  /** A view tab walks to the block, or is made on it. */
  const openIn = useCallback(async (id: SideViewId, blockId: string, opts?: { fresh?: boolean }) => {
    const handle = handles.current.get(id)
    if (handle !== undefined && stateRef.current.tabs.some((t) => t.id === id)) {
      endWriting()
      commit(showTab(stateRef.current, id))
      await handle.jumpToBlock(blockId, opts)
      return
    }
    const view = await viewOf(blockId)
    if (view === null) return
    endWriting()
    commit(putTab(stateRef.current, { kind: 'view', id, key: ++opens.current, view }))
  }, [commit, viewOf, endWriting])

  const openToSide = useCallback((blockId: string) => openIn('page', blockId), [openIn])
  const openFromMap = useCallback((blockId: string) => openIn('map', blockId, { fresh: true }), [openIn])

  const showTool = useCallback((tool: HelperTool) => {
    endWriting()
    commit(putTab(stateRef.current, { kind: 'tool', id: tool.kind, key: ++opens.current, tool }))
  }, [commit, endWriting])

  const switchTab = useCallback((id: SideTabId) => { commit(showTab(stateRef.current, id)) }, [commit])

  const closeTab = useCallback((id?: SideTabId) => {
    const s = stateRef.current
    const target = id ?? s.activeId
    if (target === null) return
    const next = dropTab(s, target)
    // The tab that comes forward takes the focus the front one held; with no tab left there is none to take it.
    if (target === s.activeId) refocus.current = next.tabs.length > 0 && focusInSidePane()
    commit(next)
  }, [commit])

  const reorderTabs = useCallback((ids: readonly SideTabId[]) => { commit(orderTabs(stateRef.current, ids)) }, [commit])

  const register = useCallback((id: SideViewId, h: SidePaneHandle | null) => {
    if (h === null) handles.current.delete(id)
    else handles.current.set(id, h)
  }, [])

  const report = useCallback((id: SideViewId, info: SideTabInfo | null) => {
    setInfos((prev) => {
      if (info === null) {
        if (!(id in prev)) return prev
        const { [id]: _gone, ...rest } = prev
        return rest
      }
      if (sameInfo(prev[id], info)) return prev
      return { ...prev, [id]: info }
    })
  }, [])

  const frontHandle = useCallback((): SidePaneHandle | null => {
    const active = stateRef.current.activeId
    return active === 'page' || active === 'map' ? (handles.current.get(active) ?? null) : null
  }, [])
  const back = useCallback(() => frontHandle()?.back(), [frontHandle])
  const forward = useCallback(() => frontHandle()?.forward(), [frontHandle])

  const takeRefocus = useCallback(() => {
    const was = refocus.current
    refocus.current = false
    return was
  }, [])

  const focusedPane = useCallback(() => (focusInSidePane() ? frontHandle() : null), [frontHandle])

  const openInMainView = useCallback(async (blockId: string) => {
    await jumpToBlock(blockId, 'link')
  }, [jumpToBlock])

  const value = useMemo<SidePaneValue>(
    () => ({
      available: true,
      tabs: state.tabs,
      activeId: state.activeId,
      openToSide, openFromMap, showTool, switchTab, closeTab, reorderTabs,
      register, report, noteView, back, forward, takeRefocus, focusedPane, openInMainTab, openInMainView,
    }),
    [state, openToSide, openFromMap, showTool, switchTab, closeTab, reorderTabs, register, report, noteView, back, forward, takeRefocus, focusedPane, openInMainTab, openInMainView],
  )
  return (
    <SidePaneContext.Provider value={value}>
      <SidePaneInfoContext.Provider value={infos}>{children}</SidePaneInfoContext.Provider>
    </SidePaneContext.Provider>
  )
}

export function useSidePane(): SidePaneValue {
  return useContext(SidePaneContext)
}

/** What the view tabs report, for the pane's bar. */
export function useSidePaneInfo(): SideInfos {
  return useContext(SidePaneInfoContext)
}

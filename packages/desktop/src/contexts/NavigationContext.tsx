import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  TAGS_BLOCK_ID,
  type ActivityReport,
  type ActivityVia, dateOfId, present,
  now, nowDate, weekStartOf } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { readCalendarContinuous } from '../hooks/useCalendarView.js'
import { closeWindow } from '../lib/ipc.js'
import { historyScope } from '../lib/history-scope.js'
import { isoOf } from '../lib/day-stream.js'
import { reportActivity } from '../services/activity.js'
import { splitRowSpan } from '../hooks/useRowFocusLog.js'
import { MOTION } from '../lib/motion.js'
import { usePrefetchPage } from '../hooks/usePrefetchPage.js'
import { createViewGate, RevealGateProvider } from './RevealGate.js'

export type Section = 'home' | 'calendar' | 'library' | 'tags' | 'properties' | 'graph' | 'map' | 'trash'

export type AppView =
  | { type: 'section'; section: Section; focusBlockId?: string }
  /**
   * The weekly review (docs/plans/weekly-review.md): the week that starts on
   * `week`, a Monday's date, or this week for null, which moves on with the
   * days.
   */
  | { type: 'review'; week: string | null }
  | {
      type: 'block'
      rootId: string
      blockId: string
      /**
       * The place the page shows the block through, root first: the title's
       * row menu acts on the placement under its last entry, and its first
       * is the root.
       */
      hoistStack: string[]
      /**
       * Where the way you came starts in `hoistStack`: the path above the
       * page is the stack from here on (docs/plans/library-out-of-paths.md,
       * §1). 0 for a walk from a section's root, `hoistStack.length` for a
       * jump (a link, Cmd+F, the graph, a pin), which shows no path.
       */
      pathFrom: number
    }
  /** "Connect X to Y" (TQ1, docs/plans/trail-queries.md): the paths between two blocks. */

/**
 * How the current view was reached: Back, Forward and a return to a tab give
 * back its scroll.
 */
export type NavigationMove = 'push' | 'back' | 'forward' | 'tab'

/** The jumps: a gesture with no "from" in the outline, by where it started. */
export type JumpVia = Extract<ActivityVia, 'link' | 'search' | 'pin' | 'recent' | 'graph-node' | 'map-pin' | 'clause' | 'random'>

interface NavigationContextValue {
  view: AppView
  lastMove: NavigationMove
  /** The section the view is in, or null for a jump into the Library or Pinned. */
  activeSection: Section | null
  navigateToSection: (section: Section, opts?: { resetToRoot?: boolean }) => void
  navigateToGraphFocused: (blockId: string) => void
  /** Opens the weekly review on the week of `week`, this week for null. */
  navigateToReview: (week: string | null) => void
  /** Opens the answer to "connect X to Y" as a page (TQ1). */
  navigateToTag: (tag: string) => void
  /**
   * Opens a block through `fullPath`, the path starting at `pathFrom`. `via`
   * is the gesture, for the activity log.
   */
  navigateToBlock: (blockId: string, fullPath: string[], pathFrom: number, via: ActivityVia) => void
  /**
   * Opens a block from a gesture with no "from" in the outline: where it
   * lives, with no path. Back returns to the page you left.
   */
  /**
   * Opens a block as a jump; false when it has no page (gone, or trashed).
   * `fresh` leaves no way back: Back and Forward are cleared, as the side
   * pane's Map tab does when a pin replaces its location (side-pane-tabs).
   */
  jumpToBlock: (blockId: string, via: JumpVia, opts?: { fresh?: boolean }) => Promise<boolean>
  /** The jump's first half: where it goes, read now, and pushed when the caller says (History's switch). */
  readJump: (blockId: string) => Promise<((via: JumpVia, opts?: { fresh?: boolean }) => void) | null>
  navigateBack: () => void
  navigateForward: () => void
  canGoBack: boolean
  canGoForward: boolean
  /**
   * Runs `update`, which switches the view, as a cross-fade from the old
   * view to the new one once the new one has loaded. For a switch made
   * outside this context, the Calendar's day navigation. An `update` that
   * returns a promise holds the fade until it settles: a list's layout
   * switched in View… (docs/plans/document-view.md). A `step` (a day's
   * Previous and Next) fades with no wait: its page is read ahead by the
   * caller, so the fade never arms the view gate, and a step that comes
   * while a fade runs, or within `slow` of the last step's landing, cuts the
   * fade and lands at once (docs/plans/day-page-steps.md, #1502).
   */
  crossFade: (update: () => void | Promise<void>, opts?: { step?: boolean }) => void
  /**
   * Tabs (W1, docs/plans/tabs-and-windows.md): a view per tab, each with
   * its own Back and Forward and the places it remembers in each section.
   * The active one is the view above; the others wait as they were left.
   */
  tabs: TabSummary[]
  activeTabId: string
  /**
   * The tab the bar shows as active: the one switched to from the press
   * on, while the page fades to it (2026-10-17).
   */
  shownTabId: string
  /**
   * Opens a block in a new tab. From a row, `ancestorIds` are its ancestors
   * on the page, and the tab opens the view the same gesture opens in place:
   * the row walked to, its path kept (2026-10-17). With none, a link's or a
   * search's, it is a jump, with no path.
   */
  openInNewTab: (blockId: string, ancestorIds?: readonly string[]) => Promise<void>
  switchTab: (id: string) => void
  closeTab: (id?: string) => void
  /** The next tab (1) or the one before (-1), wrapping. */
  cycleTab: (step: 1 | -1) => void
  /** The tabs in a new order, dragged in the bar: the same tabs, by id. */
  reorderTabs: (ids: string[]) => void
  /**
   * Brings back the tab closed last, where it stood, with its page and its
   * way back as they were (Cmd+Opt+T, backlog #141). Nothing when no tab was
   * closed this session.
   */
  reopenTab: () => void
  /** Whether a tab closed this session waits to come back. */
  hasClosedTab: () => boolean
}

const NavigationContext = createContext<NavigationContextValue | null>(null)

// Maps a section-anchor block id (first element of a full ancestor path)
// to the Section it belongs to, for sidebar highlighting.
function sectionForRoot(rootId: string): Section {
  if (rootId === HOME_BLOCK_ID) return 'home'
  if (rootId === DAYS_BLOCK_ID) return 'calendar'
  if (rootId === LIBRARY_BLOCK_ID) return 'library'
  if (rootId === TAGS_BLOCK_ID) return 'tags'
  if (rootId === PROPERTIES_BLOCK_ID) return 'properties'
  return 'library'
}

/**
 * The section a view is in. A page you didn't walk to through the Library
 * (or Pinned) is in no section: a tagged node a link opened marks nothing,
 * and the sidebar's Library isn't lit for it
 * (docs/plans/library-out-of-paths.md, §1).
 */
function sectionOf(view: AppView): Section | null {
  if (view.type === 'review') return null
  if (view.type === 'section') return view.section
  if ((view.rootId === LIBRARY_BLOCK_ID || view.rootId === FAVORITES_BLOCK_ID) && view.pathFrom > 0) return null
  return sectionForRoot(view.rootId)
}

/** The page's node, for the activity log: the hoisted block, a section's anchor, the graph's focus. */
function viewReport(view: AppView, via: ActivityVia): ActivityReport {
  const at = now()
  // The review is no page: the log counts no time on it.
  if (view.type === 'review') return { kind: 'view', at, via, block: null }
  if (view.type === 'block') {
    return { kind: 'view', at, via, block: view.blockId, stack: view.hoistStack, pathFrom: view.pathFrom }
  }
  const block =
    view.section === 'graph' ? (view.focusBlockId ?? null)
    : view.section === 'home' ? HOME_BLOCK_ID
    : view.section === 'calendar' ? DAYS_BLOCK_ID
    : view.section === 'library' ? LIBRARY_BLOCK_ID
    : view.section === 'tags' ? TAGS_BLOCK_ID
    : view.section === 'properties' ? PROPERTIES_BLOCK_ID
    : null
  return { kind: 'view', at, via, block, section: view.section }
}

/**
 * Where the path starts on one you saw (a References entry's, or the
 * place Move to… sent a block): all of it, but for a Library or Pinned at
 * its head. You didn't come through those; a list's path leaves them out,
 * and only a walk from the Library page itself starts its path with
 * "Library" (docs/plans/library-out-of-paths.md, §1).
 */
export function seenPathFrom(path: string[]): number {
  return path[0] === LIBRARY_BLOCK_ID || path[0] === FAVORITES_BLOCK_ID ? 1 : 0
}

/**
 * Where a jump's path starts in the stack it opens with: at its end, so no
 * path, except on a page with a frame of its own. A year, month or day keeps
 * Calendar › year › month, and a tag or a property keeps Tags or Properties.
 */
export function jumpPathFrom(stack: string[]): number {
  const root = stack[0]
  if (root === DAYS_BLOCK_ID && stack.length <= 3) return 0
  if ((root === TAGS_BLOCK_ID || root === PROPERTIES_BLOCK_ID) && stack.length === 1) return 0
  return stack.length
}

/**
 * Where a jump opens a node, from its breadcrumbs: through its one place
 * outside the Library and the pins, with that place as the path, the path
 * stopping at the nearest node the Library holds; a node the Library holds,
 * or one with no such place or several, where it lives, with no path
 * (Miguel's answers of 2026-10-08 and 2026-10-28;
 * docs/plans/library-out-of-paths.md). Every jump takes it: a link, Cmd+F,
 * the graph, a pin, Recent, the side pane.
 */
export function jumpPlace(crumbs: { ancestors: string[]; solePlace?: string[]; solePathFrom?: number }): { stack: string[]; pathFrom: number } {
  if (crumbs.solePlace !== undefined && crumbs.solePlace.length > 0) {
    return { stack: crumbs.solePlace, pathFrom: crumbs.solePathFrom ?? 0 }
  }
  return { stack: crumbs.ancestors, pathFrom: jumpPathFrom(crumbs.ancestors) }
}

/** A section's landing view. */
/**
 * A view of a calendar day: its path runs Calendar › year › month, as every
 * day's does, which is how the outline knows a day (`getBlockRole`).
 */
/**
 * A way to the view already open: no new view, and the event says it was
 * asked for again, with the view as its detail. The continuous calendar's
 * list moves under one view, so a link to the day it last landed on, after
 * a scroll took it elsewhere, brings it back (VZ2).
 */
export const VIEW_AGAIN_EVENT = 'aleph:view-again'

export function isCalendarDayView(view: AppView): boolean {
  return view.type === 'block' && view.hoistStack.length === 3 && view.hoistStack[0] === DAYS_BLOCK_ID
}

function sectionRoot(section: Section): AppView {
  return { type: 'section', section }
}

/** The browser's view transitions, where it has them (not jsdom). */
type StartViewTransition = (update: () => Promise<void>) => { finished: Promise<void>; skipTransition: () => void }

function isSameView(a: AppView, b: AppView): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'review' && b.type === 'review') return a.week === b.week
  if (a.type === 'section' && b.type === 'section') {
    if (a.section !== b.section) return false
    // Two graph views with different focus targets are distinct so the
    // history stack records the focus change.
    return a.focusBlockId === (b).focusBlockId
  }
  // A block seen from two sections is two views: a tagged node opened by a
  // link sits under the Library, the same node hoisted in Home under Home.
  // Read as one, Home's sidebar row, returning to that node, did nothing.
  // So is a block walked to and the same block jumped to: one has a path.
  if (a.type === 'block' && b.type === 'block') {
    return a.blockId === b.blockId
      && a.rootId === b.rootId
      && a.pathFrom === b.pathFrom
      && a.hoistStack.join('/') === b.hoistStack.join('/')
  }
  return false
}

/** A tab as the tab bar shows it: its view. */
export interface TabSummary {
  id: string
  view: AppView
}

/** A tab waiting while another shows: everything it had. */
interface TabState extends TabSummary {
  back: AppView[]
  forward: AppView[]
  sections: Partial<Record<Section, AppView>>
}

let tabCount = 0
const newTabId = () => `tab-${++tabCount}`

/** The closed tabs Cmd+Opt+T can bring back, the oldest let go past it. */
const CLOSED_KEPT = 20

/**
 * The longest a fade holds the window on its old picture while the update
 * runs, the view gate's wait included: past it the fade goes ahead and the
 * view lands when it is ready. A backstop far beyond the gate's 300 ms, so no
 * update holds the window frozen as a layout's switch did for 4 s, Chromium's
 * own limit (backlog #1646).
 */
export const FADE_HOLD_MS = 1000

/** Settles with `work`, or after `ms` if it has not by then. */
function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms)
    const done = () => {
      window.clearTimeout(timer)
      resolve()
    }
    work.then(done, done)
  })
}

/** The view a block opens in: its home path, as a jump opens it. */
export function blockView(blockId: string, fullPath: string[], pathFrom: number): AppView | null {
  if (fullPath.length === 0) {
    if (blockId === DAYS_BLOCK_ID) return { type: 'block', rootId: DAYS_BLOCK_ID, blockId: DAYS_BLOCK_ID, hoistStack: [], pathFrom: 0 }
    if (blockId === LIBRARY_BLOCK_ID) return { type: 'section', section: 'library' }
    if (blockId === HOME_BLOCK_ID) return { type: 'section', section: 'home' }
    if (blockId === PROPERTIES_BLOCK_ID) return { type: 'section', section: 'properties' }
    if (blockId === TAGS_BLOCK_ID) return { type: 'section', section: 'tags' }
    return null
  }
  return { type: 'block', rootId: present(fullPath[0]), blockId, hoistStack: fullPath, pathFrom: Math.min(pathFrom, fullPath.length) }
}

/**
 * Which of `ids` the index holds, with a Calendar day made again where it is
 * gone: an open drops a day the files leave out, holding no row (backlog
 * #1350), and a view on it stays on its date, as a visit to it makes it. A
 * day made again by its date takes its date's id (`dayBlockId`), so the view
 * finds it; in a past version none is made, and the view moves up its path.
 */
export async function heldBlocks(ids: readonly string[]): Promise<Set<string>> {
  const held = new Set(ids.length === 0 ? [] : await localDataService.existingBlocks([...ids]))
  for (const id of ids) {
    const date = held.has(id) ? null : dateOfId(id)
    const d = date?.d ?? null
    if (date === null || d === null) continue
    try {
      const path = await localDataService.getOrCreateDate(date.y, date.m, d)
      for (const made of [path.yearId, path.monthId, path.dayId]) held.add(made)
    } catch {
      // why: a past version finds no day it doesn't hold; the view moves up its path, as for any node gone.
    }
  }
  return held
}

/**
 * Where a view goes once its node is gone: an edit outside Aleph deleted it,
 * and the reload took it from the index (the backlog, 2026-10-23). The
 * nearest place on its path `held` still holds, or its section's start. A
 * view whose node is held stays as it is.
 */
export function settledView(view: AppView, held: ReadonlySet<string>): AppView {
  if (view.type !== 'block' || held.has(view.blockId)) return view
  for (let i = view.hoistStack.length - 1; i >= 0; i--) {
    const id = present(view.hoistStack[i])
    if (!held.has(id)) continue
    const up = blockView(id, view.hoistStack.slice(0, i), Math.min(view.pathFrom, i))
    if (up !== null) return up
  }
  return sectionRoot(sectionForRoot(view.rootId))
}

/**
 * `logViews` false: the views aren't logged. Quick capture's window (W2)
 * holds one row and shows no page, so its navigation is no activity.
 *
 * The split's side pane (W3) is a navigation of its own: it opens on
 * `initialView`, by the gesture `initialVia`, and its switches don't fade
 * (`fade` false), since the fade pictures the page's column.
 */
export function NavigationProvider({
  children,
  logViews = true,
  initialView,
  initialVia = 'launch',
  fade = true,
  initialTabs = null,
  onTabsChange,
}: {
  children: React.ReactNode
  logViews?: boolean
  initialView?: AppView
  initialVia?: ActivityVia
  fade?: boolean
  /**
   * The tabs the last launch left, each tab's view and the one in front: the
   * window opens on them (backlog #141, `useKeptTabs`). None, and it opens on
   * `initialView`, or Today.
   */
  initialTabs?: { views: AppView[]; active: number } | null
  /** Hears the tabs as they change, the one in front as it is now, to keep them. */
  onTabsChange?: (views: AppView[], active: number) => void
}) {
  const prefetchPage = usePrefetchPage()
  const [back, setBack] = useState<AppView[]>([])
  const [forward, setForward] = useState<AppView[]>([])
  // The tabs the last launch left, as the first frame finds them.
  const [kept] = useState(() => (initialTabs !== null && initialTabs.views.length > 0 ? initialTabs : null))
  const [view, setView] = useState<AppView>(
    () => (kept === null ? undefined : kept.views[kept.active]) ?? initialView ?? { type: 'section', section: 'calendar' },
  )
  const [lastMove, setLastMove] = useState<NavigationMove>('push')
  // The view on screen, for an update that runs a frame after its call,
  // inside a view transition.
  const viewRef = useRef(view)
  viewRef.current = view

  // The activity log: each view, with the gesture that opened it. The row
  // holding the caret splits at the change, so each part of its span is on
  // its page.
  const viaRef = useRef<ActivityVia>(initialVia)
  const reportedRef = useRef<AppView | null>(null)
  useEffect(() => {
    if (!logViews || reportedRef.current === view) return
    reportedRef.current = view
    splitRowSpan()
    reportActivity(viewReport(view, viaRef.current))
  }, [view, logViews])

  // Section switches, Back and Forward, and the Calendar's days cross-fade
  // over `base` (docs/plans/u3b-rows-undo-views.md, item 4; design-system
  // D45). A view transition shows a picture of the old view, applies the
  // switch, waits for the new view's lists through the view gate, then
  // fades the picture into it: the new view arrives whole, in one step.
  // Only the main column takes part (`.app-main`, named while a fade runs;
  // primitives.css), and takes no pointer while a fade runs: the layout
  // beneath answers a press there (a day's buttons hand it over,
  // `useCalendarDayNav`). A hoist and
  // an unhoist keep their morph and don't fade. A switch into or out of the
  // graph fades as any other does: the old view's picture holds the canvas,
  // a fixed child of the main column (TASKS.md, 2026-10-18). A switch
  // under the Settings window doesn't fade: a fade's pictures draw above the whole
  // window, so they covered it, and its frosted glass can't blur a picture
  // of its own. Behind it the view switches at once (TASKS.md, 2026-10-08).
  //
  // A navigation lands as soon as its data is read, and no animation waits in
  // front of it: a day's step (`step`) is read ahead by its caller, so its
  // fade never arms the gate, and the next step cuts the running fade and
  // lands at once (design-system, motion rule 2; #1502).
  const viewGate = useMemo(() => createViewGate(), [])
  const fading = useRef<{ skipTransition: () => void } | null>(null)
  // The switches whose callback has not run: a transition that is skipped
  // still runs its callback, late, so a switch applied early is marked done
  // and its callback applies nothing.
  const waiting = useRef<Array<{ update: () => void | Promise<void>; done: boolean }>>([])
  const lastStep = useRef(-Infinity)
  const crossFade = useCallback((update: () => void | Promise<void>, opts?: { step?: boolean }) => {
    const start = (document as { startViewTransition?: StartViewTransition }).startViewTransition
    if (!fade || typeof start !== 'function' || document.querySelector('.settings-pane') !== null) {
      void update()
      return
    }
    const step = opts?.step === true
    const root = document.documentElement
    if (step && (fading.current !== null || performance.now() - lastStep.current < MOTION.flow * 1000)) {
      // A chain: the older switches first, in order, then this one, at once.
      for (const entry of waiting.current) {
        if (entry.done) continue
        entry.done = true
        void flushSync(entry.update)
      }
      waiting.current = []
      fading.current?.skipTransition()
      fading.current = null
      root.classList.remove('view-fading')
      void flushSync(update)
      lastStep.current = performance.now()
      return
    }
    fading.current?.skipTransition()
    // The pictures draw above the whole window: cut at the sidebar's edge,
    // so the graph, a full-window layer of the main column, never shows over
    // the sidebar while a fade runs (your Inbox, 2026-11-13). Read here, as
    // the sidebar stands: its width is set on the layout, and a drag writes
    // it straight to the DOM.
    const sidebar = document.querySelector('aside.sidebar')?.getBoundingClientRect()
    root.style.setProperty('--fade-left', `${Math.max(0, sidebar?.right ?? 0)}px`)
    root.classList.add('view-fading')
    const entry = { update, done: false }
    waiting.current.push(entry)
    const transition = start.call(document, async () => {
      if (entry.done) return
      entry.done = true
      waiting.current = waiting.current.filter((e) => e !== entry)
      if (step) {
        void flushSync(update)
        lastStep.current = performance.now()
        return
      }
      const ready = viewGate.arm()
      const pending = flushSync(update)
      const landed = async () => {
        if (pending !== undefined) await pending
        viewGate.settle()
        await ready
      }
      await atMost(landed(), FADE_HOLD_MS)
    })
    fading.current = transition
    const done = () => {
      if (fading.current !== transition) return
      fading.current = null
      root.classList.remove('view-fading')
    }
    transition.finished.then(done, done)
  }, [viewGate, fade])

  const activeSection = sectionOf(view)

  // Remember the last view per section, so clicking a sidebar item returns
  // the user to where they were inside that section instead of dumping
  // them at the section root. Updated as a side effect of `view` changes
  // (so back/forward navigation also keeps it current). A ref rather than
  // state because the only readers are the navigateTo callbacks — we don't
  // need to re-render when this map changes.
  //
  // Only a view walked to from the section's root counts: a section
  // remembers where you went in it. A page a link or a search opened, and
  // anything walked to from there, is no place in the section, so the
  // sidebar's Library still opens the Library (docs/plans/library-out-of-paths.md).
  const sectionViewsRef = useRef<Partial<Record<Section, AppView>>>({})
  useEffect(() => {
    if (activeSection === null) return
    if (view.type === 'block' && view.pathFrom !== 0) return
    sectionViewsRef.current = {
      ...sectionViewsRef.current,
      [activeSection]: view,
    }
  }, [view, activeSection])

  // Any forward navigation pushes current onto back and clears the forward
  // stack — matches browser/Finder semantics. No-op if the target is the
  // same view (prevents duplicate history entries from re-clicking).
  const pushView = useCallback((next: AppView, via: ActivityVia, opts?: { fade?: boolean; fresh?: boolean }) => {
    if (isSameView(viewRef.current, next)) {
      window.dispatchEvent(new CustomEvent<AppView>(VIEW_AGAIN_EVENT, { detail: next }))
      return
    }
    const apply = () => {
      const current = viewRef.current
      if (isSameView(current, next)) return
      viaRef.current = via
      setBack(b => (opts?.fresh === true ? [] : [...b, current]))
      setForward([])
      setLastMove('push')
      setView(next)
      viewRef.current = next
    }
    if (opts?.fade === true) crossFade(apply)
    else apply()
  }, [crossFade])

  const navigateToSection = useCallback((section: Section, opts?: { resetToRoot?: boolean }) => {
    // Restore the last view we had inside this section, if any. Falls back
    // to the section root on first visit. `resetToRoot` skips the remembered
    // view — used by breadcrumb clicks where the user explicitly wants the
    // section index, not their previous spot inside it.
    // In the continuous mode (VZ2) the Calendar's own page is every day in
    // one list: the sidebar and Cmd+2 open it, whatever day's page was open
    // in the section last.
    if (opts?.resetToRoot || (section === 'calendar' && readCalendarContinuous())) {
      pushView(sectionRoot(section), 'section', { fade: true })
      return
    }
    const remembered = sectionViewsRef.current[section]
    pushView(remembered ?? sectionRoot(section), 'section', { fade: true })
  }, [pushView])

  const navigateToGraphFocused = useCallback((blockId: string) => {
    pushView({ type: 'section', section: 'graph', focusBlockId: blockId }, 'graph')
  }, [pushView])

  // Another week cross-fades as another section does.
  const navigateToReview = useCallback((week: string | null) => {
    const thisWeek = weekStartOf(isoOf(nowDate()))
    pushView({ type: 'review', week: week === null || weekStartOf(week) >= thisWeek ? null : weekStartOf(week) }, 'section', { fade: true })
  }, [pushView])

  // A tag page IS the tag block, hoisted in the ordinary outliner
  // (decision #5). There used to be a `{ type: 'tag' }` view backed by a
  // 702-line `TagView`, so the same tag reached two ways gave two different
  // pages — one with a bespoke Properties panel, one with the real `Fields`
  // container. The block is the page; there is nowhere for them to diverge.
  //
  // `getOrCreateTagBlock` is find-or-create, so navigating to a brand-new
  // tag springs its block into existence exactly as the old view did.
  const navigateToTag = useCallback((tag: string) => {
    void localDataService.getOrCreateTagBlock(tag).then((blockId) => {
      pushView({
        type: 'block',
        rootId: TAGS_BLOCK_ID,
        blockId,
        // The stack is the ANCESTORS; the hoisted block is `blockId` and is
        // not repeated here. `Outliner` reads the last entry as the current
        // parent, so including the block made it its own parent — which
        // dropped the tag's references panel and listed its own placement
        // under "Cloned in".
        hoistStack: [TAGS_BLOCK_ID],
        pathFrom: 0,
      }, 'tag')
    })
  }, [pushView])

  const navigateToBlock = useCallback((blockId: string, fullPath: string[], pathFrom: number, via: ActivityVia) => {
    // Clicking a breadcrumb all the way back to the section root → treat it
    // as a section navigation so we don't end up with an empty hoist stack.
    // Calendar is the exception: its section view auto-jumps to today's day
    // node, but a breadcrumb click on "Calendar" means "show me the calendar
    // root". Push a block view at the root so the today-default is bypassed.
    const next = blockView(blockId, fullPath, pathFrom)
    if (next !== null) pushView(next, via)
  }, [pushView])

  // Where a jump goes, read in the scope set as it is asked, and pushed when
  // told: History pushes it in the commit that switches the version.
  const readJump = useCallback(async (blockId: string): Promise<((via: JumpVia, opts?: { fresh?: boolean }) => void) | null> => {
    let place: { stack: string[]; pathFrom: number }
    try {
      place = jumpPlace(await localDataService.getBlockBreadcrumbs(blockId))
    } catch {
      return null // why: in the trash, or gone: nowhere to open it.
    }
    // A section's own anchor opens the section.
    const next = blockView(blockId, place.stack, place.stack.length === 0 ? 0 : place.pathFrom)
    return (via, opts) => {
      if (next !== null) pushView(next, via, opts?.fresh === true ? { fresh: true } : undefined)
    }
  }, [pushView])

  const jumpToBlock = useCallback(async (blockId: string, via: JumpVia, opts?: { fresh?: boolean }): Promise<boolean> => {
    const push = await readJump(blockId)
    if (push === null) return false
    // The page's children and properties, read before it opens, so its
    // outline and Properties section land together, as on a hoist.
    await prefetchPage(blockId)
    push(via, opts)
    return true
  }, [readJump, prefetchPage])

  // The stacks as of the last render, to choose whether a step fades.
  const backRef = useRef(back)
  backRef.current = back
  const forwardRef = useRef(forward)
  forwardRef.current = forward

  const navigateBack = useCallback(() => {
    const target = backRef.current[backRef.current.length - 1]
    if (!target) return
    const apply = () => {
      const current = viewRef.current
      viaRef.current = 'back'
      setBack(b => {
        const prev = b[b.length - 1]
        if (!prev) return b
        setForward(f => [current, ...f])
        setLastMove('back')
        setView(prev)
        viewRef.current = prev
        return b.slice(0, -1)
      })
    }
    crossFade(apply)
  }, [crossFade])

  const navigateForward = useCallback(() => {
    const target = forwardRef.current[0]
    if (!target) return
    const apply = () => {
      const current = viewRef.current
      viaRef.current = 'forward'
      setForward(f => {
        const next = f[0]
        if (!next) return f
        setBack(b => [...b, current])
        setLastMove('forward')
        setView(next)
        viewRef.current = next
        return f.slice(1)
      })
    }
    crossFade(apply)
  }, [crossFade])

  // Tabs (W1, docs/plans/tabs-and-windows.md). The active tab's state is
  // the state above; `tabs` keeps the others as they were left, and the
  // active one's entry is refreshed whenever a tab is chosen, opened or
  // closed.
  const [tabs, setTabs] = useState<TabState[]>(() =>
    kept === null
      ? [{ id: newTabId(), view, back: [], forward: [], sections: {} }]
      : kept.views.map((v, i) => ({ id: newTabId(), view: i === kept.active ? view : v, back: [], forward: [], sections: {} })),
  )
  const [activeTabId, setActiveTabId] = useState(() => present(tabs[kept?.active ?? 0]).id)
  // The bar's active tab ahead of the page's: a switch runs in the view's
  // fade, which shows the old page until the new one is ready, and the bar,
  // inside that update, waited too, 0.2 to 0.5 s from the press (your
  // recording, 2026-10-17). Drawn before the fade starts, it is the fade's
  // starting picture.
  const [aheadTabId, setAheadTabId] = useState<string | null>(null)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const activeTabRef = useRef(activeTabId)
  activeTabRef.current = activeTabId
  // The tab a switch is on its way to, from the press: a key pressed during
  // the fade steps on from it. Counted from the page still on screen, a
  // second Ctrl+Tab landed on the tab the first had pressed (2026-10-18).
  const aheadRef = useRef(aheadTabId)
  aheadRef.current = aheadTabId

  /** Every tab, the active one as it is now. */
  const withActive = useCallback((): TabState[] => {
    return tabsRef.current.map(t =>
      t.id === activeTabRef.current
        ? { ...t, view: viewRef.current, back: backRef.current, forward: forwardRef.current, sections: sectionViewsRef.current }
        : t,
    )
  }, [])

  /**
   * Shows `target` and keeps `all` as the tabs. A tab returned to is a
   * return, as Back is: its page as it was left (2026-10-18); a new one is a
   * new view.
   */
  const showTab = useCallback((all: TabState[], target: TabState, move: NavigationMove = 'tab') => {
    // The bar first, the tabs and the one shown, so a press answers at once.
    flushSync(() => {
      setTabs(all)
      setAheadTabId(target.id)
    })
    const apply = () => {
      viaRef.current = 'tab'
      setTabs(all)
      setAheadTabId(null)
      setActiveTabId(target.id)
      activeTabRef.current = target.id
      setBack(target.back)
      setForward(target.forward)
      setLastMove(move)
      setView(target.view)
      viewRef.current = target.view
      sectionViewsRef.current = target.sections
    }
    crossFade(apply)
  }, [crossFade])

  const switchTab = useCallback((id: string) => {
    if (id === (aheadRef.current ?? activeTabRef.current)) return
    const all = withActive()
    const target = all.find(t => t.id === id)
    if (target) showTab(all, target)
  }, [withActive, showTab])

  /** A new tab after the active one, on `opens` (today's page by default, as the window opens). */
  const openTab = useCallback((opens: AppView) => {
    const all = withActive()
    const tab: TabState = { id: newTabId(), view: opens, back: [], forward: [], sections: {} }
    const at = all.findIndex(t => t.id === activeTabRef.current)
    showTab([...all.slice(0, at + 1), tab, ...all.slice(at + 1)], tab, 'push')
  }, [withActive, showTab])

  const openInNewTab = useCallback(async (blockId: string, ancestorIds: readonly string[] = []) => {
    if (ancestorIds.length > 0 && !ancestorIds.includes(blockId)) {
      const here = viewRef.current
      const opens = blockView(blockId, [...ancestorIds], here.type === 'block' ? here.pathFrom : 0)
      if (opens !== null) {
        // why: read the page first, as jumpToBlock does, so the tab's title
        // is primed in its first painted frame and never reads "Untitled".
        await prefetchPage(blockId)
        openTab(opens)
        return
      }
    }
    let stack: string[]
    try {
      stack = (await localDataService.getBlockBreadcrumbs(blockId)).ancestors
    } catch {
      // why: a block in the trash, or gone, has no page to open.
      return
    }
    const opens = blockView(blockId, stack, stack.length === 0 ? 0 : jumpPathFrom(stack))
    if (opens === null) return
    await prefetchPage(blockId)
    openTab(opens)
  }, [openTab, prefetchPage])

  // The tabs closed this session, the last closed last, each with the place
  // it stood in the bar: Cmd+Opt+T brings them back in turn (backlog #141).
  const closedRef = useRef<Array<{ tab: TabState; at: number }>>([])

  /** Closes a tab, the active one by default; the window goes with its last. */
  const closeTab = useCallback((id?: string) => {
    const closing = id ?? activeTabRef.current
    const all = withActive()
    if (all.length <= 1) {
      void closeWindow()
      return
    }
    const at = all.findIndex(t => t.id === closing)
    if (at === -1) return
    closedRef.current = [...closedRef.current.slice(1 - CLOSED_KEPT), { tab: present(all[at]), at }]
    const rest = all.filter(t => t.id !== closing)
    if (closing !== activeTabRef.current) {
      setTabs(rest)
      return
    }
    showTab(rest, present(rest[Math.min(at, rest.length - 1)]))
  }, [withActive, showTab])

  const hasClosedTab = useCallback(() => closedRef.current.length > 0, [])

  const reopenTab = useCallback(() => {
    const last = closedRef.current[closedRef.current.length - 1]
    if (last === undefined) return
    closedRef.current = closedRef.current.slice(0, -1)
    const views = [last.tab.view, ...last.tab.back, ...last.tab.forward, ...Object.values(last.tab.sections)]
    const ids = [...new Set(views.flatMap(v => (v.type === 'block' ? [v.blockId, ...v.hoistStack] : [])))]
    // A node deleted since the tab closed moves its views up their paths, as a reload does.
    void heldBlocks(ids).then(held => {
      const settle = (v: AppView) => settledView(v, held)
      const tab: TabState = {
        id: newTabId(),
        view: settle(last.tab.view),
        back: last.tab.back.map(settle),
        forward: last.tab.forward.map(settle),
        sections: Object.fromEntries(Object.entries(last.tab.sections).map(([s, v]) => [s, settle(v)])),
      }
      const all = withActive()
      const at = Math.min(last.at, all.length)
      showTab([...all.slice(0, at), tab, ...all.slice(at)], tab)
    }, () => {})
  }, [withActive, showTab])

  const cycleTab = useCallback((step: 1 | -1) => {
    const all = tabsRef.current
    if (all.length <= 1) return
    const at = all.findIndex(t => t.id === (aheadRef.current ?? activeTabRef.current))
    switchTab(present(all[(at + step + all.length) % all.length]).id)
  }, [switchTab])

  // A tab dragged in the bar (TASKS.md, App & settings, 2026-10-18): the
  // order is the window's, for the session, as the tabs are.
  const reorderTabs = useCallback((ids: string[]) => {
    setTabs(prev => {
      if (ids.length !== prev.length) return prev
      const byId = new Map(prev.map(t => [t.id, t]))
      const next = ids.map(id => byId.get(id))
      return next.every((t): t is TabState => t !== undefined) ? next : prev
    })
  }, [])

  // A node an edit outside Aleph deleted (the backlog, 2026-10-23), or one
  // deleted for good from anywhere (#2049): once a reload or the delete's
  // change set lands, every view on it, on screen or kept by a tab, a section or
  // the way back and forward, moves up its path to the nearest place still
  // there (`settledView`). The page on screen fades to it, as a section
  // switch does. A version in History is left to History, whose close reads
  // everything again.
  const settleTabs = useCallback((named: ReadonlySet<string> | null = null) => {
    if (historyScope() !== null) return
    const blockIds = (all: TabState[]) => [
      ...new Set(
        all
          .flatMap(t => [t.view, ...t.back, ...t.forward, ...Object.values(t.sections)])
          .flatMap(v => (v.type === 'block' ? [v.blockId, ...v.hoistStack] : [])),
      ),
    ]
    const ids = blockIds(withActive())
    // A change set that names none of them took none of them.
    if (ids.length === 0 || (named !== null && !ids.some(id => named.has(id)))) return
    void heldBlocks(ids).then(held => {
      if (ids.every(id => held.has(id)) || historyScope() !== null) return
      const settle = (v: AppView) => settledView(v, held)
      const all = withActive().map(t => ({
        ...t,
        view: settle(t.view),
        back: t.back.map(settle),
        forward: t.forward.map(settle),
        sections: Object.fromEntries(Object.entries(t.sections).map(([s, v]) => [s, settle(v)])),
      }))
      const active = all.find(t => t.id === activeTabRef.current)
      if (active === undefined) return
      setTabs(all)
      setBack(active.back)
      setForward(active.forward)
      sectionViewsRef.current = active.sections
      if (isSameView(viewRef.current, active.view)) return
      crossFade(() => {
        setView(active.view)
        viewRef.current = active.view
      })
    }, () => {})
  }, [withActive, crossFade])
  useEffect(() => localDataService.onWorkspaceReloaded(() => { settleTabs() }), [settleTabs])
  useEffect(() => localDataService.onTrashChange(settleTabs), [settleTabs])
  // The tabs kept at the last launch may show a node deleted since, on
  // another computer or in an edit outside Aleph: they settle as a reload's do.
  const settledAtStart = useRef(kept === null)
  useEffect(() => {
    if (settledAtStart.current) return
    settledAtStart.current = true
    settleTabs()
  }, [settleTabs])

  // The tabs heard as they change, the one in front as it is now.
  useEffect(() => {
    onTabsChange?.(tabs.map(t => (t.id === activeTabId ? view : t.view)), Math.max(0, tabs.findIndex(t => t.id === activeTabId)))
  }, [onTabsChange, tabs, activeTabId, view])

  // The tab bar's list: the active tab as it is now.
  const tabSummaries = useMemo<TabSummary[]>(
    () => tabs.map(t => ({ id: t.id, view: t.id === activeTabId ? view : t.view })),
    [tabs, activeTabId, view],
  )

  const canGoBack = back.length > 0
  const canGoForward = forward.length > 0
  // One value while nothing in it changes. `App` renders this provider and
  // re-renders for the window's own state (the sidebar, the titlebar's
  // frosting); a new value each time re-rendered every row that reads it,
  // 120–130 ms with 2,000 rows open (measured 2026-10-05; `AppContent` is
  // memoised for the other half of it).
  const value = useMemo<NavigationContextValue>(() => ({
    view,
    lastMove,
    activeSection,
    navigateToSection,
    navigateToGraphFocused,
    navigateToReview,
    navigateToTag,
    navigateToBlock,
    jumpToBlock,
    readJump,
    navigateBack,
    navigateForward,
    canGoBack,
    canGoForward,
    crossFade,
    tabs: tabSummaries,
    activeTabId,
    shownTabId: aheadTabId ?? activeTabId,
    openInNewTab,
    switchTab,
    closeTab,
    cycleTab,
    reorderTabs,
    reopenTab,
    hasClosedTab,
  }), [
    view, lastMove, activeSection, navigateToSection,
    navigateToGraphFocused, navigateToReview, navigateToTag, navigateToBlock, jumpToBlock, readJump, navigateBack, navigateForward,
    canGoBack, canGoForward, crossFade, tabSummaries, activeTabId, aheadTabId, openInNewTab, switchTab,
    closeTab, cycleTab, reorderTabs, reopenTab, hasClosedTab,
  ])

  return (
    <NavigationContext.Provider value={value}>
      <RevealGateProvider value={viewGate.gate}>{children}</RevealGateProvider>
    </NavigationContext.Provider>
  )
}

export function useNavigationContext() {
  const ctx = useContext(NavigationContext)
  if (!ctx) throw new Error('useNavigationContext must be used within NavigationProvider')
  return ctx
}

// A node's history in view (H2, docs/plans/history.md).
//
// "History" on a row's menu, or the title's, opens the node's page as it was
// at its newest version: the main view, read-only, under a bar
// (`HistoryBar`). The version's scope is set for every call to the main
// process (`lib/history-scope.ts`), so the outline draws the past page
// through its own rows; links and bullets stay in the past. Older and Newer
// step through the node's versions; Restore writes the page back inside
// itself, one undo step, and returns to today; Close returns to today.
//
// While a version is in view the outline takes no edits: input, the editing
// keys, cut, paste, drops and the row menu are stopped before they reach a
// row, and the main process refuses any write that gets through.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { GHOST_PREFIX, type NodeVersion, type OpenedVersion } from '@aleph/shared'
import { useDataVersion } from './DataVersion.js'
import { useNavigationContext } from './NavigationContext.js'
import { localDataService } from '../services/local-data-service.js'
import { useSidePaneInfo } from './SidePaneContext.js'
import { useReadInScope, type Settle } from '../hooks/usePrefetchPage.js'
import { historyScope, inScope, setHistoryScope } from '../lib/history-scope.js'
import { markTouched } from '../lib/undo-mark.js'
import { freezeOutline } from '../lib/freeze-outline.js'
import { tabToHistoryBar } from '../lib/history-bar-tab.js'

export type HistoryMark = 'added' | 'changed' | 'removed'

export interface HistoryState {
  /** The node the history was opened for. */
  node: string
  versions: NodeVersion[]
  /** The version in view, 0 the newest. */
  index: number
  opened: OpenedVersion | null
  /**
   * The version on screen, as it was opened: the bar's list can change
   * under it (a link followed to another page), and the page still shows
   * this one.
   */
  shown: { commit: string; at: number } | null
}

interface HistoryContextValue {
  state: HistoryState | null
  /** The node's history, at the version `choose` names in its list (newest first), or the newest. */
  openHistory: (blockId: string, choose?: (versions: readonly NodeVersion[]) => number) => Promise<void>
  show: (index: number) => Promise<void>
  restore: () => Promise<void>
  close: () => Promise<void>
}

const HistoryContext = createContext<HistoryContextValue>({
  state: null,
  openHistory: async () => {},
  show: async () => {},
  restore: async () => {},
  close: async () => {},
})

/**
 * What every row reads: whether a version is in view, and its marks. A
 * context of its own, which changes only when a version opens or closes, so
 * the rows don't render again for the bar's own state.
 */
interface HistoryMarksValue {
  inView: boolean
  markOf: (parentId: string | null | undefined, blockId: string | undefined) => HistoryMark | null
}

const HistoryMarksContext = createContext<HistoryMarksValue>({ inView: false, markOf: () => null })

export function useHistory(): HistoryContextValue {
  return useContext(HistoryContext)
}

/** The row's mark in the version in view, or null. */
export function useHistoryMark(parentId: string | null | undefined, blockId: string | undefined): HistoryMark | null {
  return useContext(HistoryMarksContext).markOf(parentId, blockId)
}

/** Whether a version is in view, for a row. */
export function useHistoryInView(): boolean {
  return useContext(HistoryMarksContext).inView
}

/** Where the version on screen stands in another list: itself, else the newest at or before it. */
function placeOf(versions: readonly NodeVersion[], shown: { commit: string; at: number } | undefined): number {
  if (shown === undefined) return 0
  const same = versions.findIndex((v) => v.commit === shown.commit)
  if (same !== -1) return same
  const before = versions.findIndex((v) => v.at <= shown.at)
  return before === -1 ? versions.length - 1 : before
}

/** Resolves to null once `signal` aborts. */
const aborted = (signal: AbortSignal) =>
  new Promise<null>((resolve) => { signal.addEventListener('abort', () => { resolve(null) }) })

/** Keys that change the outline, stopped while a version is in view. Typing is stopped at `beforeinput`. */
/** In the outline the version draws: the main view, its bar aside. */
const inMain = (target: EventTarget | null) =>
  target instanceof Element && target.closest('.app-main') !== null && target.closest('.history-bar') === null

export function HistoryProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<HistoryState | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  const { refreshEverything: refreshNow } = useDataVersion()
  const { readJump: readJumpNow, navigateToSection: navigateToSectionNow, view } = useNavigationContext()
  const viewRef = useRef(view)
  viewRef.current = view
  // Read through refs, so the actions stay the same functions for the session.
  const readJumpRef = useRef(readJumpNow)
  readJumpRef.current = readJumpNow
  const refreshRef = useRef(refreshNow)
  refreshRef.current = refreshNow
  const sectionRef = useRef(navigateToSectionNow)
  sectionRef.current = navigateToSectionNow
  const side = useSidePaneInfo()
  const sideRef = useRef(side)
  sideRef.current = side
  const read = useReadInScope()
  const readRef = useRef(read)
  readRef.current = read
  // Each action starts where the one before it landed: the bar is up while the
  // first version is still being read, and its Older must step from there.
  const turns = useRef<Promise<unknown>>(Promise.resolve())
  const inTurn = useCallback((action: () => Promise<void>): Promise<void> => {
    const done = turns.current.then(action)
    turns.current = done.catch(() => { /* why: its caller has the failure; the next action still runs. */ })
    return done
  }, [])

  /** `blockId`'s view, read in `scope` while this page stays, and null when there is nowhere to open it. */
  const readJump = useCallback((blockId: string, scope: string | null) => inScope(scope, () => readJumpRef.current(blockId)), [])

  /** Whether the page in view is `blockId`'s. */
  const showing = useCallback((blockId: string) => viewRef.current.type === 'block' && viewRef.current.blockId === blockId, [])

  /**
   * Goes to `scope` in one commit (backlog #1831,
   * docs/plans/history-first-frame.md). The page on screen stays while what
   * the next one draws is read: every list on screen, `page`'s own, and each
   * side page's title. Then the version, its rows, its title, the view
   * (`go`) and History's own state (`commit`) change together.
   */
  const switchTo = useCallback(
    async (scope: string | null, page: string | null, go: (() => void) | null, commit: () => void) => {
      const sides = Object.values(sideRef.current).flatMap((info) => (info.page === null ? [] : [info.page]))
      // A read that fails primes nothing, and that part reads for itself after.
      const rest = Promise.allSettled([
        ...(page === null ? [] : [readRef.current.page(page, scope)]),
        ...sides.map((id) => readRef.current.title(id, scope)),
      ])
      await new Promise<void>((landed) => {
        refreshRef.current(undefined, {
          scope,
          ...(page === null ? {} : { page }),
          land: (lists) => {
            void rest.then((reads) => {
              try {
                const primes = reads.flatMap((r: PromiseSettledResult<Settle>) => (r.status === 'fulfilled' ? [r.value()] : []))
                // Drawn at once: the lists tell React as they land, and the
                // rest would otherwise wait a commit behind them.
                flushSync(() => {
                  lists()
                  primes.forEach((prime) => { prime() })
                  commit()
                  go?.()
                })
              } finally {
                landed()
              }
            })
          },
        })
      })
    },
    [],
  )

  /** The node in view: what Restore restores and Close returns to. */
  const nodeInView = useCallback((): string | null => {
    const v = viewRef.current
    // A removed row put back as a ghost is the past's alone: the history's node stands in.
    if (v.type === 'block' && !v.blockId.startsWith(GHOST_PREFIX)) return v.blockId
    return stateRef.current?.node ?? null
  }, [])

  /** The version at `index` of `s`'s list, opened and switched to. */
  const openAt = useCallback(
    async (index: number, s: HistoryState | null = stateRef.current) => {
      if (s === null) return
      const version = s.versions[index]
      if (version === undefined) return
      const opened = await localDataService.historyOpen(version.commit, s.node)
      if (opened === null) return
      const page = opened.exists ? s.node : null
      // A jump that fails leaves the version open where it is.
      const push = page === null || showing(page) ? null : await readJump(page, opened.scope)
      await switchTo(opened.scope, page, push === null ? null : () => { push('link') }, () => {
        const next: HistoryState = { ...s, index, opened, shown: { commit: version.commit, at: version.at } }
        stateRef.current = next
        setState(next)
        document.documentElement.dataset['history'] = 'open'
      })
    },
    [readJump, showing, switchTo],
  )

  // A link in a past page opens its node at the same version (H2). The bar
  // takes that node's versions, so Older and Newer step the page in view,
  // where they opened the first node again (your Inbox, 2026-10-18). It
  // stands at the node's newest version at or before the one on screen,
  // which shows the page as it is shown. The read takes its turn with the
  // actions (backlog #2091): a press made meanwhile waits for it, and none
  // under way writes the list before it back.
  const takeList = useCallback(async (letGo: AbortSignal) => {
    // Again for as long as another link is followed during the read.
    while (!letGo.aborted) {
      const s = stateRef.current
      const inView = viewRef.current
      if (s === null || inView.type !== 'block' || inView.blockId.startsWith(GHOST_PREFIX) || inView.blockId === s.node) return
      const node = inView.blockId
      const versions = await Promise.race([localDataService.historyVersions(node), aborted(letGo)])
      if (versions === null) return
      if (!showing(node)) continue
      if (versions.length === 0) return
      // The version on screen, which the list may no longer name.
      const next = { ...s, node, versions, index: placeOf(versions, s.shown ?? s.versions[s.index]) }
      stateRef.current = next
      setState(next)
      return
    }
  }, [showing])

  // Close and Restore go by the page in view and need no list of its
  // versions, so they let go of one still being read, or waiting to be.
  const lists = useRef(new AbortController())
  const letListGo = useCallback(() => {
    lists.current.abort()
    lists.current = new AbortController()
  }, [])

  const show = useCallback((index: number) => {
    // A step does need it: a Close pressed after one leaves it to be read.
    lists.current = new AbortController()
    // `index` counts in the list the bar showed as it was pressed. A link's
    // list taken since gets the same step, from where it stands.
    const seen = stateRef.current
    return inTurn(() => {
      const now = stateRef.current
      const moved = now !== null && seen !== null && now.node !== seen.node
      return openAt(moved ? now.index + index - seen.index : index)
    })
  }, [inTurn, openAt])

  // With no version in view the bar comes first, over today's page. With one
  // in view (the reload toast's "Show what changed") the page, its marks and
  // the bar stay until the next is read: letting go of it first drew today's
  // page over its rows (backlog #1906).
  const openHistory = useCallback(
    (blockId: string, choose?: (versions: readonly NodeVersion[]) => number) => inTurn(async () => {
      const versions = await localDataService.historyVersions(blockId)
      const chosen = choose === undefined ? 0 : choose(versions)
      const index = chosen >= 0 && chosen < versions.length ? chosen : 0
      const next: HistoryState = { node: blockId, versions, index, opened: null, shown: null }
      if (stateRef.current?.opened == null) {
        stateRef.current = next
        setState(next)
      }
      await openAt(index, next)
    }),
    [inTurn, openAt],
  )

  /** Back to today, on `blockId`, or the node the history was opened for. */
  const leave = useCallback(
    async (blockId: string | null) => {
      const s = stateRef.current
      // A live page, always: the page in view, else the node the history
      // opened on, else Home. A node the past held and today doesn't has
      // no page, and the jump to it went nowhere, leaving the past page's
      // view on screen with nothing behind it (2026-10-18).
      let page: string | null = null
      let push: Awaited<ReturnType<typeof readJump>> = null
      for (const target of new Set([blockId ?? s?.node ?? null, s?.node ?? null])) {
        if (target === null) continue
        push = await readJump(target, null)
        if (push !== null) {
          page = target
          break
        }
      }
      const go = push === null
        ? () => { sectionRef.current('home') }
        : page === null || showing(page) ? null : () => { push('link') }
      await switchTo(null, page, go, () => {
        stateRef.current = null
        setState(null)
        delete document.documentElement.dataset['history']
      })
      // After the switch: closing lets go of the version the page read from.
      await localDataService.historyClose().catch((e: unknown) => { console.error('[history] closing the history failed', e) })
    },
    [readJump, showing, switchTo],
  )

  const close = useCallback(() => {
    letListGo()
    return inTurn(() => leave(nodeInView()))
  }, [inTurn, leave, letListGo, nodeInView])

  const restore = useCallback(() => {
    letListGo()
    return inTurn(async () => {
      const s = stateRef.current
      const blockId = nodeInView()
      if (s?.opened == null || blockId === null) return
      const receipt = await localDataService.restoreVersion(s.opened.scope, blockId).catch(async (e: unknown) => {
        // History stays open, so the bar is still owed the list it let go of.
        await takeList(lists.current.signal).catch(() => { /* why: Restore's own failure is the one to report. */ })
        throw e
      })
      await leave(blockId)
      // Undo's wash marks what it changed (design-system D44).
      requestAnimationFrame(() => requestAnimationFrame(() => { markTouched({ blocks: receipt.blocks, placements: [] }) }))
    })
  }, [inTurn, leave, letListGo, nodeInView, takeList])

  useEffect(() => {
    const { signal } = lists.current
    inTurn(() => takeList(signal)).catch(() => { /* why: the list keeps what it shows. */ })
  }, [view, inTurn, takeList])

  // A workspace switch or a reload leaves no scope behind.
  useEffect(() => () => { setHistoryScope(null) }, [])

  // The outline takes no edits while a version is in view (lib/freeze-outline.ts).
  useEffect(() => (state === null ? undefined : freezeOutline(inMain, { contextMenu: true })), [state])

  // Tab goes from its rows to the bar and back, for as long as History is open.
  const open = state !== null
  useEffect(() => (open ? tabToHistoryBar(inMain) : undefined), [open])

  const marks = useMemo(() => {
    const m = state?.opened?.marks
    return {
      added: new Set(m?.added ?? []),
      changed: new Set(m?.changed ?? []),
      removed: new Set(m?.removed ?? []),
    }
  }, [state?.opened])

  const opened = state?.opened ?? null
  const marksValue = useMemo<HistoryMarksValue>(
    () => ({
      inView: opened !== null,
      markOf: (parentId, blockId) => {
        if (opened === null || blockId === undefined) return null
        const key = `${parentId ?? ''}>${blockId}`
        if (marks.removed.has(key)) return 'removed'
        if (marks.added.has(key)) return 'added'
        if (marks.changed.has(blockId)) return 'changed'
        return null
      },
    }),
    [marks, opened],
  )

  const value = useMemo(
    () => ({ state, openHistory, show, restore, close }),
    [state, openHistory, show, restore, close],
  )
  return (
    <HistoryContext.Provider value={value}>
      <HistoryMarksContext.Provider value={marksValue}>{children}</HistoryMarksContext.Provider>
    </HistoryContext.Provider>
  )
}

/** Whether a version is in view, for code outside React (the row's blur, undo). */
export function historyInView(): boolean {
  return historyScope() !== null
}

import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { applyOutlineOps, indentOp, isNoView, LIBRARY_BLOCK_ID, LIST_FIRST_WINDOW, listKey, movesDoneOutOfSight, movesInsideItself, outdentOp, rowsMovedBy, type BlockWithPlacement, type ChangeSet, type ChildrenWindowRead, type ListWindow, type MoveOp, type OutlineOp, type UnwrapAhead, type UnwrapOp, present, now as clockNow } from '@aleph/shared'
import { heardSeq, setBumpBridge, whenHeard } from '../services/data-version-bridge.js'
import { localDataService } from '../services/local-data-service.js'
import { rowPresence, type RowPresence, type SwappedPlacement } from '../lib/row-presence.js'
import { snapshotRowLayouts } from '../lib/row-layout-group.js'
import { historyScope, inScope } from '../lib/history-scope.js'
import { useScopeSwitch, type ScopeSwitch } from '../hooks/useScopeSwitch.js'
import { auditBump, auditNotify } from '../lib/audit.js'
import { answeredUpTo } from '../lib/ipc.js'
import { landingFor, mergeChanges, namesList, relinkedBy, type OnScreen, type ShownEntries } from '../lib/land-changes.js'
import { landEdited } from '../lib/edited-times.js'
import { forgetMadeUnder } from '../lib/child-tags.js'
import { parseSoleLink } from '../lib/render-links.js'
import { viewEntries } from '../lib/view-rows.js'
import { shownCheck } from '../lib/shown-check.js'
import { fitEdit, heldFrom, heldOf, heldWhole, indexOf, isWhole, keepWithin, NO_HELD, readsFor, readsOf, runAt, sameHeld, windowsOfWhole, withWindows, type HeldList, type WindowRead } from '../lib/held-list.js'
import { historyStore } from '../services/history/history-store.js'

/**
 * `afterNotify` runs right after the topics are notified, before React paints
 * what they changed: undo writes a row's text into its editor there, in the
 * frame its lists land.
 *
 * `travel: false` says the bump moves no rows (typing's autosave refreshing
 * its list), so it doesn't let them travel. A refresh of everything always
 * does.
 *
 * `still` names blocks whose new rows arrive without a fade, since their
 * text was on screen already: a split's tail (`lib/row-presence.ts`).
 */
export interface BumpOptions {
  travel?: boolean
  still?: string[]
  /** Placements replaced in their slot, `[from, to]`: one row to the user (`lib/row-presence.ts`). */
  swapped?: SwappedPlacement[]
}
type BumpFn = (topics?: string[], afterNotify?: () => void, options?: BumpOptions) => void

/** Lists read together, and the last edit made at the key they hold (`editSeq`). */
interface ReadBatch {
  keys: readonly string[]
  lists: HeldList[]
  upTo: number
}

export interface PrimeOptions {
  arrive?: boolean
  /**
   * A read ahead (`useDayPreload`): read by every list of that parent that
   * mounts while the prime lasts, where a prime is otherwise spent by the
   * first, since the continuous calendar's days take their rows from their
   * month's list; and lasting `SHARED_PRIME_TTL_MS`, its version its guard.
   */
  shared?: boolean
  /**
   * The list's version when its rows were read (`getVersion`). A list that
   * changed since takes no prime: its rows may be from before the change.
   */
  readAt?: number
}
type FetchLists = (parentIds: Array<string | null>) => Promise<BlockWithPlacement[][]>
/** Windows of lists, each with its list's length (EA10, `read_children_windows`). */
type FetchWindows = (reads: ChildrenWindowRead[]) => Promise<ListWindow[]>
/** Each block's row under each parent, alone; null for one no longer there. */
type FetchRows = (pairs: Array<[parentId: string, blockId: string]>) => Promise<Array<BlockWithPlacement | null>>

/**
 * How a list is read: the Library's orphans alone (its filter,
 * `LibraryFilter`), or every row of it, for a reader that draws from the
 * whole list (the field definitions' pickers).
 */
export interface ListOptions {
  orphansOnly?: boolean
  whole?: boolean
  /** The list the rows show under on screen: its own, or the filtered list above it, which wins where a list shows twice (docs/plans/view-filter.md). */
  within?: string
}

/** Rows read around a row wanted on screen in a long list (`readAround`): a screen and margins. */
const READ_AROUND = 200

/** What a read around a wanted row found (`readAround`). */
export type RowAround = 'held' | 'landed' | 'absent' | 'moving'

/** Rows asked of a list read whole: past any list's length. */
const WHOLE_LIST = Number.MAX_SAFE_INTEGER

/** The reads that bring a list up to date, as its options read it. */
function readsOfList(key: string, held: HeldList | undefined, opts: ListOptions): ChildrenWindowRead[] {
  const reads: WindowRead[] = opts.whole === true ? [{ at: { index: 0 }, count: WHOLE_LIST }] : readsOf(held ?? NO_HELD, LIST_FIRST_WINDOW)
  return reads.map((r) => ({ parentId: parentOfKey(key), at: r.at, count: r.count, ...(opts.orphansOnly === true ? { orphansOnly: true } : {}), ...(opts.within !== undefined ? { within: opts.within } : {}) }))
}

interface DataVersionContextValue {
  /** Subscribe to a specific topic. Returns the current version for that topic. */
  subscribe: (topic: string, callback: () => void) => () => void
  getVersion: (topic: string) => number
  /**
   * An edit is done: land what its writes changed, with the topics it names
   * (EA6, docs/plans/ea6-every-write-says-what-it-changed.md). Every change
   * set heard and not yet landed lands with it, once the window has heard
   * those the answers so far named (`answeredUpTo`), so an edit's own
   * writes land in its commit; with no topics, that is all it lands.
   *
   * A structural edit lands in one commit (`docs/plans/u3a-one-commit-edits.md`):
   * the children lists a bump names (`children:<id>`), and those its change
   * sets name on screen, are fetched first, in one call, and handed to their
   * `useChildren` hooks together. Left to refetch one by one, the lists
   * landed in separate commits, and the outline painted frames with a row in
   * two places or in none. The bump's other topics notify at once.
   */
  bump: BumpFn
  /**
   * Every list and row on screen reads again: a version of History opened or
   * closed, whose lists read from the version; a reload of the whole index.
   * With `to`, read in that scope before the page changes (`ScopeSwitch`).
   */
  refreshEverything: (afterNotify?: () => void, to?: ScopeSwitch) => void
  /** A change set heard; `own` when this window's calls wrote it, or no window's did. */
  hear: (changes: ChangeSet, own: boolean) => void
  /**
   * Fill a children list before it mounts, so it renders full on its first
   * frame: the hoist and unhoist hand the new view its rows this way. Read
   * by the next `useChildren` of that parent, while no bump has touched the
   * list since, and soon after or never. `arrive`: its rows fade in as
   * they mount, as an edit's new rows do (the hoist's, under the title's
   * morph).
   */
  primeChildren: (parentKey: string, items: readonly BlockWithPlacement[] | HeldList, options?: PrimeOptions) => void
  /**
   * The list a bump or a prime left for this parent at this version, if any.
   * Read during render, so every `useChildren` a bump notifies shows its rows
   * in the render the notification causes: one commit, and every copy of a
   * list (a node shown in two places) in it.
   */
  readChildren: (parentKey: string, version: number) => HeldList | undefined
  /** A `useChildren` has kept the list it read; a prime is spent. */
  keptChildren: (parentKey: string) => void
  /**
   * A `useChildren` says its list is on screen, so a landing that names it
   * reads it, with how it is read (the Library's orphans alone).
   */
  registerChildrenList: (parentKey: string, options?: ListOptions) => () => void
  /**
   * A `useChildren` says which rows its list shows: for the next edit to
   * compare, and for a change set naming one of their blocks to read it. A
   * long list shows the windows it holds (EA10).
   */
  showChildren: (parentKey: string, held: HeldList) => void
  /**
   * A long list on screen wants the rows `lo` to `hi` (EA10,
   * docs/plans/ea10-long-lists-by-window.md, §3): the windows it lacks are
   * read, and the rows outside `keep` let go; its hook hears the list when
   * they land, with no row travelling.
   */
  extendList: (parentKey: string, lo: number, hi: number, keep: ReadonlyArray<readonly [number, number]>) => Promise<void>
  /**
   * A row of a long list no window holds, wanted on screen (a focus, a
   * reveal): the rows around it are read, by its block, and held with the
   * rest (EA10, §4). `held` when a window holds it already, `landed` once
   * read, `absent` when the list has no row of it, `moving` when the list
   * changed while it was read: its own landing is on its way, and a row
   * still missing after it is asked for again.
   */
  readAround: (parentKey: string, blockId: string) => Promise<RowAround>
  /**
   * A list of entries on screen says which blocks it shows, which lists it
   * read and which nodes its entries link to (References, a tag's page, the
   * Trash): a landing that names one notifies `topic`. Returns the
   * unsubscribe.
   */
  showBlocks: (topic: string, blocks: Iterable<string>, lists?: Iterable<string>, links?: Iterable<string>) => () => void
  /**
   * Whether a row comes or goes with the edit React is committing
   * (`lib/row-presence.ts`): read by a row as it mounts, to fade in, and as
   * it unmounts, to leave a closing space (`lib/row-leave.ts`).
   */
  isArriving: (placementId: string) => boolean
  isLeaving: (placementId: string) => boolean
  /**
   * A bump is fetching this list. A `useChildren` that mounts meanwhile (a
   * host Tab or a drop just expanded) waits for it, where its own fetch
   * could land a commit ahead of the other lists.
   */
  isRefreshing: (parentKey: string) => boolean
  /**
   * Land an edit the window made itself (P4, docs/plans/p4-instant-row-move.md):
   * the lists its ops change, from what the window shows and from `extra`
   * (lists it holds off screen, a closed row's read ahead), in one commit
   * now, the rows travelling as a landing's do. `keep`: lists that mount
   * again in the commit as they are, a moved row's open ones. Returns the
   * edit's number, for `settleEdit`, or null when it changes nothing on
   * screen, and the caller goes the main process's way.
   */
  landEdit: (ops: readonly OutlineOp[], extra?: ReadonlyMap<string, readonly BlockWithPlacement[]>, options?: EditLanding) => number | null
  /**
   * The main process answered an edit: `ok`, it holds it; refused, the lists
   * it changed read again, and its rows go back where the main process
   * keeps them.
   */
  settleEdit: (seq: number, ok: boolean) => void
  /**
   * A list read for a hook that mounts with none stashed, brought up to the
   * edits made while it read: its first window, which a short list fills.
   */
  readList: (parentId: string | null, options?: ListOptions) => Promise<HeldList>
  /** The rows a list on screen shows, by its key: a long list's, the windows it holds. */
  shownList: (parentKey: string) => readonly BlockWithPlacement[] | undefined
  /**
   * The rows a list shows, or the window read ahead for it and nothing has
   * changed since (`readAheadAround`): what a gesture at the key may stand
   * on. A list held in part is none: a gesture into it goes the main
   * process's way (EA10). One read ahead as its first rows and its last
   * stands for a move into it of `moving`, the block its read found no row
   * of: a Tab under a closed row with a long list (§4).
   */
  heldList: (parentKey: string, moving?: string) => readonly BlockWithPlacement[] | undefined
  /**
   * The positions a list's view hides (its done tasks), by the list's key,
   * as its reads brought them and the ticks at the key added: what a row
   * made or moved there at the key keeps its position clear of (`HiddenOf`,
   * 2026-11-14). Undefined for a list that hides none, or none read.
   */
  hiddenIn: (parentKey: string) => readonly string[] | undefined
  /**
   * The caret settled in a row (P4, docs/plans/p4-instant-row-move.md, §7):
   * read the rows of the row above it and of its own, where either is
   * closed and has rows, for the Tab, Shift+Enter or Enter then Tab it may
   * take next; and, in a wrapper's only row, the node's row the wrapper
   * becomes when that row leaves it.
   */
  readAheadAround: (parentKey: string, placementId: string) => void
  /** A wrapper's node as read ahead (`readAheadAround`), by the wrapper's placement, while nothing changed it. */
  unwrapAhead: (wrapperPlacementId: string) => UnwrapAhead | undefined
  /**
   * A wrapper read ahead as staying a link when its last row leaves it: its
   * node has no other place (`cloneTarget`, docs/plans/exact-clones.md,
   * decision 9), so the gesture takes its row away and leaves the link.
   */
  wrapperStays: (wrapperPlacementId: string) => boolean
  /**
   * A row's Tab or Shift+Tab into a list a view orders, as read ahead: the
   * move, and that list as the main process lists it with the row in it.
   */
  viewAhead: (placementId: string, toParentId: string | null) => ViewAhead | undefined
  /** A row on screen by its placement: it, and the list that shows it (a long list's run around it). */
  rowWhere: (placementId: string) => { row: BlockWithPlacement; list: readonly BlockWithPlacement[] } | undefined
}

/** A move into a list a view orders, read ahead (`viewAhead`). */
export interface ViewAhead {
  op: MoveOp
  rows: readonly BlockWithPlacement[]
}

/** How an edit made at the key lands (`landEdit`). */
export interface EditLanding {
  keep?: readonly string[]
  still?: readonly string[]
  swapped?: readonly SwappedPlacement[]
  /**
   * The caret's row as its editor holds it: typing whose save is on its way
   * (`closeTypingRun` sent it before the edit). A row the edit remounts
   * shows it, where the list's copy holds the text from before.
   */
  live?: { blockId: string; content: string }
  /** The rows the edit makes, by placement, as the main process will read them back. */
  made?: ReadonlyMap<string, BlockWithPlacement>
  /**
   * Lists as the main process read them ahead with the edit made (a list a
   * view orders, `viewAhead`): landed as they are, the ranks and groups its
   * view gives them with them.
   */
  overrides?: ReadonlyMap<string, readonly BlockWithPlacement[]>
}

const GLOBAL_TOPIC = '*'
const CHILDREN_PREFIX = 'children:'

/**
 * Rows travel only in a commit where this topic changed (`useRowTravel`,
 * `RowTravel.tsx`), or their pane's. It changes with the lists a structural
 * bump hands out, in the same notification, so it lands in their commit. A
 * view that loads, a list that arrives late, a filter or a navigation move
 * rows without it, and rows snap to their places (motion rule 2). A collapse
 * doesn't change it either: what collapses shrinks on a tween and pushes the
 * rows below along (`CollapsibleBody`).
 */
export const ROW_TRAVEL_TOPIC = 'row-travel'

/** Topic key of a children list: the parent's id, or `null` for the roots. */
function parentOfKey(key: string): string | null {
  return key === 'null' ? null : key
}

interface Stash {
  held: HeldList
  /** The topic version the list is for; read at any other, it's stale. */
  version: number
  /** A bump's stash lives until its commit is over; a prime until kept, or briefly. */
  kind: 'bump' | 'prime'
  /** A prime every mount reads while it lasts (`PrimeOptions.shared`). */
  shared?: boolean
  /** When a prime was made, or which bump made the list. */
  at: number
  /**
   * The version of a node's history it was read from (H2), null for today.
   * Read in another, it's another version's list: a jump's prime that no
   * page took, its page already open, filled the next version's page as a
   * step remounted it, and a row's editor takes its text once (2026-10-18).
   */
  scope: string | null
}

/**
 * How long a prime waits for its list to mount. The hoist mounts it within a
 * frame or two; one left longer would show rows from before later edits.
 */
const PRIME_TTL_MS = 1000

/**
 * How long a read ahead waits (`PrimeOptions.shared`): a pause in the
 * scroll is longer than a hoist's frame, and an edit to the list since it
 * was read drops it whatever its age.
 */
const SHARED_PRIME_TTL_MS = 30_000

/** Past this many stashes, a prime sweeps out the primes no list read in time. */
const SWEEP_AT = 256

function primeLasts(s: Stash): number {
  return s.shared === true ? SHARED_PRIME_TTL_MS : PRIME_TTL_MS
}

/**
 * How deep a bump follows rows that appear for the first time. A subtree an
 * undo brings back mounts one level per row; past this, deeper lists fetch
 * for themselves.
 */
const NEW_ROW_DEPTH = 4

/**
 * A change set no edit of this window takes lands by itself once its writes
 * pause this long: a write fired with no bump still reaches the screen.
 */
export const OWN_PAUSE_MS = 100

/** Another window's change sets land once its writes pause this long (W1). */
export const OTHER_PAUSE_MS = 50

/**
 * What a landing brings: the lists its edit names, read wherever they are,
 * since a row the edit opens mounts its list in the commit (a change set's
 * are read only where on screen: the Library's filing after every move read
 * its 700 rows, and their rows four levels down, once a move, 2026-10-10),
 * and how its edit lands.
 */
interface Caller {
  lists: string[]
  others: string[]
  travel: boolean
  still: string[]
  swapped: SwappedPlacement[]
  after: Array<() => void>
}

const NO_CALLER: Caller = { lists: [], others: [], travel: true, still: [], swapped: [], after: [] }

/** The history's steps, as a landing waits for them (`historyStore`); tests pass their own. */
interface Steps {
  /** A step is open: its writes are under way. */
  open: () => boolean
  /** Hear each step close. Returns the unsubscribe. */
  onClose: (fn: () => void) => () => void
}

const HISTORY_STEPS: Steps = {
  open: () => historyStore.isBatching(),
  onClose: (fn) => historyStore.onStepClosed(fn),
}

/** Two bumps made inside one step, as the one that lands when it closes. */
function mergeCallers(a: Caller, b: Caller): Caller {
  return {
    lists: [...new Set([...a.lists, ...b.lists])],
    others: [...new Set([...a.others, ...b.others])],
    travel: a.travel || b.travel,
    still: [...new Set([...a.still, ...b.still])],
    swapped: [...a.swapped, ...b.swapped],
    after: [...a.after, ...b.after],
  }
}

export const DataVersionContext = createContext<DataVersionContextValue>({
  subscribe: () => () => {},
  getVersion: () => 0,
  bump: () => {},
  refreshEverything: () => {},
  hear: () => {},
  primeChildren: () => {},
  readChildren: () => undefined,
  keptChildren: () => {},
  registerChildrenList: () => () => {},
  showChildren: () => {},
  extendList: () => Promise.resolve(),
  readAround: () => Promise.resolve('absent'),
  showBlocks: () => () => {},
  isArriving: () => false,
  isLeaving: () => false,
  isRefreshing: () => false,
  landEdit: () => null,
  settleEdit: () => {},
  readList: (parentId) => localDataService.getChildren(parentId).then(heldWhole),
  shownList: () => undefined,
  heldList: () => undefined,
  hiddenIn: () => undefined,
  readAheadAround: () => {},
  unwrapAhead: () => undefined,
  wrapperStays: () => false,
  viewAhead: () => undefined,
  rowWhere: () => undefined,
})

/** A list's rows in the order of their positions, whatever a view shows. */
function byPosition(rows: readonly BlockWithPlacement[]): BlockWithPlacement[] {
  return [...rows].sort((a, b) => (a.placement.position < b.placement.position ? -1 : 1))
}

/** Whether a row's view hides its done tasks, which its count of rows leaves out. */
function hidesDone(row: BlockWithPlacement): boolean {
  return row.block.view?.hideDone === true
}

/**
 * A closed row's rows are read ahead whole up to this many; a longer list
 * is read ahead as its first rows and its last (EA10, §4).
 */
const READ_AHEAD_CAP = LIST_FIRST_WINDOW

/**
 * An edit made at the key, kept while a read sent before it may land: the
 * read is brought up to it (`reapply`). `keys` are the lists it changed, read
 * again should the main process refuse it; `rows`, each moved row as the
 * edit found it.
 */
interface MadeEdit {
  seq: number
  ops: readonly OutlineOp[]
  keys: string[]
  rows: ReadonlyMap<string, BlockWithPlacement>
  /** Lists landed as the main process read them ahead (`EditLanding.overrides`). */
  overrides: ReadonlyMap<string, readonly BlockWithPlacement[]>
  settled: boolean
}

export function DataVersionProvider({
  children,
  fetchLists,
  fetchWindows = (reads) => localDataService.readChildrenWindows(reads),
  fetchRows = (pairs) => Promise.all(pairs.map(([parentId, blockId]) => localDataService.getChildUnder(parentId, blockId))),
  answered = answeredUpTo,
  steps = HISTORY_STEPS,
}: {
  children: React.ReactNode
  /** Lists read whole, cut into the windows asked: a test's fetcher, in place of `fetchWindows`. */
  fetchLists?: FetchLists
  /** How lists are read, by window (EA10). */
  fetchWindows?: FetchWindows
  /** How rows are fetched alone; tests pass their own. */
  fetchRows?: FetchRows
  /** The last change set an answer named (`lib/ipc.ts`); tests pass their own. */
  answered?: () => number
  /**
   * An edit's open step (a history batch): its writes are under way, and a
   * bump made inside it lands when the step closes, or the outline would
   * paint the edit half done.
   */
  steps?: Steps
}) {
  const versions = useRef(new Map<string, number>())
  const listeners = useRef(new Map<string, Set<() => void>>())
  const stashes = useRef(new Map<string, Stash>())
  const mountedLists = useRef(new Map<string, number>())
  const refreshing = useRef(new Map<string, number>())
  // What each list on screen shows, and what the edit being committed brings
  // and takes away.
  const shown = useRef(new Map<string, readonly string[]>())
  // The blocks of each list's rows, for a change set naming one.
  const shownBlocks = useRef(new Map<string, ReadonlySet<string>>())
  // The nodes each list's rows link to, whose tags their links draw.
  const shownLinks = useRef(new Map<string, ReadonlySet<string>>())
  // Each list's rows as shown, a long list's windows, and the lists whose
  // rows can be read alone (`OnScreen.byRow`): a change to a row's block
  // reads that row, and puts it in the list.
  const shownRows = useRef(new Map<string, HeldList>())
  const byRowLists = useRef(new Set<string>())
  // The lists of entries on screen, each registration apart.
  const entries = useRef(new Map<string, Set<ShownEntries>>())
  const presence = useRef<(RowPresence & { at: number }) | null>(null)
  // Rows a prime brings, fading in when the primed list mounts them.
  const primedArrivals = useRef(new Set<string>())
  const bumpCount = useRef(0)
  // How each list on screen is read: the options its registrations ask,
  // each counted, a whole read winning over a window, which it holds.
  const optRegs = useRef(new Map<string, Map<number, ListOptions>>())
  const optsOf = useCallback((key: string): ListOptions => {
    const regs = optRegs.current.get(key)
    if (regs === undefined) return {}
    let whole = false
    let orphansOnly = false
    let within: string | undefined
    for (const o of regs.values()) {
      if (o.whole === true) whole = true
      if (o.orphansOnly === true) orphansOnly = true
      if (o.within !== undefined && (within === undefined || o.within !== key)) within = o.within
    }
    return { ...(whole ? { whole } : {}), ...(orphansOnly ? { orphansOnly } : {}), ...(within !== undefined ? { within } : {}) }
  }, [])
  const regCount = useRef(0)
  // The positions each list's view hides, by the list's key, as its reads
  // bring them (`ListWindow.hidden`): a read that reaches the whole list
  // replaces what was held, one of part of it adds to it. More than the list
  // hides only narrows where a row made at the key goes.
  const hiddenRows = useRef(new Map<string, Set<string>>())
  const noteHidden = useCallback((fetch: FetchWindows): FetchWindows => async (reads) => {
    const windows = await fetch(reads)
    reads.forEach((read, i) => {
      const w = windows[i]
      if (w === undefined) return
      const key = listKey(read.parentId)
      const whole = w.start === 0 && w.rows.length === w.length
      if (w.hidden === undefined) {
        if (whole) hiddenRows.current.delete(key)
        return
      }
      const held = whole ? new Set<string>() : (hiddenRows.current.get(key) ?? new Set<string>())
      for (const position of w.hidden) held.add(position)
      if (held.size === 0) hiddenRows.current.delete(key)
      else hiddenRows.current.set(key, held)
    })
    return windows
  }, [])
  const hiddenIn = useCallback((parentKey: string) => {
    const held = hiddenRows.current.get(parentKey)
    return held === undefined ? undefined : [...held].sort()
  }, [])
  const fetchRef = useRef<FetchWindows>(noteHidden(fetchLists !== undefined ? windowsOfWhole(fetchLists) : fetchWindows))
  fetchRef.current = noteHidden(fetchLists !== undefined ? windowsOfWhole(fetchLists) : fetchWindows)
  // A hook's own read of a list it mounts with none stashed; with a test's
  // fetcher, a list read alone, as the hooks read it before windows.
  const ownRef = useRef<FetchWindows>(noteHidden(fetchWindows))
  ownRef.current = noteHidden(fetchLists !== undefined ? windowsOfWhole((ids) => Promise.all(ids.map((id) => localDataService.getChildren(id)))) : fetchWindows)
  const fetchRowsRef = useRef(fetchRows)
  fetchRowsRef.current = fetchRows
  const answeredRef = useRef(answered)
  answeredRef.current = answered
  const stepsRef = useRef(steps)
  stepsRef.current = steps
  // The bumps made inside the open step, as one.
  const inStep = useRef<Caller | null>(null)
  // Lists that began reading inside the open step (a closed row it opened):
  // they wait for its landing, which reads them with its other lists; and
  // those of them no landing has read yet.
  const openedInStep = useRef(new Set<string>())
  const awaiting = useRef(new Set<string>())
  // The change sets heard and not landed yet, in the order heard, and the
  // pauses after which they land by themselves.
  const queue = useRef<ChangeSet[]>([])
  const ownPause = useRef<ReturnType<typeof setTimeout> | null>(null)
  const otherPause = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scopeSwitch = useScopeSwitch()
  // The edits made at the key (P4), in the order made, and the list reads in
  // flight, each with the last edit made when it was sent.
  const editSeq = useRef(0)
  const edits = useRef<MadeEdit[]>([])
  const listReads = useRef(new Map<number, number>())
  const readCount = useRef(0)
  // Lists read ahead for the caret's row (P4, §7), each with the version of
  // its list when it was read: a list that moved since is read again. A list
  // read ahead past its first window is none: its Tab goes the main
  // process's way.
  // A list read ahead: its rows, as a list held in part when it is long, and
  // the block a move into it may bring, which its read found no row of.
  const aheads = useRef(new Map<string, { rows: readonly BlockWithPlacement[]; held: HeldList; free?: string; version: number }>())
  // The node's row each wrapper becomes, read ahead by the wrapper's placement.
  const unwraps = useRef(new Map<string, UnwrapAhead & { parentKey: string }>())
  // The wrappers read ahead as staying links, by placement.
  const stays = useRef(new Map<string, { wrapperId: string; canonicalId: string; parentKey: string }>())
  // A row's moves into lists views order, read ahead, by the row's placement.
  const viewMoves = useRef(new Map<string, ViewAhead[]>())

  const getVersion = useCallback((topic: string): number => {
    return (versions.current.get(topic) ?? 0) + (versions.current.get(GLOBAL_TOPIC) ?? 0)
  }, [])

  const subscribe = useCallback((topic: string, callback: () => void) => {
    // Subscribe to both the specific topic and the global topic
    for (const t of [topic, GLOBAL_TOPIC]) {
      if (!listeners.current.has(t)) listeners.current.set(t, new Set())
      present(listeners.current.get(t)).add(callback)
    }
    return () => {
      for (const t of [topic, GLOBAL_TOPIC]) {
        const set = listeners.current.get(t)
        set?.delete(callback)
        if (set?.size === 0 && t !== GLOBAL_TOPIC) listeners.current.delete(t)
      }
    }
  }, [])

  const notify = useCallback((topics: string[]) => {
    for (const topic of topics) {
      versions.current.set(topic, (versions.current.get(topic) ?? 0) + 1)
      auditNotify(topic, listeners.current.get(topic)?.size ?? 0)
      listeners.current.get(topic)?.forEach(cb => { cb() })
    }
  }, [])

  /**
   * An edit is kept while a read sent before it may land; once settled and
   * older than every read in flight, it goes. An edit not settled stays, for
   * the lists a refusal reads again.
   */
  const sweepEdits = useCallback(() => {
    let oldest = Infinity
    for (const sentAt of listReads.current.values()) oldest = Math.min(oldest, sentAt)
    edits.current = edits.current.filter((e) => !e.settled || e.seq > oldest)
  }, [])

  /**
   * Lists read with `sentAt` the last edit made when the read was sent,
   * brought up to every edit made since. The main process answers calls in
   * the order made (`lib/ipc.ts`), so a read holds every edit sent before it
   * and none sent after.
   */
  const reapply = useCallback((keys: readonly string[], lists: HeldList[], sentAt: number): HeldList[] => {
    const later = edits.current.filter((e) => e.seq > sentAt)
    if (later.length === 0) return lists
    const held = new Map<string, HeldList>(keys.map((key, i) => [key, present(lists[i])]))
    const current = new Map<string, readonly BlockWithPlacement[]>(keys.map((key, i) => [key, present(lists[i]).rows]))
    for (const e of later) {
      for (const [key, rows] of applyOutlineOps(current, e.ops, e.rows)) current.set(key, rows)
      // A list read ahead with the edit made is that list then: nothing
      // changed it since, or the read ahead would have gone.
      for (const [key, rows] of e.overrides) if (current.has(key)) current.set(key, rows)
    }
    // A long list takes the edit where its windows can place it, and is
    // left as read where they can't: the edit's own landing reads it again.
    return keys.map((key) => {
      const was = present(held.get(key))
      const rows = present(current.get(key))
      return rows === was.rows ? was : (fitEdit(was, [...rows]) ?? was)
    })
  }, [])

  /** Lists `read` reads, with every edit made while it read applied (`reapply`). */
  const guardedRead = useCallback(async (keys: readonly string[], read: () => Promise<HeldList[]>): Promise<HeldList[]> => {
    const sentAt = editSeq.current
    const id = ++readCount.current
    listReads.current.set(id, sentAt)
    try {
      return reapply(keys, await read(), sentAt)
    } finally {
      listReads.current.delete(id)
      sweepEdits()
    }
  }, [reapply, sweepEdits])

  /**
   * Lists read in one call by window (EA10), each brought up to date where
   * it is held (`readsOf`: each run again from its first row) or read from
   * its start, with every edit made while they were read applied. `at`: read
   * in that version's scope, for a page not in view yet, where no edit of
   * this one's applies.
   */
  const fetchGuarded = useCallback((keys: readonly string[], at?: string | null, page?: string) => {
    const read = async () => {
      const plan = keys.map((key) => {
        const held = mountedLists.current.has(key) ? shownRows.current.get(key) : undefined
        // A page not on screen yet, read as its own page reads it (U4, drift 5).
        const opts = key === page && !mountedLists.current.has(key) ? { within: key } : optsOf(key)
        return { key, reads: readsOfList(key, held, opts) }
      })
      const reads: ChildrenWindowRead[] = plan.flatMap(({ reads }) => reads)
      const windows = await inScope(at === undefined ? historyScope() : at, () => fetchRef.current(reads))
      return heldFrom(windows, plan.map(({ reads }) => reads.length))
    }
    return at === undefined ? guardedRead(keys, read) : read()
  }, [guardedRead, optsOf])

  /**
   * The lists asked for, and the lists of rows that appear in them for the
   * first time: a row an undo brings back, or a merge moves, mounts its own
   * list in the same commit, and would otherwise fetch it a frame late.
   */
  const fetchWithNewRows = useCallback(async (first: string[], scope?: string | null, page?: string): Promise<ReadBatch[]> => {
    let batch = await fetchGuarded(first, scope, page)
    const batches: ReadBatch[] = [{ keys: first, lists: batch, upTo: editSeq.current }]
    const known = new Set([...first, ...mountedLists.current.keys()])
    for (let depth = 0; depth < NEW_ROW_DEPTH; depth++) {
      const fresh = [...new Set(batch.flatMap((held) => held.rows).map((row) => row.block.id))].filter((id) => !known.has(id))
      if (fresh.length === 0) break
      fresh.forEach((id) => known.add(id))
      batch = await fetchGuarded(fresh, scope)
      batches.push({ keys: fresh, lists: batch, upTo: editSeq.current })
    }
    return batches
  }, [fetchGuarded])

  /**
   * The rows a landing reads alone (`Landing.rows`), each put into its list
   * as shown, where every other row keeps its object. A row its list's read
   * brought without facts (past its first, `ROW_FACTS_CAP`) stays without
   * them, as a whole read gives it. A list one of whose rows is no longer
   * under it is read whole.
   */
  const readRows = useCallback(async (reads: Array<[string, string[]]>): Promise<ReadBatch[]> => {
    const keys: string[] = []
    const lists: HeldList[] = []
    if (reads.length === 0) return []
    const pairs = reads.flatMap(([key, ids]) => ids.map((id): [string, string] => [key, id]))
    const sentAt = editSeq.current
    const fresh = await fetchRowsRef.current(pairs)
    const read = new Map<string, BlockWithPlacement | null>()
    pairs.forEach(([key, id], i) => read.set(`${key} ${id}`, fresh[i] ?? null))
    // A list an edit made at the key changed while its rows were read is
    // read whole, and brought up to the edit (P4).
    const edited = new Set(edits.current.filter((e) => e.seq > sentAt).flatMap((e) => e.keys))
    const whole: string[] = []
    for (const [key, ids] of reads) {
      if (edited.has(key) || ids.some((id) => read.get(`${key} ${id}`) === null)) {
        whole.push(key)
        continue
      }
      keys.push(key)
      const held = shownRows.current.get(key) ?? NO_HELD
      lists.push({
        ...held,
        rows: held.rows.map((row) => {
          const next = read.get(`${key} ${row.block.id}`)
          if (next === undefined || next === null) return row
          if (row.facts !== undefined) return next
          const { facts: _facts, ...rest } = next
          return rest
        }),
      })
    }
    const batches: ReadBatch[] = [{ keys, lists, upTo: editSeq.current }]
    if (whole.length > 0) {
      const wholes = await fetchGuarded(whole)
      batches.push({ keys: whole, lists: wholes, upTo: editSeq.current })
    }
    return batches
  }, [fetchGuarded])

  /**
   * Hand `lists` to their hooks in one notification with `toNotify`, then
   * `afterNotify`: every list stashed for the version its hook will read
   * once notified, so React renders them in one commit. A new row's list
   * isn't notified: its hook mounts in that commit, at the version it has
   * now. Rows come and go, and travel, where `landing` says.
   */
  const landLists = useCallback((
    fetched: readonly string[],
    lists: readonly HeldList[],
    toNotify: readonly string[],
    afterNotify: (() => void) | undefined,
    landing: { global: boolean; travel: boolean; still: readonly string[]; swapped: readonly SwappedPlacement[] },
    scopeAt: string | null,
  ) => {
    const notified = new Set(toNotify)
    const at = ++bumpCount.current
    // Rows come and go only where they travel.
    if (landing.travel) {
      presence.current = { ...rowPresence(shown.current, fetched, lists.map((held) => [...held.rows]), new Set(landing.still), landing.swapped), at }
      // Every row's layout snapshot, taken now, while the DOM still shows
      // the lists as they were: a row that moves morphs from this box
      // (lib/row-layout-group.ts).
      snapshotRowLayouts()
    }
    fetched.forEach((key, i) => {
      awaiting.current.delete(key)
      stashes.current.set(key, {
        held: present(lists[i]),
        version: getVersion(CHILDREN_PREFIX + key) + (landing.global || notified.has(CHILDREN_PREFIX + key) ? 1 : 0),
        kind: 'bump',
        at,
        scope: scopeAt,
      })
    })
    notify([...toNotify])
    afterNotify?.()
    // A notified update renders, and its effects run, before the next
    // task, so a stash no hook kept by then belongs to a list that went
    // away. Left, a later mount of that parent would read it stale. A
    // later bump's stash for the same list stays.
    setTimeout(() => {
      for (const key of fetched) {
        const s = stashes.current.get(key)
        if (s?.kind === 'bump' && s.at === at) stashes.current.delete(key)
      }
      if (presence.current?.at === at) presence.current = null
    }, 0)
  }, [getVersion, notify])

  /**
   * Read `keys` in one call per level, and the rows `rows` names alone,
   * hand every list to its hooks in one notification with `toNotify`, then
   * `afterNotify`. `global`: every topic moves, a refresh of everything.
   */
  const fetchAndNotify = useCallback((
    keys: string[],
    toNotify: string[],
    afterNotify: (() => void) | undefined,
    landing: { global: boolean; travel: boolean; still: string[]; swapped: SwappedPlacement[]; seqs: number[] },
    rows: Array<[string, string[]]> = [],
  ) => {
    if (keys.length === 0 && rows.length === 0) {
      notify(toNotify)
      afterNotify?.()
      shownCheck.landed(landing.seqs)
      return
    }
    const reading = [...keys, ...rows.map(([key]) => key)]
    const settle = () => {
      for (const key of reading) {
        const n = (refreshing.current.get(key) ?? 1) - 1
        if (n <= 0) refreshing.current.delete(key)
        else refreshing.current.set(key, n)
      }
    }
    for (const key of reading) refreshing.current.set(key, (refreshing.current.get(key) ?? 0) + 1)
    // The version of a node's history the lists are read from (`Stash.scope`).
    const scopeAt = historyScope()
    // A list read waits here for the reads that follow it, the lists under
    // its rows: an edit made at the key meanwhile is kept, and applied to it
    // as it lands. Landed as read, it took away the row an Enter had just
    // made, and the caret with it (backlog #1966).
    const waiting = ++readCount.current
    listReads.current.set(waiting, editSeq.current)
    const landed = () => {
      listReads.current.delete(waiting)
      sweepEdits()
    }
    Promise.all([keys.length === 0 ? [] : fetchWithNewRows(keys), readRows(rows)]).then((read) => {
      const batches = read.flat()
      return {
        keys: batches.flatMap((b) => b.keys),
        lists: batches.flatMap((b) => reapply(b.keys, b.lists, b.upTo)),
      }
    }).finally(landed).then(
      ({ keys: fetched, lists }) => {
        settle()
        // A list read back as it shows lands nothing: an edit the window
        // made at the key, confirmed (P4), or a change set that named a list
        // its writes left as it was. Its hooks hear nothing, and with no
        // list changed, no row travels.
        const landKeys: string[] = []
        const landRows: HeldList[] = []
        const quiet = new Set<string>()
        fetched.forEach((key, i) => {
          const was = shownRows.current.get(key)
          if (!landing.global && was !== undefined && mountedLists.current.has(key) && sameHeld(was, present(lists[i]))) {
            awaiting.current.delete(key)
            quiet.add(CHILDREN_PREFIX + key)
            return
          }
          landKeys.push(key)
          landRows.push(present(lists[i]))
        })
        const topics = toNotify.filter((t) => !quiet.has(t) && !(t === ROW_TRAVEL_TOPIC && landKeys.length === 0))
        landLists(landKeys, landRows, topics, afterNotify, landing, scopeAt)
        shownCheck.landed(landing.seqs)
      },
      (err: unknown) => {
        // The hooks fetch for themselves, as before.
        settle()
        console.error('children refresh failed', err)
        notify(toNotify)
        afterNotify?.()
        shownCheck.landed(landing.seqs)
      },
    )
  }, [notify, fetchWithNewRows, readRows, landLists, reapply, sweepEdits])

  /** What the window shows, as the map reads it (`lib/land-changes.ts`). */
  const onScreen = useCallback((): OnScreen => {
    const merged = new Map<string, ShownEntries>()
    for (const [topic, regs] of entries.current) {
      if (regs.size === 1) {
        merged.set(topic, present(regs.values().next().value))
        continue
      }
      const blocks = new Set<string>()
      const lists = new Set<string>()
      const links = new Set<string>()
      for (const r of regs) {
        for (const id of r.blocks) blocks.add(id)
        for (const id of r.lists) lists.add(id)
        for (const id of r.links) links.add(id)
      }
      merged.set(topic, { blocks, lists, links })
    }
    const lists = new Map<string, ReadonlySet<string>>()
    for (const [key, blocks] of shownBlocks.current) if (mountedLists.current.has(key)) lists.set(key, blocks)
    const links = new Map<string, ReadonlySet<string>>()
    for (const [key, targets] of shownLinks.current) if (mountedLists.current.has(key)) links.set(key, targets)
    const byRow = new Set<string>()
    for (const key of byRowLists.current) if (mountedLists.current.has(key)) byRow.add(key)
    return { lists, links, byRow, entries: merged, topics: listeners.current.keys() }
  }, [])

  const clearPauses = useCallback(() => {
    if (ownPause.current !== null) clearTimeout(ownPause.current)
    if (otherPause.current !== null) clearTimeout(otherPause.current)
    ownPause.current = null
    otherPause.current = null
  }, [])

  /** Every mounted list, and every topic: a refresh of everything. */
  const refreshEverything = useCallback((afterNotify?: () => void, to?: ScopeSwitch) => {
    const seqs = queue.current.map((c) => c.seq)
    queue.current = []
    clearPauses()
    if (to === undefined) {
      fetchAndNotify([...mountedLists.current.keys()], [GLOBAL_TOPIC], afterNotify, { global: true, travel: true, still: [], swapped: [], seqs })
      return
    }
    scopeSwitch.start(to, {
      mounted: () => mountedLists.current.keys(),
      read: fetchWithNewRows,
      // The page mounts anew, so no row travels, comes or goes.
      land: (keys, lists, scope) => { landLists(keys, lists, [GLOBAL_TOPIC], afterNotify, { global: true, travel: false, still: [], swapped: [] }, scope) },
      failed: () => { notify([GLOBAL_TOPIC]); afterNotify?.() },
      landed: (heard) => {
        shownCheck.landed(seqs)
        queue.current.push(...heard)
        // After the commit this is part of.
        if (heard.length > 0) queueMicrotask(() => { landRef.current(NO_CALLER) })
      },
    })
  }, [clearPauses, fetchAndNotify, fetchWithNewRows, landLists, notify, scopeSwitch])

  /**
   * Land the change sets queued, with a caller's lists and how its edit
   * lands: the lists on screen they name read in one call per level, every
   * topic notified in one go.
   */
  const land = useCallback((caller: Caller) => {
    const sets = queue.current
    queue.current = []
    clearPauses()
    if (caller.others.length > 0) notify(caller.others)
    const afterNotify = caller.after.length === 0 ? undefined : () => { caller.after.forEach((fn) => { fn() }) }
    const changes = mergeChanges(sets)
    // What a row made under a block takes goes with a tag's change, or one to a block its read read (P4).
    forgetMadeUnder(changes)
    // An edited time that moved alone, to what shows it (#1910); a list whose view reads it counts as named below.
    landEdited(changes)
    // A move read ahead goes when a change set names the list it leaves or the one it goes into, the row, or a row of that list or its own rows.
    for (const [key, moves] of viewMoves.current) {
      const stale = moves.some(({ op, rows }) =>
        changes.all ||
        namesList(changes, listKey(op.from.parentId)) ||
        namesList(changes, listKey(op.to.parentId)) ||
        changes.blocks.has(op.blockId) ||
        rows.some((row) => changes.blocks.has(row.block.id) || namesList(changes, row.block.id)),
      )
      if (stale) viewMoves.current.delete(key)
    }
    // A wrapper's node read ahead goes when a change set names its list, the wrapper or the node.
    for (const [key, ahead] of unwraps.current) {
      const { op } = ahead
      if (changes.all || namesList(changes, ahead.parentKey) || namesList(changes, op.canonicalId) || changes.blocks.has(op.wrapperId) || changes.blocks.has(op.canonicalId) || changes.places.has(op.canonicalId)) {
        unwraps.current.delete(key)
      }
    }
    for (const [key, ahead] of stays.current) {
      if (changes.all || namesList(changes, ahead.parentKey) || namesList(changes, ahead.canonicalId) || changes.blocks.has(ahead.wrapperId) || changes.blocks.has(ahead.canonicalId) || changes.places.has(ahead.canonicalId)) {
        stays.current.delete(key)
      }
    }
    // A list read ahead for the caret is dropped when a change set names it,
    // or one of its rows: the next settle reads it again (P4).
    if (aheads.current.size > 0) {
      for (const [key, ahead] of aheads.current) {
        if (changes.all || namesList(changes, key) || ahead.rows.some((row) => changes.blocks.has(row.block.id))) aheads.current.delete(key)
      }
    }
    // A list read ahead whose rows link to a node retagged, trashed or
    // restored draws the tags it had: it is read again when it mounts.
    const relinked = relinkedBy(changes)
    if (relinked.size > 0) {
      for (const [key, s] of stashes.current) {
        if (s.kind === 'prime' && s.held.rows.some((row) => Object.keys(row.facts?.links ?? {}).some((id) => relinked.has(id)))) {
          stashes.current.delete(key)
        }
      }
    }
    if (changes.all) {
      fetchAndNotify([...mountedLists.current.keys()], [GLOBAL_TOPIC], afterNotify, { global: true, travel: true, still: [], swapped: [], seqs: changes.seqs })
      return
    }
    const landing = sets.length === 0 ? { lists: [], rows: [], topics: [] } : landingFor(changes, onScreen())
    const keys = [...new Set([...caller.lists, ...landing.lists])]
    // A row a change set names, read alone and put into its list, unless the
    // list is read whole (typing's save reads no list).
    const rows = landing.rows.filter(([key]) => !keys.includes(key))
    const listTopics = [...new Set([...caller.lists, ...landing.lists].map((key) => CHILDREN_PREFIX + key))]
    // Rows travel where an edit moves them: a list it names, or one its
    // writes changed. A list read again for a row's text or counts moves
    // none, and every row re-renders on the travel topic.
    const travel = caller.travel && (caller.lists.length > 0 || landing.lists.some((key) => namesList(changes, key)))
    const toNotify = [...new Set([...listTopics, ...(travel ? [ROW_TRAVEL_TOPIC] : []), ...landing.topics])]
    fetchAndNotify(keys, toNotify, afterNotify, { global: false, travel, still: caller.still, swapped: caller.swapped, seqs: changes.seqs }, rows)
  }, [clearPauses, notify, fetchAndNotify, onScreen])

  const landRef = useRef(land)
  landRef.current = land

  /** Land once the window has heard every change set the answers so far named. */
  const landHeard = useCallback((caller: Caller) => {
    const upTo = answeredRef.current()
    if (heardSeq() >= upTo) land(caller)
    else void whenHeard(upTo).then(() => { land(caller) })
  }, [land])

  const bump: BumpFn = useCallback((topics?: string[], afterNotify?: () => void, options?: BumpOptions) => {
    auditBump(topics)
    const named = topics ?? []
    const caller: Caller = {
      lists: [...new Set(named.filter(t => t.startsWith(CHILDREN_PREFIX)).map(t => t.slice(CHILDREN_PREFIX.length)))],
      others: named.filter(t => !t.startsWith(CHILDREN_PREFIX)),
      travel: options?.travel !== false,
      still: options?.still ?? [],
      swapped: options?.swapped ?? [],
      after: afterNotify === undefined ? [] : [afterNotify],
    }
    // A bump inside an edit's open step (a helper's, each row's of a
    // selection's delete) lands when the step closes, with every other made
    // in it: the outline never paints the edit half done.
    if (stepsRef.current.open()) {
      inStep.current = inStep.current === null ? caller : mergeCallers(inStep.current, caller)
      return
    }
    landHeard(caller)
  }, [landHeard])

  // The step closed: what its bumps named lands, with its writes.
  useEffect(() => steps.onClose(() => {
    const opened = [...openedInStep.current]
    openedInStep.current.clear()
    const caller = inStep.current
    inStep.current = null
    if (caller !== null) landHeard(caller)
    if (opened.length === 0) return
    // The edit's landing, from the step or the bump after it, is reading
    // them by now (its own mark holds them). One no landing reads reads
    // for itself.
    setTimeout(() => {
      const unread: string[] = []
      for (const key of opened) {
        const n = (refreshing.current.get(key) ?? 1) - 1
        if (n > 0) refreshing.current.set(key, n)
        else refreshing.current.delete(key)
        if (awaiting.current.delete(key)) unread.push(CHILDREN_PREFIX + key)
      }
      if (unread.length > 0) notify(unread)
    }, 0)
  }), [steps, landHeard, notify])

  const hear = useCallback((changes: ChangeSet, own: boolean) => {
    // A version of History in view reads from the version: closing it reads
    // everything, so nothing heard meanwhile is kept, but for what arrives
    // while that read is out.
    if (historyScope() !== null) {
      scopeSwitch.miss(changes)
      return
    }
    queue.current.push(changes)
    if (changes.all === true) {
      land(NO_CALLER)
      return
    }
    // An edit of this window lands its own writes; one fired with no bump
    // lands once the writes pause. Another window's land once its pause.
    // Neither lands while an edit's step is open.
    const pause = own ? ownPause : otherPause
    const ms = own ? OWN_PAUSE_MS : OTHER_PAUSE_MS
    const fire = () => {
      pause.current = null
      if (queue.current.length === 0) return
      if (stepsRef.current.open()) pause.current = setTimeout(fire, ms)
      else land(NO_CALLER)
    }
    if (pause.current !== null) clearTimeout(pause.current)
    pause.current = setTimeout(fire, ms)
  }, [land, scopeSwitch])

  const primeChildren = useCallback((parentKey: string, items: readonly BlockWithPlacement[] | HeldList, options?: PrimeOptions) => {
    const version = getVersion(CHILDREN_PREFIX + parentKey)
    if (options?.readAt !== undefined && options.readAt !== version) return
    const held = 'runs' in items ? items : heldWhole(items)
    if (options?.arrive === true) {
      const ids = held.rows.map((row) => row.placement.id)
      for (const id of ids) primedArrivals.current.add(id)
      // Read by the rows as they mount; gone with the prime if never read.
      setTimeout(() => { for (const id of ids) primedArrivals.current.delete(id) }, PRIME_TTL_MS)
    }
    const now = performance.now()
    stashes.current.set(parentKey, {
      held,
      version,
      kind: 'prime',
      at: now,
      scope: historyScope(),
      ...(options?.shared === true ? { shared: true } : {}),
    })
    if (stashes.current.size > SWEEP_AT) {
      for (const [key, s] of stashes.current) {
        if (s.kind === 'prime' && now - s.at > primeLasts(s)) stashes.current.delete(key)
      }
    }
  }, [getVersion])

  const readChildren = useCallback((parentKey: string, version: number) => {
    const s = stashes.current.get(parentKey)
    if (s?.version !== version || s.scope !== historyScope()) return undefined
    if (s.kind === 'prime' && performance.now() - s.at > primeLasts(s)) return undefined
    return s.held
  }, [])

  const keptChildren = useCallback((parentKey: string) => {
    const s = stashes.current.get(parentKey)
    if (s?.kind !== 'prime' || s.shared === true) return
    stashes.current.delete(parentKey)
    // Its rows have mounted, and read whether they arrive.
    for (const row of s.held.rows) primedArrivals.current.delete(row.placement.id)
  }, [])

  const registerChildrenList = useCallback((parentKey: string, options?: ListOptions) => {
    const counts = mountedLists.current
    counts.set(parentKey, (counts.get(parentKey) ?? 0) + 1)
    const reg = ++regCount.current
    let regs = optRegs.current.get(parentKey)
    if (regs === undefined) optRegs.current.set(parentKey, (regs = new Map()))
    regs.set(reg, options ?? {})
    // A row an edit opens inside its step: its rows come with the edit's
    // landing, in its commit, where a read of its own landed them a commit
    // ahead (a closed row reads no list until it opens, EA6).
    if (stepsRef.current.open() && !openedInStep.current.has(parentKey)) {
      openedInStep.current.add(parentKey)
      awaiting.current.add(parentKey)
      refreshing.current.set(parentKey, (refreshing.current.get(parentKey) ?? 0) + 1)
    }
    return () => {
      const own = optRegs.current.get(parentKey)
      own?.delete(reg)
      if (own?.size === 0) optRegs.current.delete(parentKey)
      const n = (counts.get(parentKey) ?? 1) - 1
      if (n <= 0) {
        counts.delete(parentKey)
        // A list that mounts again in the same commit (a moved row's, under
        // its new parent) said what it shows in its layout effect, before
        // this cleanup ran: it keeps it.
        queueMicrotask(() => {
          if (counts.has(parentKey)) return
          shown.current.delete(parentKey)
          shownBlocks.current.delete(parentKey)
          shownLinks.current.delete(parentKey)
          shownRows.current.delete(parentKey)
          byRowLists.current.delete(parentKey)
        })
      } else counts.set(parentKey, n)
    }
  }, [])

  const showChildren = useCallback((parentKey: string, held: HeldList) => {
    const rows = held.rows
    shown.current.set(parentKey, rows.map((row) => row.placement.id))
    const blocks = new Set(rows.map((row) => row.block.id))
    shownBlocks.current.set(parentKey, blocks)
    shownLinks.current.set(parentKey, new Set(linkTargetsOf(rows)))
    shownRows.current.set(parentKey, held)
    // A list read alone row by row: no view orders it, no block shows twice
    // in it, and it is neither the roots nor the Library, whose rows carry
    // the orphan mark its whole read gives.
    if (parentKey !== 'null' && parentKey !== LIBRARY_BLOCK_ID && blocks.size === rows.length && rows.every((row) => row.view === undefined)) {
      byRowLists.current.add(parentKey)
    } else byRowLists.current.delete(parentKey)
  }, [])

  const showBlocks = useCallback((topic: string, blocks: Iterable<string>, lists: Iterable<string> = [], links: Iterable<string> = []) => {
    const reg: ShownEntries = { blocks: new Set(blocks), lists: new Set(lists), links: new Set(links) }
    let regs = entries.current.get(topic)
    if (regs === undefined) entries.current.set(topic, (regs = new Set()))
    regs.add(reg)
    return () => {
      const now = entries.current.get(topic)
      now?.delete(reg)
      if (now?.size === 0) entries.current.delete(topic)
    }
  }, [])

  const isArriving = useCallback(
    (placementId: string) => presence.current?.arriving.has(placementId) === true || primedArrivals.current.has(placementId),
    [],
  )
  const isLeaving = useCallback((placementId: string) => presence.current?.leaving.has(placementId) === true, [])

  const isRefreshing = useCallback((parentKey: string) => refreshing.current.has(parentKey), [])

  const heldList = useCallback((parentKey: string, moving?: string) => {
    if (mountedLists.current.has(parentKey)) {
      const held = shownRows.current.get(parentKey)
      // A list held in part is none to stand on (EA10).
      return held !== undefined && isWhole(held) ? held.rows : undefined
    }
    const ahead = aheads.current.get(parentKey)
    if (ahead?.version !== getVersion(CHILDREN_PREFIX + parentKey)) return undefined
    return isWhole(ahead.held) || (moving !== undefined && ahead.free === moving) ? ahead.rows : undefined
  }, [getVersion])

  /** The rows of `parentKey`'s run around `placementId`, and the row's place in them (EA10). */
  const runAround = useCallback((parentKey: string, placementId: string): { list: readonly BlockWithPlacement[]; at: number } | undefined => {
    const held = shownRows.current.get(parentKey)
    if (held === undefined) return undefined
    const index = indexOf(held, placementId)
    const run = index === -1 ? undefined : runAt(held, index)
    return run === undefined ? undefined : { list: run.rows, at: index - run.start }
  }, [])

  /**
   * The row above the caret's, closed, with a list longer than a read ahead
   * takes whole, in your order: its first rows and its last, and whether the
   * caret's row is in it already (EA10, §4). A Tab under it then lands at
   * the key, the row last, and the list opens on its first rows and its end.
   */
  const readLongAhead = useCallback((above: BlockWithPlacement | undefined, row: BlockWithPlacement | undefined) => {
    const n = above?.facts?.children ?? 0
    if (above === undefined || row === undefined || n <= READ_AHEAD_CAP) return
    const key = above.block.id
    if (mountedLists.current.has(key) || above.block.view != null || heldList(key, row.block.id) !== undefined) return
    const version = getVersion(CHILDREN_PREFIX + key)
    let free: string | undefined
    void guardedRead([key], async () => {
      const [first, last, here] = await fetchRef.current([
        { parentId: key, at: { index: 0 }, count: LIST_FIRST_WINDOW },
        { parentId: key, at: { index: n - 1 }, count: 1 },
        { parentId: key, at: { around: row.block.id, index: 0, block: true }, count: 1 },
      ])
      // Its last row read where the list ends, and the three at one length.
      if (present(last).start + present(last).rows.length !== present(last).length || present(first).length !== present(last).length || present(here).length !== present(last).length) return [NO_HELD]
      free = present(here).rows.some((r) => r.block.id === row.block.id) ? undefined : row.block.id
      return [withWindows(heldOf(present(first)), [present(last)])]
    }).then(
      ([held]) => {
        if (held === undefined || held === NO_HELD || getVersion(CHILDREN_PREFIX + key) !== version) return
        aheads.current.set(key, { rows: held.rows, held, ...(free === undefined ? {} : { free }), version })
      },
      () => {},
    )
  }, [getVersion, heldList, guardedRead])

  const readAheadAround = useCallback((parentKey: string, placementId: string) => {
    const around = runAround(parentKey, placementId)
    if (around === undefined) return
    const { list, at } = around
    const keys = [list[at - 1], list[at]]
      .filter((row): row is BlockWithPlacement => {
        const n = row?.facts?.children ?? 0
        // A count leaves out the done tasks a view hides: such a row may
        // hold rows at keys a Tab into it must keep clear of.
        return row !== undefined && (n > 0 || hidesDone(row)) && n <= READ_AHEAD_CAP && heldList(row.block.id) === undefined
      })
      .map((row) => row.block.id)
    readUnwrapAhead(parentKey, list)
    readViewAhead(parentKey, list, at)
    readLongAhead(list[at - 1], list[at])
    if (keys.length === 0) return
    const versions = keys.map((key) => getVersion(CHILDREN_PREFIX + key))
    fetchGuarded(keys).then(
      (lists) => {
        keys.forEach((key, i) => {
          // A list grown past its first window meanwhile: its read ahead is
          // a long one's, at the next settle.
          if (getVersion(CHILDREN_PREFIX + key) === versions[i] && isWhole(present(lists[i]))) aheads.current.set(key, { rows: present(lists[i]).rows, held: present(lists[i]), version: present(versions[i]) })
        })
        // A closed row above whose rows a view orders: its Tab now reads.
        readViewAhead(parentKey, list, at)
      },
      () => {},
    )
  }, [getVersion, heldList, fetchGuarded, runAround, readLongAhead])

  /**
   * In a wrapper's only row: the node's row the wrapper becomes when the row
   * leaves it, as the main process would list it, read with a placement id
   * and a time made here, which the edit then sends.
   */
  const readUnwrapAhead = useCallback((parentKey: string, list: readonly BlockWithPlacement[]) => {
    if (list.length !== 1 || shownRows.current.get(parentKey)?.length !== 1) return
    let wrapper: BlockWithPlacement | undefined
    for (const [key, held] of shownRows.current) {
      if (!mountedLists.current.has(key)) continue
      wrapper = held.rows.find((r) => r.block.id === parentKey)
      if (wrapper !== undefined) break
    }
    // A wrapper in a list a view orders: the clone takes its own place there.
    // A wrapper with other places stays as it is when emptied
    // (`convertToClone` refuses it), so nothing turns it back.
    const target =
      wrapper === undefined || (wrapper.block.kind ?? null) !== null || wrapper.view !== undefined || wrapper.placementCount > 1
        ? null
        : parseSoleLink(wrapper.block.content)
    if (wrapper === undefined || target === null || target.id === parentKey || unwraps.current.has(wrapper.placement.id) || stays.current.has(wrapper.placement.id)) return
    const op: UnwrapOp = {
      kind: 'unwrap',
      placementId: wrapper.placement.id,
      wrapperId: parentKey,
      canonicalId: target.id,
      newPlacementId: crypto.randomUUID(),
      at: clockNow(),
    }
    const outer = wrapper.placement.parentId
    // The wrapper's last row taken away, then the wrapper unwrapped: as the
    // gesture leaves it.
    const only = present(list[0])
    const leave: OutlineOp = { kind: 'move', placementId: only.placement.id, blockId: only.block.id, from: { parentId: parentKey, position: only.placement.position }, to: { parentId: outer, position: 'zzzzzz' } }
    // A node with no other place keeps the wrapper a link, once emptied: a
    // link to a node in no other place stays one (`cloneTarget`).
    localDataService.getPlaceCount(target.id).then(
      (places) => {
        if (places === 0) {
          stays.current.set(op.placementId, { wrapperId: parentKey, canonicalId: target.id, parentKey: outer ?? 'null' })
          return
        }
        return localDataService.previewOutlineEdit({ ops: [leave, op] }, [outer]).then((lists) => {
          const row = lists?.[0]?.find((r) => r.placement.id === op.newPlacementId)
          if (row !== undefined) unwraps.current.set(op.placementId, { op, row, parentKey: outer ?? 'null' })
        })
      },
      () => {},
    )
  }, [])

  /**
   * The caret's row's Tab into the row above, and its Shift+Tab out of its
   * parent, where the list it goes into is one a view orders: the move it
   * would make, and that list as the main process would list it then.
   */
  const readViewAhead = useCallback((parentKey: string, list: readonly BlockWithPlacement[], at: number) => {
    const row = list[at]
    if (row === undefined) return
    const moves: Array<{ op: MoveOp; into: string | null }> = []
    // Tab: under the row shown above, in the list's view when it has one.
    const entry = viewEntries(list).find((e) => e.kind === 'row' && e.item.placement.id === row.placement.id)
    const above = entry?.kind === 'row' && entry.prev !== undefined ? (entry.prev ?? undefined) : list[at - 1]
    // None read, and none counted where a view hides done tasks, which the
    // count leaves out: it holds none.
    const aboveRows = above === undefined ? undefined : heldList(above.block.id) ?? (above.facts?.children === 0 && !hidesDone(above) ? [] : undefined)
    if (above !== undefined && aboveRows !== undefined && !isNoView(above.block.view) && (above.block.kind ?? null) === null && above.isClone !== true) {
      // Last in your order: the list keeps it under its view. Its key keeps
      // clear of the done tasks the view hides, as Tab's rule does.
      const op = indentOp(row, above, byPosition(aboveRows), hiddenIn)
      if (op !== null) moves.push({ op, into: above.block.id })
    }
    // Shift+Tab: the parent's row is in a list a view orders when it shows
    // with a place in that view, a list held whole (EA10).
    for (const [key, held] of shownRows.current) {
      if (!mountedLists.current.has(key) || !isWhole(held)) continue
      const rows = held.rows
      const parent = rows.find((r) => r.block.id === parentKey && r.view !== undefined)
      if (parent === undefined) continue
      // Right after its parent, clear of the done tasks the view hides.
      const op = outdentOp(row, parent, byPosition(rows), hiddenIn)
      if (op !== null) moves.push({ op, into: parent.placement.parentId })
      break
    }
    const known = viewMoves.current.get(row.placement.id) ?? []
    for (const { op, into } of moves) {
      if (known.some((m) => m.op.to.parentId === into)) continue
      localDataService.previewOutlineEdit({ ops: [op] }, [into]).then(
        (lists) => {
          const rows = lists?.[0]
          if (rows === undefined) return
          viewMoves.current.set(row.placement.id, [...(viewMoves.current.get(row.placement.id) ?? []).filter((m) => m.op.to.parentId !== into), { op, rows }])
        },
        () => {},
      )
    }
  }, [heldList, hiddenIn])

  const viewAhead = useCallback(
    (placementId: string, toParentId: string | null) => viewMoves.current.get(placementId)?.find((m) => m.op.to.parentId === toParentId),
    [],
  )

  const rowWhere = useCallback((placementId: string) => {
    for (const key of mountedLists.current.keys()) {
      const around = runAround(key, placementId)
      if (around !== undefined) return { row: present(around.list[around.at]), list: around.list }
    }
    return undefined
  }, [runAround])

  const unwrapAhead = useCallback((wrapperPlacementId: string) => {
    const ahead = unwraps.current.get(wrapperPlacementId)
    return ahead === undefined ? undefined : { op: ahead.op, row: ahead.row }
  }, [])
  const wrapperStays = useCallback((wrapperPlacementId: string) => stays.current.has(wrapperPlacementId), [])

  const landEdit = useCallback((
    ops: readonly OutlineOp[],
    extra: ReadonlyMap<string, readonly BlockWithPlacement[]> = new Map(),
    options: EditLanding = {},
  ): number | null => {
    // A version of History in view reads from the version: nothing is edited there.
    if (historyScope() !== null) return null
    const held = new Map<string, readonly BlockWithPlacement[]>()
    // The long lists the window holds in part (EA10): an edit lands in them
    // only where their windows place it (`fitEdit`).
    const partial = new Map<string, HeldList>()
    for (const [key, list] of shownRows.current) {
      if (!mountedLists.current.has(key)) continue
      held.set(key, list.rows)
      if (!isWhole(list)) partial.set(key, list)
    }
    for (const [key, rows] of extra) if (!held.has(key)) held.set(key, rows)
    for (const [key, ahead] of aheads.current) {
      if (ahead.version !== getVersion(CHILDREN_PREFIX + key)) continue
      if (!held.has(key)) held.set(key, ahead.rows)
      // A long list read ahead in part takes the edit where its windows
      // place it, as one shown in part does (EA10, §4).
      if (!isWhole(ahead.held) && !partial.has(key)) partial.set(key, ahead.held)
    }
    // A row under its own subtree is the main process's to refuse.
    if (movesInsideItself(held, ops)) return null
    // The rows it makes, and each row it moves as it finds it: what a read
    // from before it is brought up to it with. A row it moves that no list
    // holds (under a row closed since) is the main process's to move.
    const rows = new Map([...rowsMovedBy(held, ops), ...(options.made ?? [])])
    if (ops.some((op) => op.kind === 'move' && !rows.has(op.placementId))) return null
    // A done task put where a view may keep it out of sight is the main
    // process's to place.
    if (movesDoneOutOfSight(held, ops, rows)) return null
    const changed = applyOutlineOps(held, ops, rows)
    for (const [key, list] of options.overrides ?? []) changed.set(key, [...list])
    if (changed.size === 0) return null
    // A task ticked done leaves a list whose view hides it: its position is
    // one the list hides now.
    for (const op of ops) {
      if (op.kind !== 'task' || op.after !== 'done') continue
      for (const [key, list] of changed) {
        const gone = held.get(key)?.find((r) => r.block.id === op.blockId)
        if (gone === undefined || list.some((r) => r.placement.id === gone.placement.id)) continue
        const now = hiddenRows.current.get(key) ?? new Set<string>()
        now.add(gone.placement.position)
        hiddenRows.current.set(key, now)
      }
    }
    const live = options.live
    if (live !== undefined) {
      for (const [key, rows] of changed) {
        if (!rows.some((row) => row.block.id === live.blockId && row.block.content !== live.content)) continue
        changed.set(key, rows.map((row) => (row.block.id === live.blockId ? { ...row, block: { ...row.block, content: live.content } } : row)))
      }
    }
    // A moved row mounts again under its new parent, and its open lists with
    // it: they mount full, as they were.
    const under = new Set<string>()
    const walk = (key: string) => {
      const rows = held.get(key)
      if (rows === undefined || under.has(key)) return
      under.add(key)
      for (const row of rows) walk(row.block.id)
    }
    for (const op of ops) if (op.kind === 'move') walk(op.blockId)
    for (const key of [...under, ...(options.keep ?? [])]) {
      const rows = held.get(key)
      if (!changed.has(key) && rows !== undefined) changed.set(key, [...rows])
    }
    // Each list as the window holds it after the edit. A long list held in
    // part takes the edit only where its windows place it; anywhere else the
    // edit is the main process's to make.
    const landed = new Map<string, HeldList>()
    for (const [key, rows] of changed) {
      const was = partial.get(key)
      if (was === undefined) {
        landed.set(key, heldWhole(rows))
        continue
      }
      const fit = fitEdit(was, rows)
      if (fit === null) return null
      landed.set(key, fit)
    }
    const seq = ++editSeq.current
    const keys = [...changed.keys()]
    edits.current.push({ seq, ops, keys, rows, overrides: options.overrides ?? new Map(), settled: false })
    // A list read ahead that the edit opens is stashed with it, and mounts.
    for (const key of keys) aheads.current.delete(key)
    // A move read ahead goes with a list it goes into that the edit changes,
    // or a row the edit names.
    const named = new Set<string>()
    for (const op of ops) {
      if ('placementId' in op) named.add(op.placementId)
      if ('blockId' in op) named.add(op.blockId)
      if (op.kind === 'reify' || op.kind === 'unwrap') named.add(op.canonicalId).add(op.wrapperId)
    }
    for (const [placementId, moves] of viewMoves.current) {
      if (named.has(placementId) || moves.some(({ op }) => changed.has(listKey(op.to.parentId)) || named.has(op.blockId))) viewMoves.current.delete(placementId)
    }
    landLists(
      keys,
      keys.map((key) => present(landed.get(key))),
      [...keys.map((key) => CHILDREN_PREFIX + key), ROW_TRAVEL_TOPIC],
      undefined,
      // A wrapper turned back into a clone of its node is one row to you:
      // its slot's new placement neither leaves nor arrives.
      {
        global: false,
        travel: true,
        still: options.still ?? [],
        swapped: [...(options.swapped ?? []), ...ops.flatMap((op): SwappedPlacement[] => (op.kind === 'unwrap' ? [[op.placementId, op.newPlacementId]] : []))],
      },
      null,
    )
    return seq
  }, [landLists, getVersion])

  const settleEdit = useCallback((seq: number, ok: boolean) => {
    const made = edits.current.find((e) => e.seq === seq)
    if (made === undefined) return
    made.settled = true
    if (!ok) {
      // Refused: no read is brought up to it, and its lists read again put
      // its rows back where the main process keeps them.
      edits.current = edits.current.filter((e) => e !== made)
      bump(made.keys.map((key) => CHILDREN_PREFIX + key))
    }
    sweepEdits()
  }, [bump, sweepEdits])

  const readList = useCallback(
    (parentId: string | null, options?: ListOptions) => {
      const key = parentId ?? 'null'
      const read = present(readsOfList(key, undefined, options ?? {})[0])
      return guardedRead([key], () => ownRef.current([read]).then((windows) => [heldOf(present(windows[0]))])).then((lists) => lists[0] ?? NO_HELD)
    },
    [guardedRead],
  )

  const shownList = useCallback(
    (parentKey: string) => (mountedLists.current.has(parentKey) ? shownRows.current.get(parentKey)?.rows : undefined),
    [],
  )

  const readAround = useCallback(async (parentKey: string, blockId: string): Promise<RowAround> => {
    const held = shownRows.current.get(parentKey)
    if (held === undefined || !mountedLists.current.has(parentKey)) return 'absent'
    if (held.rows.some((row) => row.block.id === blockId)) return 'held'
    const version = getVersion(CHILDREN_PREFIX + parentKey)
    const landing = stashes.current.get(parentKey) // a row an edit made at the key, landed and not shown yet: the list's next commit shows it, so the focus that follows reads nothing around it (backlog #86)
    if (landing?.kind === 'bump' && landing.version === version && landing.held.rows.some((row) => row.block.id === blockId)) return 'held'
    const opts = optsOf(parentKey)
    const [window] = await fetchRef.current([
      { parentId: parentOfKey(parentKey), at: { around: blockId, index: 0, block: true }, count: READ_AROUND, ...(opts.orphansOnly === true ? { orphansOnly: true } : {}), ...(opts.within !== undefined ? { within: opts.within } : {}) },
    ])
    if (!window?.rows.some((row) => row.block.id === blockId)) return 'absent'
    // The list changed meanwhile, or since the window read it (a row an Enter made, before its change set lands):
    // landed now, the window would stand for the whole list and the view's rows would go. Its own landing reads it where it stands.
    const now = shownRows.current.get(parentKey)
    if (now !== held || getVersion(CHILDREN_PREFIX + parentKey) !== version || window.length !== held.length) return 'moving'
    landLists([parentKey], [withWindows(held, [window])], [CHILDREN_PREFIX + parentKey], undefined, { global: false, travel: false, still: [], swapped: [] }, historyScope())
    return 'landed'
  }, [getVersion, landLists, optsOf])

  // The reads a long list's view asks for, one in flight a list (EA10),
  // and the promise each ask waits on: settled once the list holds what the
  // last ask wanted.
  const extending = useRef(new Map<string, { lo: number; hi: number; keep: ReadonlyArray<readonly [number, number]> }>())
  const extended = useRef(new Map<string, Promise<void>>())
  const extendList = useCallback((parentKey: string, lo: number, hi: number, keep: ReadonlyArray<readonly [number, number]>): Promise<void> => {
    const pending = extending.current
    const busy = pending.has(parentKey)
    pending.set(parentKey, { lo, hi, keep })
    if (busy) return extended.current.get(parentKey) ?? Promise.resolve()
    const run = async () => {
      for (;;) {
        const want = pending.get(parentKey)
        const held = shownRows.current.get(parentKey)
        if (want === undefined || held === undefined || !mountedLists.current.has(parentKey)) break
        const version = getVersion(CHILDREN_PREFIX + parentKey)
        const reads: WindowRead[] = readsFor(held, want.lo, want.hi)
        let next = held
        if (reads.length > 0) {
          const opts = optsOf(parentKey)
          const windows = await fetchRef.current(
            reads.map((r) => ({ parentId: parentOfKey(parentKey), at: r.at, count: r.count, ...(opts.orphansOnly === true ? { orphansOnly: true } : {}), ...(opts.within !== undefined ? { within: opts.within } : {}) })),
          )
          // The list moved while it read, or an edit made at the key
          // touched it: the landing that follows reads it where it stands.
          const edited = edits.current.some((e) => !e.settled && e.keys.includes(parentKey))
          if (getVersion(CHILDREN_PREFIX + parentKey) !== version || edited || shownRows.current.get(parentKey) !== held) {
            if (pending.get(parentKey) === want) pending.delete(parentKey)
            continue
          }
          next = withWindows(held, windows)
        }
        next = keepWithin(next, want.keep)
        if (pending.get(parentKey) === want) pending.delete(parentKey)
        if (next !== held) {
          // Rows read for the view snap into place (motion rule 2).
          landLists([parentKey], [next], [CHILDREN_PREFIX + parentKey], undefined, { global: false, travel: false, still: [], swapped: [] }, historyScope())
        }
      }
    }
    const done = run().catch((err: unknown) => { console.error('a long list’s window failed', err) }).finally(() => {
      pending.delete(parentKey)
      extended.current.delete(parentKey)
    })
    extended.current.set(parentKey, done)
    return done
  }, [getVersion, landLists, optsOf])

  const editRows = useCallback((seq: number) => edits.current.find((e) => e.seq === seq)?.rows, [])

  // Expose the landing to the service-layer bridge so non-React code can
  // land edits and change sets too. Runs once per Provider mount.
  useEffect(() => {
    setBumpBridge({ bump, hear, notify, landEdit, settleEdit, editRows, shownList })
    return () => {
      setBumpBridge(null)
      clearPauses()
    }
  }, [bump, hear, notify, landEdit, settleEdit, editRows, shownList, clearPauses])

  return (
    <DataVersionContext.Provider value={{
      subscribe,
      getVersion,
      bump,
      refreshEverything,
      hear,
      primeChildren,
      readChildren,
      keptChildren,
      registerChildrenList,
      showChildren,
      extendList,
      readAround,
      showBlocks,
      isArriving,
      isLeaving,
      isRefreshing,
      landEdit,
      settleEdit,
      readList,
      shownList,
      heldList,
      hiddenIn,
      readAheadAround,
      unwrapAhead,
      wrapperStays,
      viewAhead,
      rowWhere,
    }}>
      {children}
    </DataVersionContext.Provider>
  )
}

/** Subscribe to a specific topic and re-render when it (or global) changes. */
export function useTopicVersion(topic: string): number {
  const { subscribe, getVersion } = useContext(DataVersionContext)
  return useSyncExternalStore(
    (cb) => subscribe(topic, cb),
    () => getVersion(topic),
  )
}

/**
 * Several topics as one version, which moves when any of them does: a read
 * that shows what more than one kind of change lands. No topics subscribe
 * to nothing, a row with nothing to follow included.
 */
export function useTopicVersions(topics: readonly string[]): number {
  const { subscribe, getVersion } = useContext(DataVersionContext)
  const key = topics.join('\u0000')
  const sub = useCallback(
    (cb: () => void) => {
      if (key === '') return () => {}
      const offs = key.split('\u0000').map((t) => subscribe(t, cb))
      return () => { offs.forEach((off) => { off() }) }
    },
    [key, subscribe],
  )
  // The global topic counts once per topic in `getVersion`; the sum still
  // moves whenever any of them does.
  return useSyncExternalStore(sub, () => (key === '' ? 0 : key.split('\u0000').reduce((sum, t) => sum + getVersion(t), 0)))
}

/**
 * Say which blocks a list of entries on screen shows, which lists it read,
 * and which nodes its entries link to (`linkTargetsOf`), under `topic`: a
 * landing that names one notifies it (EA6). Read again whenever what it
 * shows changes.
 */
export function useShowBlocks(topic: string | null, blocks: readonly string[], lists: readonly string[] = [], links: readonly string[] = []): void {
  const { showBlocks } = useContext(DataVersionContext)
  const key = `${blocks.join(',')}|${lists.join(',')}|${links.join(',')}`
  useEffect(() => {
    if (topic === null) return
    const [b, l, k] = key.split('|') as [string, string, string]
    const ids = (s: string) => (s === '' ? [] : s.split(','))
    return showBlocks(topic, ids(b), ids(l), ids(k))
  }, [topic, key, showBlocks])
}

/** The nodes `rows` link to, by the facts their reads brought (`RowFacts.links`), each once and in order. */
export function linkTargetsOf(rows: Iterable<{ facts?: { links: Readonly<Record<string, unknown>> } }>): string[] {
  const out = new Set<string>()
  for (const row of rows) for (const id of Object.keys(row.facts?.links ?? {})) out.add(id)
  return [...out].sort()
}

export function useDataVersion() {
  const ctx = useContext(DataVersionContext)
  // Moves only on a refresh of everything: History, a reload.
  const version = useTopicVersion(GLOBAL_TOPIC)
  return {
    version,
    bump: ctx.bump,
    refreshEverything: ctx.refreshEverything,
    primeChildren: ctx.primeChildren,
    shownList: ctx.shownList,
    heldList: ctx.heldList,
    hiddenIn: ctx.hiddenIn,
    unwrapAhead: ctx.unwrapAhead,
    wrapperStays: ctx.wrapperStays,
    viewAhead: ctx.viewAhead,
    rowWhere: ctx.rowWhere,
  }
}

/**
 * A topic's version, read when it's needed and not subscribed to: a read
 * ahead notes the version its data is for, and drops the data if the topic
 * moved while it read.
 */
export function useVersionReader(): (topic: string) => number {
  return useContext(DataVersionContext).getVersion
}

/** A children list's topic, as `useChildren` subscribes to it. */
export function childrenTopic(parentId: string | null): string {
  return CHILDREN_PREFIX + (parentId ?? 'null')
}

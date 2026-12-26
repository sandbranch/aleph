import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import { LIST_FIRST_WINDOW, type BlockWithPlacement } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { DataVersionContext, useTopicVersion } from '../contexts/DataVersion.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { keepUnchangedRows } from '../lib/keep-rows.js'
import { NO_HELD, readsOf, rowAt, type HeldList } from '../lib/held-list.js'
import { useShownCheck } from '../lib/shown-check.js'
import { historyScope } from '../lib/history-scope.js'
import { sharedRead, type SharedReads } from '../lib/shared-read.js'

interface CachedChildren {
  parentId: string | null
  /** How it was read: `ChildrenOptions` as one string. */
  how: string
  held: HeldList
}

/**
 * How a list is read: the Library's orphans alone (its filter,
 * `LibraryFilter`), or every row, for a reader that draws from the whole
 * list (the field definitions' pickers).
 */
export interface ChildrenOptions {
  orphansOnly?: boolean
  whole?: boolean
  /** The filtered list the rows show under: its filter's rows alone (docs/plans/view-filter.md). */
  within?: string
}

/**
 * A parent's rows, read and kept current. `enabled: false` reads nothing and
 * registers nothing: a closed row its list brought draws its bullet from its
 * facts (EA6), and reads its rows when it opens.
 *
 * A long list comes as its first window (EA10,
 * docs/plans/ea10-long-lists-by-window.md, §3): `items` are the rows read,
 * `held` says where they sit in the list and how long it is, and `want`
 * asks for the rows `lo` to `hi`, letting go of those outside `keep`. A list
 * that fits its first read comes whole, as every list did.
 */
export function useChildren(parentId: string | null, enabled = true, options: ChildrenOptions = {}) {
  const key = parentId ?? 'null'
  const orphansOnly = options.orphansOnly === true
  const whole = options.whole === true
  const within = options.within
  const how = `${orphansOnly ? 'orphans' : ''}${whole ? 'whole' : ''}${within !== undefined ? `within:${within}` : ''}`
  const readOptions = useMemo(
    () =>
      orphansOnly || whole || within !== undefined
        ? { ...(orphansOnly ? { orphansOnly } : {}), ...(whole ? { whole } : {}), ...(within !== undefined ? { within } : {}) }
        : undefined,
    [orphansOnly, whole, within],
  )
  const version = useTopicVersion(enabled ? `children:${key}` : IDLE_TOPIC)
  const { readChildren, keptChildren, registerChildrenList, showChildren, isRefreshing, readList, extendList, readAround } = useContext(DataVersionContext)
  // Items are tagged with the parentId they belong to so a render where
  // `parentId` has just changed doesn't leak the previous parent's
  // children for one frame. That stale frame caused the hoist morph to
  // briefly mount the same block both as a row (in the old view's
  // children) and as a title — two motion participants with the same
  // `hoist:<id>` layoutId, which motion resolved by teleporting the
  // morph and overlapping rows visibly.
  //
  // Kept in a ref, written in the commit that shows a landing's rows, whose
  // stash goes a task later. A state set by an effect would wait its turn
  // behind a more urgent render: a key pressed right then drew the list from
  // before the landing, the row an Enter had just made went, and the caret
  // with it (backlog #2021).
  const kept = useRef<CachedChildren>({ parentId: null, how: '', held: NO_HELD })
  const [, readLanded] = useReducer((n: number) => n + 1, 0)

  // On screen, so a landing that names it, or one of its rows, reads it.
  useEffect(
    () => (enabled ? registerChildrenList(key, readOptions) : undefined),
    [key, registerChildrenList, enabled, readOptions],
  )

  // A bump fetches the lists it touches before notifying them, and a hoist
  // primes the list it opens (`DataVersion`). Read here, in the render the
  // notification causes, every list a structural edit touched shows its rows
  // in the same React commit; the effect below keeps them.
  const stashed = enabled ? readChildren(key, version) : undefined
  useLayoutEffect(() => {
    if (stashed !== undefined) kept.current = { parentId, how, held: stashed }
  }, [stashed, parentId, how])

  useEffect(() => {
    if (!enabled) return
    if (stashed !== undefined) {
      keptChildren(key)
      return
    }
    // A bump is fetching this list with the others it touched; its
    // notification runs this effect again, with the rows.
    if (isRefreshing(key)) return
    // A fetch overtaken by a newer version, or by a stash, is dropped: it may
    // have been read before the write that bumped this list. An edit made at
    // the key while it read is applied to it (P4, `readList`). A second list
    // of the same parent, mounted while it reads, joins its read.
    let current = true
    const naming = `${key}\n${how}\n${version}\n${historyScope() ?? ''}`
    void sharedRead(readsInFlight(readList), naming, () => readList(parentId, readOptions)).then((held) => {
      if (!current) return
      kept.current = { parentId, how, held }
      readLanded()
    })
    return () => { current = false }
    // `stashed` is read for `version`, so the two change together.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stashed is read for version, so the two change together
  }, [key, parentId, version, keptChildren, isRefreshing, enabled, readList, readOptions, how])

  const isCurrent = enabled && (stashed !== undefined || (kept.current.parentId === parentId && kept.current.how === how))
  const fetched = stashed ?? (isCurrent ? kept.current.held : NO_HELD)
  // A row as it was keeps the object it had, so the memoized rows that
  // didn't change render nothing again (`lib/keep-rows.ts`).
  const last = useRef<BlockWithPlacement[]>(NONE)
  const items = useMemo(() => keepUnchangedRows(last.current, [...fetched.rows]), [fetched])
  last.current = items
  const held = useMemo<HeldList>(() => (items === fetched.rows ? fetched : { ...fetched, rows: items }), [fetched, items])
  // A row opening around this list grows once its rows are here.
  useHoldReveal(enabled && !isCurrent)
  // What the list shows, for the next edit to tell the rows it brings and
  // takes away (`lib/row-presence.ts`), and for a change set naming one of
  // its rows' blocks to read it again. A list still loading shows nothing
  // yet, and says nothing.
  useLayoutEffect(() => {
    if (isCurrent) showChildren(key, held)
  }, [key, held, isCurrent, showChildren])
  useShownCheck(isCurrent ? `the rows under ${key}` : null, () => readAgain(parentId, held, orphansOnly, whole, within), items)
  const want = useCallback(
    (lo: number, hi: number, keep: ReadonlyArray<readonly [number, number]>) => extendList(key, lo, hi, keep),
    [key, extendList],
  )
  // A row of it no window holds, wanted on screen: the rows around it read.
  const readRowAround = useCallback((blockId: string) => readAround(key, blockId), [key, readAround])
  return { items, loading: enabled && !isCurrent, held, want, readAround: readRowAround }
}

/**
 * The position of a list's last row, where a row made at its end goes: the
 * row held there, or for a long list held in part, read from its end (EA10).
 */
export async function listEnd(parentId: string | null, held: HeldList): Promise<string | null> {
  const last = rowAt(held, held.length - 1)
  if (last !== undefined || held.length === 0) return last?.placement.position ?? null
  const [tail] = await localDataService.readChildrenWindows([{ parentId, at: { index: held.length - 1 }, count: 1 }])
  return tail?.rows[tail.rows.length - 1]?.placement.position ?? null
}

/** The rows `held` shows, read fresh where its windows stand: what the window's check compares. */
async function readAgain(parentId: string | null, held: HeldList, orphansOnly: boolean, whole: boolean, within: string | undefined): Promise<BlockWithPlacement[]> {
  const reads = whole ? [{ at: { index: 0 }, count: Number.MAX_SAFE_INTEGER }] : readsOf(held, LIST_FIRST_WINDOW)
  const windows = await localDataService.readChildrenWindows(
    reads.map((r) => ({ parentId, at: r.at, count: r.count, ...(orphansOnly ? { orphansOnly } : {}), ...(within !== undefined ? { within } : {}) })),
  )
  return windows.flatMap((w) => w.rows)
}

const NONE: BlockWithPlacement[] = []

/**
 * Each store's own list reads still waiting for their answers, by the store's
 * `readList`: a list on screen twice at once, under a pin in the sidebar that
 * is also a row of the page, is read once (backlog #1637).
 */
const ownReads = new WeakMap<object, SharedReads<HeldList>>()

function readsInFlight(store: object): SharedReads<HeldList> {
  let reads = ownReads.get(store)
  if (reads === undefined) {
    reads = new Map()
    ownReads.set(store, reads)
  }
  return reads
}

/** Notified by nothing: a list reading nothing listens to nothing. */
const IDLE_TOPIC = 'children-idle'

/** A list read whole: the field definitions every picker draws from. */
export const WHOLE_LIST: ChildrenOptions = { whole: true }

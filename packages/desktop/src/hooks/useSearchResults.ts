import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import type { BlockWithPlacement, SearchQuery } from '@aleph/shared'
import { keptByRetest, now as clockNow } from '@aleph/shared'
import { localDataService } from '../services/local-data-service.js'
import { linkTargetsOf, useShowBlocks, useTopicVersion } from '../contexts/DataVersion.js'
import { useTravelLanding } from '../contexts/RowTravel.js'
import { GRAPH_SETTLED_TOPIC } from '../services/data-version-bridge.js'
import { historyScope } from '../lib/history-scope.js'
import { samePlaces } from '../lib/keep-rows.js'
import { useShownCheck } from '../lib/shown-check.js'

/**
 * A node's query read once for what the writes left it: a node on screen
 * twice (a sidebar pin that is also a row on Home) shares one read, where
 * each read its own (TASKS.md, Search, your answer of 2026-10-13). A read is
 * shared while it is in flight and for a moment after, at the same naming
 * of the node, query and version in view, so a query that reads the clock
 * never answers from long ago.
 */
const SHARE_MS = 2000
const runs = new Map<string, { at: string; started: number; run: Promise<BlockWithPlacement[]>; rows?: BlockWithPlacement[] }>()

/** A list's key: the node and its query. */
function listKeyOf(blockId: string, query: SearchQuery): string {
  return `${blockId}\n${JSON.stringify(query)}`
}

/** The naming of a node a run answers for: its search topic's version and the version of its history in view. */
export function searchRunAt(searchVersion: number, scope: string | null): string {
  return `${searchVersion}:${scope ?? ''}`
}

function sharedRun(blockId: string, query: SearchQuery, listKey: string, at: string): Promise<BlockWithPlacement[]> {
  const now = clockNow()
  const last = runs.get(listKey)
  if (last?.at === at && now - last.started < SHARE_MS) return last.run
  const run = localDataService.executeSearchQuery(blockId, query)
  const entry: { at: string; started: number; run: Promise<BlockWithPlacement[]>; rows?: BlockWithPlacement[] } = { at, started: now, run }
  runs.set(listKey, entry)
  run.then((rows) => { entry.rows = rows }, () => { if (runs.get(listKey)?.run === run) runs.delete(listKey) })
  return run
}

/**
 * A node's results read ahead of its page (`usePrefetchPage`), as a shared
 * run: answered by the time the page opens, it shows them in the render that
 * shows its title, with no frame of the rows it had before; answered later,
 * the page's own run takes this one.
 */
export function readSearchAhead(blockId: string, query: SearchQuery, at: string): Promise<BlockWithPlacement[]> {
  return sharedRun(blockId, query, listKeyOf(blockId, query), at)
}

/** The rows a run already answered for this list at this naming, while it is shared. */
function answeredRun(listKey: string, at: string): BlockWithPlacement[] | undefined {
  const last = runs.get(listKey)
  if (last?.at !== at || clockNow() - last.started >= SHARE_MS) return undefined
  return last.rows
}

/** The version a node's results are read at: its search topic's, and for an unkept search the settle that follows a pause in writing too. */
function useRunVersion(blockId: string, unkept: boolean): number {
  const named = useTopicVersion(`search:${blockId}`)
  const settled = useTopicVersion(unkept ? GRAPH_SETTLED_TOPIC : `search:${blockId}`)
  return unkept ? named + settled : named
}

/** `name`, the window's check of a kept search, and null for an unkept one. */
const unlessUnkept = (unkept: boolean | undefined, name: string | null): string | null => (unkept === true ? null : name)

interface SearchResultsOptions {
  /**
   * The search node on screen. While the last click or focus landed inside
   * it, a result that stops matching stays where it was, and it leaves at
   * the next click or focus outside.
   */
  holdWithin?: RefObject<HTMLElement | null>
  /**
   * A search row a day draws from no block (docs/plans/calendar-tags.md,
   * part 4): the main process keeps no results for it and names it in no
   * change set, so it runs again once writing pauses, and the window's
   * check leaves it alone.
   */
  unkept?: boolean
}

/**
 * A search node's results, live (docs/plans/live-search-results.md). The
 * main process keeps them as the writes come (EA8,
 * docs/plans/ea8-search-kept-current.md), and names the node in the change
 * set that changed them, or changed a block they hold: the node reads them
 * again then (`search:<id>`), and when its query changes. A query by
 * meaning is named too by a semantic pass that changed its clause's pool
 * (EA9, docs/plans/ea9-semantic-index-by-change.md, §4).
 *
 * A row held by `holdWithin` never goes from under the hand working on it,
 * and a tick by mistake is undone where it happened. A changed query drops
 * those rows at once, and so does a trashed node.
 */
export function useSearchResults(
  blockId: string,
  query: SearchQuery | null,
  { holdWithin, unkept }: SearchResultsOptions = {},
) {
  const searchVersion = useRunVersion(blockId, unkept === true)
  // The rows shown, and the list they are for.
  const [list, setList] = useState<{ key: string; items: BlockWithPlacement[] }>({ key: '', items: [] })
  const [loading, setLoading] = useState(query !== null)
  const [releases, setReleases] = useState(0)
  // A refresh that moves rows lands with their travel topic, so they slide.
  const land = useTravelLanding()
  // What the list shows, and for which node and query: rows are held only
  // across writes, so a new query starts from a clean list.
  const shown = useRef({ key: '', items: [] as BlockWithPlacement[], json: '[]' })
  const held = useRef(new Set<string>())

  // Stable cache key so the effect doesn't fire when an equal query is
  // re-built each render.
  const queryKey = query ? JSON.stringify(query) : '__empty__'
  const listKey = query ? listKeyOf(blockId, query) : `${blockId}\n${queryKey}`
  const holds = holdWithin !== undefined && query !== null

  // Where the user works: inside the search node or elsewhere.
  const release = useCallback(() => {
    if (held.current.size > 0) setReleases((n) => n + 1)
  }, [])
  const inside = useWorkingInside(holds ? holdWithin : undefined, release)

  useEffect(() => {
    let cancelled = false as boolean
    const show = (next: BlockWithPlacement[], nextHeld: Set<string>, refreshed = false) => {
      held.current = nextHeld
      // A refresh that finds the same rows leaves the list as it is; one
      // that moves them, on the list already shown, lets them travel. A row
      // changed in place (its text, its facts) lands still, as References'
      // entries do: the travel topic draws every row on screen again, which
      // a word typed in a row the node lists did at each save.
      const json = JSON.stringify(next)
      if (shown.current.json !== json || shown.current.key !== listKey) {
        if (refreshed && shown.current.key === listKey && !samePlaces(shown.current.items, next)) land(() => { setList({ key: listKey, items: next }) })
        else setList({ key: listKey, items: next })
      }
      shown.current = { key: listKey, items: next, json }
      setLoading(false)
    }
    if (!query || !blockId) {
      show([], new Set())
      return
    }
    if (shown.current.key !== listKey) setLoading(true)
    const previous = shown.current.key === listKey ? shown.current.items : []
    const holding = holds && inside.current
    // Every naming of the node moves this.
    const at = searchRunAt(searchVersion, historyScope())
    void (async () => {
      try {
        const fresh = await sharedRun(blockId, query, listKey, at)
        const next = holding ? await keepLeavers(previous, fresh) : { items: fresh, held: new Set<string>() }
        if (cancelled) return
        // The user may have moved on while the query ran.
        if (holding && !inside.current) show(fresh, new Set(), true)
        else show(next.items, next.held, true)
      } catch (err) {
        if (cancelled) return
        // Surface the error to the console; the panel already renders the
        // current `items` and the user can edit the query to recover.
        console.error('[search] execute failed', err)
        show([], new Set())
      }
    })()
    return () => {
      cancelled = true
    }
  }, [blockId, queryKey, searchVersion, releases, land])

  // Asked for another list (a page that opened another node), the rows a
  // read ahead or a shared run already has, in this render; without them the
  // last list stays until the run answers.
  const answered = list.key !== listKey && query !== null && blockId !== ''
    ? answeredRun(listKey, searchRunAt(searchVersion, historyScope()))
    : undefined
  const items = answered ?? list.items

  // Its rows carry what they draw (EA6's facts), the tags of the nodes they
  // link to among them: a change set naming one of their blocks, or retagging
  // a node one links to, reads the list again, as it does References.
  useShowBlocks(query === null ? null : `search:${blockId}`, [...new Set(items.map((r) => r.block.id))].sort(), [], linkTargetsOf(items))

  // The window's check reads the results again once a landing settles
  // (EA6): a change set that should have named the node shows here. Not
  // while rows are held under the hand, nor for a query the main process
  // names once writing pauses, one that reads the clock.
  useShownCheck(
    unlessUnkept(unkept, query !== null && !loading && held.current.size === 0 && query.filter !== null && query.filter !== undefined && keptByRetest(query.filter)
      ? `the results of the search node ${blockId}`
      : null),
    () => localDataService.executeSearchQuery(blockId, query ?? { filter: null }),
    items,
  )

  // Whether this list is still to be answered: true from the render that asks
  // for it, where `loading` follows in the effect.
  const pending = query !== null && list.key !== listKey && answered === undefined
  return { items, loading: answered !== undefined ? false : loading, pending }
}

/**
 * Whether the user works inside `within` (a search node, a formula's list) or
 * elsewhere, by where the last press or focus landed; `left` is told as they
 * move on. A menu, a picker or a dialog renders in a portal outside the app's
 * root and counts as neither, so a row's right-click menu keeps it inside.
 * With no `within`, nothing is heard.
 */
export function useWorkingInside(within: RefObject<HTMLElement | null> | undefined, left: () => void): MutableRefObject<boolean> {
  const inside = useRef(false)
  useEffect(() => {
    if (within === undefined) return
    const root = document.getElementById('root')
    inside.current = within.current?.contains(document.activeElement) ?? false
    const onActivity = (e: Event) => {
      if (!(e.target instanceof Node)) return
      if (root !== null && !root.contains(e.target)) return
      const now = within.current?.contains(e.target) ?? false
      if (inside.current && !now) left()
      inside.current = now
    }
    document.addEventListener('pointerdown', onActivity, true)
    document.addEventListener('focusin', onActivity, true)
    return () => {
      document.removeEventListener('pointerdown', onActivity, true)
      document.removeEventListener('focusin', onActivity, true)
    }
  }, [within, left])
  return inside
}

/**
 * `fresh`, with each row of `previous` that dropped out of it put back where
 * it was. Each is fetched again so it shows its new state (a tick struck
 * through); a node that is gone or in the trash stays out.
 */
export async function keepLeavers(
  previous: BlockWithPlacement[],
  fresh: BlockWithPlacement[],
): Promise<{ items: BlockWithPlacement[]; held: Set<string> }> {
  const freshIds = new Set(fresh.map((r) => r.block.id))
  const leavers = previous.filter((r) => !freshIds.has(r.block.id))
  if (leavers.length === 0) return { items: fresh, held: new Set() }
  const rows = await Promise.all(leavers.map((r) => localDataService.getBlockRow(r.block.id)))
  const kept = new Map<string, BlockWithPlacement>()
  leavers.forEach((r, i) => {
    const row = rows[i]
    if (row) kept.set(r.block.id, row)
  })
  // Walk the old order: a kept row goes right after the last row seen.
  const items = [...fresh]
  let after = -1
  for (const r of previous) {
    const row = kept.get(r.block.id)
    if (row) {
      items.splice(++after, 0, row)
      continue
    }
    const at = items.findIndex((i) => i.block.id === r.block.id)
    if (at !== -1) after = at
  }
  return { items, held: new Set(kept.keys()) }
}

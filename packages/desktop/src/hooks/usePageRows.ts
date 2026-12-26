import { useMemo, useRef } from 'react'
import { FIELDS_KIND, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, type SearchQuery } from '@aleph/shared'
import { useOutlinerContext } from '../contexts/OutlinerContext.js'
import { useOwnRows } from './useOwnRows.js'
import { isWhole } from '../lib/held-list.js'
import { usePageDrawnRows } from './useDrawnTemplate.js'
import { useHoldReveal } from '../contexts/RevealGate.js'
import { useBlock, usePageBlock } from './useBlock.js'
import { RESULTS_WAIT_MS } from './usePrefetchPage.js'
import { useChildren } from './useChildren.js'
import { useSearchQuery } from './useSearchQuery.js'
import { useSearchResults } from './useSearchResults.js'
import { useNewResultsLook } from './useNewResultsLook.js'
import { useInheritedTagFields } from './useTagExtends.js'

interface PageRowsArgs {
  hoistedBlockId: string
  hoistStack: string[]
  /** The page is Calendar's, a year's or a month's: its rows are the calendar's own. */
  listsCalendar: boolean
  /** The Library lists only its orphans (`useOrphansOnly`). */
  orphansOnly: boolean
}

/**
 * Which rows a page lists (docs/plans/split-outliner.md, seam 8): its stored
 * rows, read by window when the list is long (EA10), a search node's results,
 * a tag's slots, less a definition's own rows, drawn under its title; and what
 * its rows take from the page (the tag they're under, the fields it inherits).
 */
export function usePageRows({ hoistedBlockId, hoistStack, listsCalendar, orphansOnly }: PageRowsArgs) {
  const { block: hoistedBlock } = usePageBlock(hoistedBlockId)
  const isSearchKind = hoistedBlock?.kind === 'search'
  // The Library root (O7) can list only its orphans: its read leaves the
  // rest out, as a long list reads by window (EA10).
  const isLibraryRoot = hoistedBlockId === LIBRARY_BLOCK_ID
  // A page whose view filters shows the rows its filter matches, each under
  // its parents (docs/plans/view-filter.md); a search node lists by its query.
  const filtered = !isSearchKind && hoistedBlock?.view?.where != null ? hoistedBlockId : null
  // The Library's Show and its filter read together: the orphans the filter matches.
  const {
    items: storedItems,
    loading: storedLoading,
    held,
    want,
    readAround,
  } = useChildren(hoistedBlockId, true, orphansOnly ? { orphansOnly, within: hoistedBlockId } : { within: hoistedBlockId })
  // For search-kind hoisted blocks, swap stored children for the dynamic
  // search results. The hooks always run (stable hook order); we just pick
  // which list to render. `useSearchQuery` is fed the empty string for
  // non-search nodes so it short-circuits.
  const { query: searchQuery, loading: queryLoading } = useSearchQuery(isSearchKind ? hoistedBlockId : '')
  const safeQuery: SearchQuery | null = isSearchKind ? searchQuery : null
  const ctx = useOutlinerContext()
  // A hoisted search node is the whole page: its results hold while the
  // user works anywhere on it.
  const { items: searchItems, loading: searchLoading, pending: searchPending } = useSearchResults(hoistedBlockId, safeQuery, { holdWithin: ctx.containerRef })
  // A switch of view waits for them too, as long as a page read ahead does.
  useHoldReveal(isSearchKind && (queryLoading || searchPending), RESULTS_WAIT_MS)
  useNewResultsLook(isSearchKind ? hoistedBlockId : null, searchItems, searchLoading)
  const onTagPage = hoistStack[hoistStack.length - 1] === TAGS_BLOCK_ID
  // A long list held in part (EA10): the page's rows go through the window
  // by the list's length, and the scroll reads the rows it reaches.
  const partial = !isSearchKind && !onTagPage && !isWhole(held)
  // Its own rows with those it draws from no block: a tag's Template, a day's Template rows (`usePageDrawnRows`).
  const drawnRows = usePageDrawnRows({ id: hoistedBlockId, hoistStack, isSearchKind, onTagPage, partial, loading: storedLoading }, storedItems)
  const pageItems = isSearchKind ? searchItems : drawnRows.items
  // A definition's page draws its own rows under its settings, under the
  // title (`TitleSettingsRows`), and hides its search while Values isn't
  // Nodes: the list leaves them out (`lib/definition-rows.ts`).
  // A tag's page draws its formula that builds its rows' text under Text the same way (backlog #31, `TitleTagSettingsRows`).
  const { rows: ownRows } = useOwnRows(isSearchKind ? null : hoistedBlockId, onTagPage ? hoistedBlockId : null, pageItems, true)
  const items = ownRows.listed
  // The rows the list leaves out, for a long list's window, which draws by index.
  const drawnElsewhere = useMemo(() => {
    if (items === pageItems) return null
    const listed = new Set(items)
    return new Set(pageItems.filter((row) => !listed.has(row)).map((row) => row.block.id))
  }, [items, pageItems])
  const loading = isSearchKind ? false : storedLoading
  const heldRef = useRef(held)
  heldRef.current = held

  // What a nested `OutlineItem` gets from its parent, the hoisted view has
  // to supply itself — otherwise a row behaves differently purely because
  // the user hoisted into its container. Two cases carry a tag: the hoisted
  // block IS a tag, or its parent is (hoisted into `Fields` / `Template`).
  const hoistParentId = hoistStack[hoistStack.length - 1] ?? null
  const { block: hoistParentBlock } = useBlock(hoistStack[hoistStack.length - 2] === TAGS_BLOCK_ID ? (hoistParentId ?? '') : '')
  const tagContext = hoistParentId === TAGS_BLOCK_ID ? (hoistedBlock?.content ?? null) : (hoistParentBlock?.content ?? null)
  const inheritedFields = useInheritedTagFields(hoistedBlock?.kind === FIELDS_KIND ? tagContext : null)

  // Calendar children (years/months/days) are not user-creatable; suppress
  // the affordance so the user can't manufacture stray calendar entries.
  // Search-kind children are computed from the filter, so the "+" doesn't
  // belong there either — adding rows to a search view would write blocks
  // that the next refilter wouldn't recognize. The Library files itself
  // (O7): new rows go to the Notebook.
  const showAddRow = !listsCalendar && !isSearchKind && !isLibraryRoot
  // A tag holds Fields and Template and nothing else, so its page offers
  // those two places to add a row in place of the bare +.
  const isTagPage = hoistParentId === TAGS_BLOCK_ID && hoistStack.length > 0

  return {
    hoistedBlock,
    isSearchKind,
    filtered,
    storedLoading,
    held,
    want,
    readAround,
    pageItems,
    items,
    drawnRows,
    drawnElsewhere,
    loading,
    partial,
    heldRef,
    tagContext,
    inheritedFields,
    showAddRow,
    isTagPage,
  }
}

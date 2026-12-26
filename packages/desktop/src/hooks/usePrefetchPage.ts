import { useCallback, useContext, useMemo, type ContextType } from 'react'
import type { Block, BlockWithPlacement, SearchQuery } from '@aleph/shared'
import { childrenTopic, DataVersionContext } from '../contexts/DataVersion.js'
import { historyScope, inScope } from '../lib/history-scope.js'
import { localDataService } from '../services/local-data-service.js'
import { primeBlock } from './useBlock.js'
import { primeBlockProperties } from './useBlockProperties.js'
import { primeSearchQuery } from './useSearchQuery.js'
import { readSearchAhead, searchRunAt } from './useSearchResults.js'
import { preloadSearchPanel, readSearchPanel } from './search-panel-read.js'

/** How long a page waits for a search node's results and its panel before it opens: a frame is 16 ms, a wait reads as slow from about 100. */
export const RESULTS_WAIT_MS = 100

/** The search a prefetched search node runs, or null when the block is no search or a read failed. */
function searchOf(block: PromiseSettledResult<Block>, query: PromiseSettledResult<SearchQuery | null>): SearchQuery | { filter: null } | null {
  if (block.status !== 'fulfilled' || block.value.kind !== 'search' || query.status !== 'fulfilled') return null
  return query.value ?? { filter: null }
}

/** What was read for a view not in place yet: called as the view lands, it judges what a write overtook; what it returns primes the rest, once landed. */
export type Settle = () => () => void

interface PageRead {
  rows: BlockWithPlacement[] | null
  settle: Settle
}

interface Reading {
  /** The version of history to read in, null for today. */
  scope: string | null
  /** How far every topic moves as the view lands: one for a switch of version, which refreshes everything. */
  bumps: number
  /** False where the page's list is read by someone else (a switch of version's refresh). */
  list: boolean
  /** Reads what a search node's setup panel draws. */
  panel: (blockId: string, query: SearchQuery) => Promise<unknown>
  arrive?: boolean
}

type Context = Pick<ContextType<typeof DataVersionContext>, 'getVersion' | 'primeChildren' | 'readList'>

/** A page's node, children, properties and search, read in `scope`, to prime when its view lands. */
async function readPage({ getVersion, primeChildren, readList }: Context, blockId: string, { scope, bumps, list, panel, arrive }: Reading): Promise<PageRead> {
  const childrenAt = getVersion(childrenTopic(blockId))
  const propertiesAt = getVersion(`properties:${blockId}`)
  const blockAt = getVersion(`block:${blockId}`)
  const searchAt = getVersion(`search:${blockId}`)
  const [children, properties, block, query] = await Promise.allSettled(
    inScope(scope, () => [
      // The list's first window, as its page reads it (EA10; EA15b part 5b): a
      // long list read whole here held every row of it in the page. It names
      // the page as the page's own read does, so the main process applies the
      // page's filter to both (U4, drift 5).
      list ? readList(blockId, { within: blockId }) : Promise.resolve(null),
      localDataService.getBlockProperties(blockId),
      localDataService.getBlock(blockId),
      localDataService.getSearchQuery(blockId),
    ] as const),
  )
  const search = searchOf(block, query)
  // A search node's rows are its results: the page waits for them, up to
  // `RESULTS_WAIT_MS`. A run slower than that (a whole run on the search
  // thread) lets the page open, and its rows land when it answers. What its
  // panel draws has the same limit: read later, the panel fills as it did.
  if (search !== null) {
    await Promise.race([
      Promise.all(
        inScope(scope, () => [
          panel(blockId, search).catch(() => /* why: the panel reads for itself as it mounts. */ undefined),
          readSearchAhead(blockId, search, searchRunAt(searchAt + bumps, scope)).catch(() => /* why: a search that fails prefetches no rows; the page opens and runs it itself. */ null),
        ]),
      ),
      new Promise((resolve) => setTimeout(resolve, RESULTS_WAIT_MS)),
    ])
  }
  return {
    rows: children.status === 'fulfilled' && children.value !== null ? [...children.value.rows] : null,
    settle: () => {
      const readRows = children.status === 'fulfilled' && getVersion(childrenTopic(blockId)) === childrenAt ? children.value : null
      const keptProperties = properties.status === 'fulfilled' && getVersion(`properties:${blockId}`) === propertiesAt
      const keptBlock = block.status === 'fulfilled' && getVersion(`block:${blockId}`) === blockAt
      const keptSearch = search !== null && getVersion(`search:${blockId}`) === searchAt
      return () => {
        if (readRows !== null) primeChildren(blockId, readRows, arrive === true ? { arrive: true } : {})
        if (keptProperties) primeBlockProperties(blockId, properties.value)
        if (keptBlock) primeBlock(block.value, getVersion(`block:${blockId}`))
        if (keptSearch) primeSearchQuery(blockId, search, getVersion(`search:${blockId}`))
      }
    },
  }
}

/**
 * A page's node, children and properties, read before the view opens it and
 * primed, so its title, its outline and its Properties section land with the
 * view: a hoist, a crumb, a jump, a trail's step. A search node's query and
 * results too: its rows are its results, and read after the view opened, its
 * title showed over the rows of the page before (2026-11-11). And what its
 * setup panel draws, so the panel is whole above them (backlog #1943).
 * Returns the children read.
 *
 * A read that a bump overtook primes nothing: its rows may be from before
 * the change. Nor does one a step through a node's history overtook: it read
 * another version (2026-10-18).
 */
export function usePrefetchPage(): (blockId: string, options?: { arrive?: boolean }) => Promise<BlockWithPlacement[] | null> {
  // The context itself: reading versions and priming need no render at every bump.
  const { getVersion, primeChildren, readList } = useContext(DataVersionContext)
  return useCallback(async (blockId: string, options?: { arrive?: boolean }) => {
    const scope = historyScope()
    const read = await readPage({ getVersion, primeChildren, readList }, blockId, {
      scope,
      bumps: 0,
      list: true,
      panel: (id, search) => preloadSearchPanel(id, search, getVersion),
      ...(options?.arrive === true ? { arrive: true } : {}),
    })
    if (historyScope() === scope) read.settle()()
    return read.rows
  }, [getVersion, primeChildren, readList])
}

/**
 * The reads ahead of a switch of the version in view (History, backlog
 * #1831): a page, or a title alone, read in the scope switched to while the
 * one on screen stays, and primed once the switch has landed. A page's list
 * is the refresh's to read (`ScopeSwitch.page`), with its open rows.
 */
export function useReadInScope(): {
  page: (blockId: string, scope: string | null) => Promise<Settle>
  title: (blockId: string, scope: string | null) => Promise<Settle>
} {
  const { getVersion, primeChildren, readList } = useContext(DataVersionContext)
  const page = useCallback(async (blockId: string, scope: string | null): Promise<Settle> => {
    const found: { panel?: Settle } = {}
    const read = await readPage({ getVersion, primeChildren, readList }, blockId, {
      scope,
      bumps: 1,
      list: false,
      panel: (id, search) => readSearchPanel(id, search, getVersion).then((settle) => { found.panel = settle }),
    })
    return () => {
      const primePage = read.settle()
      const primePanel = found.panel?.()
      return () => {
        primePage()
        primePanel?.()
      }
    }
  }, [getVersion, primeChildren, readList])
  const title = useCallback(async (blockId: string, scope: string | null): Promise<Settle> => {
    const at = getVersion(`block:${blockId}`)
    const block = await inScope(scope, () => localDataService.getBlock(blockId))
    return () => {
      const kept = getVersion(`block:${blockId}`) === at
      return () => { if (kept) primeBlock(block, getVersion(`block:${blockId}`)) }
    }
  }, [getVersion])
  return useMemo(() => ({ page, title }), [page, title])
}
